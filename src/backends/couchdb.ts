/**
 * CouchDB backend using DirectFileManipulator from livesync-commonlib.
 *
 * This provides the same file-level API that the Obsidian plugin uses internally,
 * with full support for E2EE, document chunking, and the LiveSync document format.
 */
import {
  DirectFileManipulator,
  type DirectFileManipulatorOptions,
} from "../../lib/src/API/DirectFileManipulator.ts";
import type { FilePathWithPrefix } from "../../lib/src/common/types.ts";
import type { ReadyEntry, MetaEntry, FileInfo } from "../../lib/src/API/DirectFileManipulatorV2.ts";
import { createBlob } from "../../lib/src/common/utils.ts";
import type { CouchDBConfig, EncryptionConfig } from "../types.ts";

export type { ReadyEntry, MetaEntry, FileInfo };

export class CouchDBBackend {
  private dfm: DirectFileManipulator | null = null;
  private config: CouchDBConfig;
  private encryption: EncryptionConfig;

  constructor(config: CouchDBConfig, encryption: EncryptionConfig) {
    this.config = config;
    this.encryption = encryption;
  }

  private get options(): DirectFileManipulatorOptions {
    return {
      url: this.config.url.replace(/\/$/, ""),
      database: this.config.database,
      username: this.config.username,
      password: this.config.password,
      passphrase: this.encryption.enabled ? this.encryption.passphrase : undefined,
      obfuscatePassphrase: this.encryption.enabled ? this.encryption.obfuscatePassphrase : undefined,
      customChunkSize: 100,
      enableCompression: false,
      handleFilenameCaseSensitive: false,
      doNotUseFixedRevisionForChunks: false,
    };
  }

  async init(): Promise<void> {
    this.dfm = new DirectFileManipulator(this.options);
    await this.dfm.ready.promise;
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      if (!this.dfm) throw new Error("Not initialized");
      // Try to get a non-existent file - if we can reach the server, it's ok
      await this.dfm.get("__connection_test__" as FilePathWithPrefix, true);
      return { ok: true };
    } catch (err: any) {
      // "missing" errors mean we connected successfully but doc doesn't exist - that's fine
      if (err?.status === 404 || err?.name === "not_found" || err?.message?.includes("missing")) {
        return { ok: true };
      }
      return { ok: false, error: err.message || String(err) };
    }
  }

  async getInfo(): Promise<{
    dbName: string;
    docCount: number;
  }> {
    const baseUrl = this.config.url.replace(/\/$/, "");
    const resp = await fetch(`${baseUrl}/${this.config.database}`, {
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(`${this.config.username}:${this.config.password}`).toString("base64"),
      },
    });
    if (!resp.ok) throw new Error(`Failed to get DB info: ${resp.status}`);
    const info: any = await resp.json();
    return {
      dbName: info.db_name,
      docCount: info.doc_count,
    };
  }

  async listDatabases(): Promise<string[]> {
    const baseUrl = this.config.url.replace(/\/$/, "");
    const resp = await fetch(`${baseUrl}/_all_dbs`, {
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(`${this.config.username}:${this.config.password}`).toString("base64"),
      },
    });
    if (!resp.ok) throw new Error(`Failed to list databases: ${resp.status} ${resp.statusText}`);
    const dbs: string[] = await resp.json();
    return dbs.filter((db) => !db.startsWith("_"));
  }

  /**
   * Get a file from the remote vault by path.
   * Returns the fully assembled document with data (chunks are resolved).
   */
  async get(path: string, metaOnly = false): Promise<ReadyEntry | MetaEntry | false> {
    if (!this.dfm) throw new Error("Not initialized");
    return await this.dfm.get(path as FilePathWithPrefix, metaOnly);
  }

  /**
   * Put a file into the remote vault.
   */
  async put(
    path: string,
    data: string | string[] | Uint8Array,
    info: FileInfo
  ): Promise<boolean> {
    if (!this.dfm) throw new Error("Not initialized");

    let blobData: string[] | Blob;
    if (data instanceof Uint8Array) {
      blobData = new Blob([data]);
    } else if (typeof data === "string") {
      blobData = createBlob([data]);
    } else {
      blobData = createBlob(data);
    }

    return await this.dfm.put(path, blobData, info);
  }

  /**
   * Delete a file from the remote vault.
   */
  async delete(path: string): Promise<boolean> {
    if (!this.dfm) throw new Error("Not initialized");
    return await this.dfm.delete(path);
  }

  /**
   * Enumerate all normal documents (excluding chunks and internal docs).
   */
  async *enumerateAll(metaOnly = false): AsyncGenerator<ReadyEntry | MetaEntry> {
    if (!this.dfm) throw new Error("Not initialized");
    for await (const entry of this.dfm.enumerateAllNormalDocs({ metaOnly })) {
      yield entry;
    }
  }

  /**
   * Watch for remote changes in real-time (CouchDB changes feed).
   * This is the "LiveSync" functionality.
   *
   * @param callback Called for each changed document
   * @param filter Optional filter to only receive changes in a specific folder
   */
  beginWatch(
    callback: (doc: ReadyEntry, seq?: string | number) => Promise<void> | void,
    filter?: (doc: MetaEntry) => boolean
  ): void {
    if (!this.dfm) throw new Error("Not initialized");
    this.dfm.beginWatch(callback, filter);
  }

  /**
   * Stop watching for remote changes.
   */
  endWatch(): void {
    if (!this.dfm) return;
    this.dfm.endWatch();
  }

  /**
   * Follow updates since last check (non-live, for periodic sync).
   */
  async followUpdates(
    callback: (doc: ReadyEntry, seq?: string | number) => Promise<void> | void,
    filter?: (doc: MetaEntry) => boolean
  ): Promise<string> {
    if (!this.dfm) throw new Error("Not initialized");
    const lastSeq = await this.dfm.followUpdates(callback, filter);
    return String(lastSeq);
  }

  async close(): Promise<void> {
    if (this.dfm) {
      await this.dfm.close();
      this.dfm = null;
    }
  }
}
