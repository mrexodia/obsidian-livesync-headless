import { CouchDBBackend, type ReadyEntry } from "../backends/couchdb.ts";
import { S3Backend } from "../backends/s3.ts";
import { FilesystemBackend } from "../backends/filesystem.ts";
import type { VaultConfig } from "../types.ts";

export type SyncMode = "one-shot" | "continuous";

export type SyncProgress = {
  phase: "starting" | "pulling" | "pushing" | "watching" | "complete" | "error";
  message: string;
};

/**
 * Sync engine that orchestrates bidirectional sync between
 * a local filesystem and a remote backend (CouchDB or S3).
 *
 * CouchDB: Uses DirectFileManipulator from livesync-commonlib for full
 * compatibility with Self-hosted LiveSync (E2EE, chunking, document format).
 *
 * S3: Uses JournalSyncMinio from livesync-commonlib for S3 operations
 * with built-in E2EE support.
 */
export class SyncEngine {
  private vault: VaultConfig;
  private fs: FilesystemBackend;
  private couchdb: CouchDBBackend | null = null;
  private s3: S3Backend | null = null;
  private onProgress: (p: SyncProgress) => void;

  constructor(vault: VaultConfig, onProgress?: (p: SyncProgress) => void) {
    this.vault = vault;
    this.fs = new FilesystemBackend(vault.path);
    this.onProgress = onProgress ?? (() => {});
  }

  private writeDocToFs(doc: ReadyEntry): void {
    this.fs.write(doc.path, {
      ctime: doc.ctime || Date.now(),
      mtime: doc.mtime || Date.now(),
      size: doc.size || 0,
      data: Array.isArray(doc.data) ? doc.data.join("") : "",
    });
  }

  async init(): Promise<void> {
    if (this.vault.remoteType === "couchdb" && this.vault.couchdb) {
      this.couchdb = new CouchDBBackend(this.vault.couchdb, this.vault.encryption);
      await this.couchdb.init();
    } else if (this.vault.remoteType === "s3" && this.vault.s3) {
      this.s3 = new S3Backend(this.vault.s3, this.vault.encryption);
    } else {
      throw new Error(`Invalid vault configuration: remoteType=${this.vault.remoteType}`);
    }
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    if (this.couchdb) return this.couchdb.testConnection();
    if (this.s3) return this.s3.testConnection();
    return { ok: false, error: "No backend configured" };
  }

  async sync(mode: SyncMode): Promise<void> {
    this.onProgress({ phase: "starting", message: `Starting ${mode} sync...` });

    if (this.couchdb) {
      await this.syncCouchDB(mode);
    } else if (this.s3) {
      await this.syncS3(mode);
    }
  }

  private async syncCouchDB(mode: SyncMode): Promise<void> {
    if (!this.couchdb) throw new Error("CouchDB backend not initialized");

    // Pull all remote documents to filesystem
    this.onProgress({ phase: "pulling", message: "Fetching remote documents..." });
    let docCount = 0;

    for await (const entry of this.couchdb.enumerateAll(false)) {
      const doc = entry as ReadyEntry;
      if (!doc.path) continue;

      this.writeDocToFs(doc);
      docCount++;
      if (docCount % 10 === 0) {
        this.onProgress({ phase: "pulling", message: `Pulled ${docCount} files...` });
      }
    }

    this.onProgress({ phase: "pulling", message: `Pulled ${docCount} files` });

    if (mode === "one-shot") {
      this.onProgress({ phase: "complete", message: `Sync complete: ${docCount} files` });
      return;
    }

    // Continuous mode: watch for remote + local changes
    this.onProgress({ phase: "watching", message: "Watching for changes..." });

    const baseDir = this.vault.baseDir || "";
    this.couchdb.beginWatch(
      async (doc: ReadyEntry) => {
        if (!doc.path) return;
        this.writeDocToFs(doc);
        this.onProgress({ phase: "pulling", message: `Updated: ${doc.path}` });
      },
      baseDir ? (meta) => (meta.path || "").startsWith(baseDir) : undefined
    );

    this.fs.startWatching(async (path, fileData) => {
      if (!this.couchdb) return;
      if (fileData === false) {
        await this.couchdb.delete(path);
        this.onProgress({ phase: "pushing", message: `Deleted: ${path}` });
      } else {
        await this.couchdb.put(path, fileData.data, {
          ctime: fileData.ctime,
          mtime: fileData.mtime,
          size: fileData.size,
        });
        this.onProgress({ phase: "pushing", message: `Pushed: ${path}` });
      }
    });
  }

  private async syncS3(mode: SyncMode): Promise<void> {
    if (!this.s3) throw new Error("S3 backend not initialized");

    // Pull all remote files to filesystem
    this.onProgress({ phase: "pulling", message: "Listing remote files..." });
    const remoteFiles = await this.s3.listFiles();

    this.onProgress({ phase: "pulling", message: `Found ${remoteFiles.length} remote files` });

    const filesToDownload = remoteFiles.filter(k => !k.startsWith("_"));
    let count = 0;

    // Download with bounded concurrency
    const concurrency = 8;
    for (let i = 0; i < filesToDownload.length; i += concurrency) {
      const batch = filesToDownload.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(async (key) => {
          const data = await this.s3!.downloadFile(key);
          return { key, data };
        })
      );
      for (const { key, data } of results) {
        if (data !== false) {
          this.fs.write(key, { ctime: Date.now(), mtime: Date.now(), size: data.length, data });
          count++;
          this.onProgress({ phase: "pulling", message: `Downloaded: ${key}` });
        }
      }
    }

    this.onProgress({ phase: "complete", message: `Sync complete: ${count} files` });

    if (mode === "continuous") {
      this.onProgress({ phase: "watching", message: "Watching for local changes..." });
      this.fs.startWatching(async (path, data) => {
        if (!this.s3) return;
        if (data === false) {
          this.onProgress({ phase: "pushing", message: `Delete skipped (not yet supported): ${path}` });
        } else {
          const content = data.data instanceof Uint8Array ? data.data : new TextEncoder().encode(data.data);
          await this.s3.uploadFile(path, content);
          this.onProgress({ phase: "pushing", message: `Uploaded: ${path}` });
        }
      });
    }
  }

  async getRemoteInfo(): Promise<Record<string, unknown>> {
    if (this.couchdb) return await this.couchdb.getInfo();
    if (this.s3) return await this.s3.getInfo();
    return {};
  }

  async stop(): Promise<void> {
    if (this.couchdb) {
      this.couchdb.endWatch();
      await this.couchdb.close();
    }
    await this.fs.stopWatching();
    if (this.s3) this.s3.close();
  }
}
