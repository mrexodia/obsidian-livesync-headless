import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AppConfig, VaultConfig } from "../types.ts";

const CONFIG_DIR = join(homedir(), ".config", "livesync");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

function ensureConfigDir(): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

export function loadConfig(): AppConfig {
  ensureConfigDir();
  if (!existsSync(CONFIG_FILE)) {
    return { vaults: {} };
  }
  const raw = readFileSync(CONFIG_FILE, "utf-8");
  return JSON.parse(raw) as AppConfig;
}

export function saveConfig(config: AppConfig): void {
  ensureConfigDir();
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

export function getVault(name: string): VaultConfig | undefined {
  const config = loadConfig();
  return config.vaults[name];
}

export function saveVault(name: string, vault: VaultConfig): void {
  const config = loadConfig();
  config.vaults[name] = vault;
  saveConfig(config);
}

export function removeVault(name: string): boolean {
  const config = loadConfig();
  if (!(name in config.vaults)) return false;
  delete config.vaults[name];
  saveConfig(config);
  return true;
}

export function listVaults(): VaultConfig[] {
  const config = loadConfig();
  return Object.values(config.vaults);
}

export function getConfigDir(): string {
  return CONFIG_DIR;
}
