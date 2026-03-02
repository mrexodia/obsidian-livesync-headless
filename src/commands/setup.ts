import { input, select, confirm, password } from "@inquirer/prompts";
import chalk from "chalk";
import ora from "ora";
import { hostname } from "node:os";
import { resolve } from "node:path";
import type { VaultConfig, RemoteType, CouchDBConfig, S3Config, EncryptionConfig } from "../types.ts";
import { saveVault, getVault } from "../config/store.ts";
import { CouchDBBackend } from "../backends/couchdb.ts";
import { S3Backend } from "../backends/s3.ts";

export interface SetupOptions {
  vault?: string;
  path?: string;
}

export async function runSetup(options: SetupOptions): Promise<void> {
  console.log(chalk.bold("\nSelf-hosted LiveSync - Vault Setup\n"));

  // 1. Vault name
  const vaultName = options.vault ?? await input({
    message: "Vault name:",
    default: "my-vault",
    validate: (v) => v.trim().length > 0 || "Vault name is required",
  });

  const existing = getVault(vaultName);
  if (existing) {
    const overwrite = await confirm({
      message: `Vault "${vaultName}" already exists. Overwrite?`,
      default: false,
    });
    if (!overwrite) {
      console.log("Aborted.");
      return;
    }
  }

  // 2. Local path
  const localPath = options.path ?? await input({
    message: "Local vault path:",
    default: process.cwd(),
    validate: (v) => v.trim().length > 0 || "Path is required",
  });

  // 3. Remote type
  const remoteType: RemoteType = await select({
    message: "Remote storage type:",
    choices: [
      { value: "couchdb" as const, name: "CouchDB", description: "CouchDB-based sync (recommended, supports LiveSync)" },
      { value: "s3" as const, name: "S3 / MinIO / R2", description: "S3-compatible object storage (periodic sync only)" },
    ],
  });

  // 4. Remote configuration
  let couchdbConfig: CouchDBConfig | undefined;
  let s3Config: S3Config | undefined;

  if (remoteType === "couchdb") {
    couchdbConfig = await promptCouchDB();
  } else {
    s3Config = await promptS3();
  }

  // 5. Encryption
  const encryption = await promptEncryption();

  // 6. Device name
  const deviceName = await input({
    message: "Device name (for version history):",
    default: `headless-${hostname()}`,
  });

  // 7. Test connection
  const spinner = ora("Testing connection...").start();
  try {
    const result = await testRemoteConnection(remoteType, couchdbConfig, s3Config, encryption);
    if (result.ok) {
      spinner.succeed("Connection successful!");
    } else {
      spinner.fail(`Connection failed: ${result.error}`);
      const proceed = await confirm({
        message: "Save configuration anyway?",
        default: false,
      });
      if (!proceed) return;
    }
  } catch (err: any) {
    spinner.fail(`Connection test error: ${err.message}`);
    const proceed = await confirm({
      message: "Save configuration anyway?",
      default: false,
    });
    if (!proceed) return;
  }

  // 8. Save
  const vault: VaultConfig = {
    name: vaultName,
    path: resolve(localPath),
    remoteType,
    couchdb: couchdbConfig,
    s3: s3Config,
    encryption,
    deviceName,
    customChunkSize: 100,
    minimumChunkSize: 20,
    baseDir: "",
  };

  saveVault(vaultName, vault);
  console.log(chalk.green(`\nVault "${vaultName}" configured successfully!`));
  console.log(`  Local path: ${vault.path}`);
  console.log(`  Remote: ${remoteType}`);
  console.log(`\nRun ${chalk.cyan(`livesync sync --vault "${vaultName}"`)} to start syncing.`);
}

async function promptCouchDB(): Promise<CouchDBConfig> {
  console.log(chalk.dim("\n--- CouchDB Configuration ---\n"));

  const url = await input({
    message: "CouchDB URL:",
    default: "http://localhost:5984",
    validate: (v) => {
      try { new URL(v); return true; } catch { return "Invalid URL"; }
    },
  });

  const database = await input({
    message: "Database name:",
    default: "obsidian-livesync",
    validate: (v) => v.trim().length > 0 || "Database name is required",
  });

  const username = await input({
    message: "Username:",
    validate: (v) => v.trim().length > 0 || "Username is required",
  });

  const pw = await password({
    message: "Password:",
    validate: (v) => v.length > 0 || "Password is required",
  });

  return { url, database, username, password: pw };
}

async function promptS3(): Promise<S3Config> {
  console.log(chalk.dim("\n--- S3 / MinIO / R2 Configuration ---\n"));

  const endpoint = await input({
    message: "S3 endpoint URL (leave empty for AWS S3):",
    default: "",
  });

  const region = await input({
    message: "Region:",
    default: "us-east-1",
  });

  const bucket = await input({
    message: "Bucket name:",
    validate: (v) => v.trim().length > 0 || "Bucket name is required",
  });

  const accessKey = await input({
    message: "Access Key ID:",
    validate: (v) => v.trim().length > 0 || "Access Key is required",
  });

  const secretKey = await password({
    message: "Secret Access Key:",
    validate: (v) => v.length > 0 || "Secret Key is required",
  });

  const usePathStyle = await confirm({
    message: "Use path-style URLs? (required for MinIO)",
    default: !!endpoint,
  });

  return { endpoint, region, bucket, accessKey, secretKey, usePathStyle };
}

async function promptEncryption(): Promise<EncryptionConfig> {
  console.log(chalk.dim("\n--- Encryption ---\n"));

  const enabled = await confirm({
    message: "Enable end-to-end encryption (E2EE)?",
    default: false,
  });

  if (!enabled) {
    return { enabled: false, passphrase: "", obfuscatePassphrase: "" };
  }

  const passphrase = await password({
    message: "E2EE passphrase (must match other devices):",
    validate: (v) => v.length > 0 || "Passphrase is required",
  });

  const obfuscate = await confirm({
    message: "Enable path obfuscation?",
    default: true,
  });

  return {
    enabled: true,
    passphrase,
    obfuscatePassphrase: obfuscate ? passphrase : "",
  };
}

async function testRemoteConnection(
  type: RemoteType,
  couchdb?: CouchDBConfig,
  s3?: S3Config,
  encryption?: EncryptionConfig
): Promise<{ ok: boolean; error?: string }> {
  const enc = encryption ?? { enabled: false, passphrase: "", obfuscatePassphrase: "" };

  if (type === "couchdb" && couchdb) {
    const backend = new CouchDBBackend(couchdb, enc);
    await backend.init();
    const result = await backend.testConnection();
    await backend.close();
    return result;
  }

  if (type === "s3" && s3) {
    const backend = new S3Backend(s3, enc);
    const result = await backend.testConnection();
    backend.close();
    return result;
  }

  return { ok: false, error: "Invalid configuration" };
}
