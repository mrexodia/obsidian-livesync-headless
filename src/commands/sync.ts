import chalk from "chalk";
import ora from "ora";
import type { VaultConfig } from "../types.ts";
import { getVault, listVaults } from "../config/store.ts";
import { SyncEngine, type SyncMode } from "../sync/engine.ts";

export interface SyncOptions {
  vault?: string;
  path?: string;
  continuous?: boolean;
}

export async function runSync(options: SyncOptions): Promise<void> {
  const vault = resolveVault(options);
  if (!vault) return;

  if (options.path) vault.path = options.path;

  const mode: SyncMode = options.continuous ? "continuous" : "one-shot";
  const spinner = ora();

  console.log(chalk.bold(`\nSyncing vault "${vault.name}"`));
  console.log(`  Local: ${vault.path}`);
  console.log(`  Remote: ${vault.remoteType}${vault.remoteType === "couchdb" ? ` (${vault.couchdb?.url})` : ` (${vault.s3?.endpoint || "AWS S3"})`}`);
  console.log(`  Mode: ${mode}\n`);

  const engine = new SyncEngine(vault, (progress) => {
    switch (progress.phase) {
      case "starting":
        spinner.start(progress.message);
        break;
      case "pulling":
        spinner.text = chalk.cyan("↓ ") + progress.message;
        break;
      case "pushing":
        spinner.text = chalk.yellow("↑ ") + progress.message;
        break;
      case "watching":
        spinner.succeed("Initial sync complete");
        console.log(chalk.dim("\nWatching for changes... (Ctrl+C to stop)\n"));
        break;
      case "complete":
        spinner.succeed(progress.message);
        break;
      case "error":
        spinner.fail(progress.message);
        break;
    }
  });

  const shutdown = async () => {
    console.log(chalk.dim("\nStopping sync..."));
    await engine.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    await engine.init();

    const conn = await engine.testConnection();
    if (!conn.ok) {
      console.error(chalk.red(`Connection failed: ${conn.error}`));
      await engine.stop();
      process.exit(1);
    }

    await engine.sync(mode);

    if (mode === "continuous") {
      await new Promise(() => {}); // keep alive
    }
  } catch (err: any) {
    spinner.fail(`Sync failed: ${err.message}`);
    await engine.stop();
    process.exit(1);
  }
}

function resolveVault(options: SyncOptions): VaultConfig | null {
  if (options.vault) {
    const vault = getVault(options.vault);
    if (!vault) {
      console.error(chalk.red(`Vault "${options.vault}" not found. Run "livesync setup" first.`));
      return null;
    }
    return vault;
  }

  const vaults = listVaults();
  if (vaults.length === 0) {
    console.error(chalk.red("No vaults configured. Run \"livesync setup\" first."));
    return null;
  }
  if (vaults.length === 1) return vaults[0];

  // Try matching by cwd
  const cwdMatch = vaults.find((v) => v.path === process.cwd());
  if (cwdMatch) return cwdMatch;

  console.error(chalk.red("Multiple vaults configured. Specify one with --vault."));
  for (const v of vaults) {
    console.error(`  ${chalk.cyan(v.name)} → ${v.path} (${v.remoteType})`);
  }
  return null;
}
