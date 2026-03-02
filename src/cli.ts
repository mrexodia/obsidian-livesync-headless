#!/usr/bin/env node

import { Command } from "commander";
import { runSetup } from "./commands/setup.ts";
import { runSync } from "./commands/sync.ts";
import { removeVault } from "./config/store.ts";

const program = new Command();

program
  .name("livesync")
  .description("Headless CLI for Self-hosted LiveSync - sync Obsidian vaults via CouchDB or S3")
  .version("0.1.0");

program
  .command("setup")
  .description("Configure a vault for syncing (interactive)")
  .option("--vault <name>", "Vault name")
  .option("--path <path>", "Local vault directory")
  .action(async (options) => {
    await runSetup(options);
  });

program
  .command("sync")
  .description("Sync a vault with its remote")
  .option("--vault <name>", "Vault name")
  .option("--path <path>", "Local vault path (overrides saved config)")
  .option("--continuous", "Keep running and watch for changes")
  .action(async (options) => {
    await runSync(options);
  });

program
  .command("disconnect <vault>")
  .description("Remove a vault configuration")
  .action((vault) => {
    if (removeVault(vault)) {
      console.log(`Vault "${vault}" disconnected.`);
    } else {
      console.error(`Vault "${vault}" not found.`);
      process.exit(1);
    }
  });

program.parse();
