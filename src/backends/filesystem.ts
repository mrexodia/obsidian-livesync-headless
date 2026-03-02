import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from "node:fs";
import { dirname, join, relative, posix } from "node:path";
import { watch } from "chokidar";
import type { FSWatcher } from "chokidar";

export interface FileData {
  ctime: number;
  mtime: number;
  size: number;
  data: Uint8Array | string;
  deleted?: boolean;
}

export type FileChangeHandler = (
  path: string,
  data: FileData | false
) => Promise<void>;

export class FilesystemBackend {
  private baseDir: string;
  private watcher: FSWatcher | null = null;
  private changeHandler: FileChangeHandler | null = null;
  /** Paths currently being written by sync (skip re-triggering watch events) */
  private writing = new Set<string>();

  constructor(baseDir: string) {
    this.baseDir = baseDir;
    mkdirSync(baseDir, { recursive: true });
  }

  /**
   * Convert a vault-relative path to an absolute filesystem path.
   */
  toAbsolute(vaultPath: string): string {
    return join(this.baseDir, vaultPath);
  }

  /**
   * Convert an absolute filesystem path to a vault-relative path.
   */
  toRelative(absPath: string): string {
    const rel = relative(this.baseDir, absPath);
    // Normalize to posix-style separators for cross-platform consistency
    return rel.split("\\").join("/");
  }

  /**
   * Read a file from the vault.
   */
  read(vaultPath: string): FileData | null {
    const absPath = this.toAbsolute(vaultPath);
    if (!existsSync(absPath)) return null;

    const stat = statSync(absPath);
    if (stat.isDirectory()) return null;

    const data = readFileSync(absPath);
    return {
      ctime: stat.ctimeMs,
      mtime: stat.mtimeMs,
      size: stat.size,
      data: new Uint8Array(data),
    };
  }

  /**
   * Write a file to the vault, creating directories as needed.
   */
  write(vaultPath: string, data: FileData): void {
    const absPath = this.toAbsolute(vaultPath);
    const dir = dirname(absPath);

    mkdirSync(dir, { recursive: true });
    this.writing.add(absPath);
    try {
      if (data.data instanceof Uint8Array) {
        writeFileSync(absPath, data.data);
      } else {
        writeFileSync(absPath, data.data, "utf-8");
      }
    } finally {
      // Remove from writing set after a short delay to avoid race with watcher
      setTimeout(() => this.writing.delete(absPath), 200);
    }
  }

  /**
   * Delete a file from the vault.
   */
  delete(vaultPath: string): boolean {
    const absPath = this.toAbsolute(vaultPath);
    if (!existsSync(absPath)) return false;

    this.writing.add(absPath);
    try {
      unlinkSync(absPath);
    } finally {
      setTimeout(() => this.writing.delete(absPath), 200);
    }
    return true;
  }

  /**
   * Check if a file exists in the vault.
   */
  exists(vaultPath: string): boolean {
    return existsSync(this.toAbsolute(vaultPath));
  }

  /**
   * Start watching the vault directory for changes.
   */
  startWatching(handler: FileChangeHandler): void {
    this.changeHandler = handler;

    this.watcher = watch(this.baseDir, {
      persistent: true,
      ignoreInitial: true,
      // Ignore .obsidian config by default, dotfiles, etc.
      ignored: [
        /(^|[\/\\])\../, // dotfiles
      ],
      awaitWriteFinish: {
        stabilityThreshold: 500,
        pollInterval: 100,
      },
    });

    this.watcher.on("add", (absPath) => this.handleChange(absPath));
    this.watcher.on("change", (absPath) => this.handleChange(absPath));
    this.watcher.on("unlink", (absPath) => this.handleDelete(absPath));
  }

  private async handleChange(absPath: string): Promise<void> {
    if (this.writing.has(absPath)) return;
    if (!this.changeHandler) return;

    const vaultPath = this.toRelative(absPath);
    const data = this.read(vaultPath);
    if (data) {
      await this.changeHandler(vaultPath, data);
    }
  }

  private async handleDelete(absPath: string): Promise<void> {
    if (this.writing.has(absPath)) return;
    if (!this.changeHandler) return;

    const vaultPath = this.toRelative(absPath);
    await this.changeHandler(vaultPath, false);
  }

  /**
   * Stop watching the vault directory.
   */
  async stopWatching(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  getBaseDir(): string {
    return this.baseDir;
  }
}
