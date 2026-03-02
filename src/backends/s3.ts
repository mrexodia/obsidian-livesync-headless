/**
 * S3/MinIO backend using JournalSyncMinio from livesync-commonlib.
 *
 * This wraps the commonlib's S3 implementation, giving us:
 * - Built-in E2EE (same encryption as the Obsidian plugin's S3 mode)
 * - Retry logic and custom headers
 * - LiveSync-compatible milestone detection
 *
 * For the MVP, we use the file-level operations (upload/download/list).
 * Full journal-based replication (delta sync via compressed journals)
 * requires a local PouchDB and is tracked as future work.
 */
import { JournalSyncMinio } from "../../lib/src/replication/journal/objectstore/JournalSyncMinio.ts";
import {
  DEFAULT_SETTINGS,
  type BucketSyncSetting,
  type RemoteDBSettings,
  E2EEAlgorithms,
} from "../../lib/src/common/types.ts";
import type { LiveSyncJournalReplicatorEnv } from "../../lib/src/replication/journal/LiveSyncJournalReplicator.ts";
import { createBlob } from "../../lib/src/common/utils.ts";
import type { S3Config, EncryptionConfig } from "../types.ts";

/** In-memory SimpleStore for checkpoint tracking. */
function createMemoryStore() {
  const map = new Map<string, any>();
  return {
    get db() { return undefined; },
    get: async (key: string) => map.get(key),
    set: async (key: string, value: any) => { map.set(key, value); },
    delete: async (key: string) => { map.delete(key); },
    keys: async (from?: string, to?: string, count?: number) => {
      let keys = [...map.keys()].sort().filter((k: string) => (!from || k >= from) && (!to || k <= to));
      if (count !== undefined) keys = keys.slice(0, count);
      return keys;
    },
  } as any;
}

/**
 * Create a minimal mock of LiveSyncJournalReplicatorEnv.
 * JournalSyncMinio only accesses a few services for file-level operations:
 * - setting.currentSettings() for encryption config
 * - API.getCustomFetchHandler() (disabled via useCustomRequestHandler=false)
 * - replicator.replicationStatics.value for status updates (cosmetic)
 * - replication.parseSynchroniseResult for journal processing (no-op at file level)
 */
function createMockEnv(remoteSettings: RemoteDBSettings): LiveSyncJournalReplicatorEnv {
  return {
    services: {
      setting: { currentSettings: () => remoteSettings },
      replication: { parseSynchroniseResult: async () => true },
      replicator: {
        replicationStatics: {
          value: {
            sent: 0, arrived: 0, maxPullSeq: 0, maxPushSeq: 0,
            lastSyncPullSeq: 0, lastSyncPushSeq: 0, syncStatus: "NOT_CONNECTED",
          },
        },
      },
      API: {
        getCustomFetchHandler: () => undefined,
        getAppVersion: () => "0.1.0",
        getPluginVersion: () => "0.1.0",
      },
      vault: { vaultName: () => "headless", getVaultName: () => "headless" },
      database: { localDatabase: { localDatabase: null } },
    },
  } as any;
}

export class S3Backend {
  private client: JournalSyncMinio;

  constructor(config: S3Config, encryption: EncryptionConfig) {
    // RemoteDBSettings is a supertype of BucketSyncSetting, so we build
    // one object and pass it as both the bucket config and the env settings.
    const settings: RemoteDBSettings = {
      ...DEFAULT_SETTINGS,
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      bucket: config.bucket,
      region: config.region || "us-east-1",
      endpoint: config.endpoint,
      forcePathStyle: config.usePathStyle,
      useCustomRequestHandler: false,
      bucketCustomHeaders: "",
      bucketPrefix: "",
      encrypt: encryption.enabled,
      passphrase: encryption.passphrase,
      E2EEAlgorithm: E2EEAlgorithms.V2,
    };
    this.client = new JournalSyncMinio(
      settings as BucketSyncSetting, createMemoryStore(), createMockEnv(settings)
    );
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const available = await this.client.isAvailable();
      if (available) return { ok: true };
      return { ok: false, error: "Bucket not accessible" };
    } catch (err: any) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  async getInfo(): Promise<Record<string, unknown>> {
    const usage = await this.client.getUsage();
    if (usage === false) return {};
    return usage;
  }

  async listFiles(from = "", limit?: number): Promise<string[]> {
    return await this.client.listFiles(from, limit);
  }

  async uploadFile(key: string, data: Uint8Array | string): Promise<boolean> {
    const blob = typeof data === "string" ? createBlob([data]) : createBlob(data);
    return await this.client.uploadFile(key, blob, "application/octet-stream");
  }

  async downloadFile(key: string): Promise<Uint8Array | false> {
    return await this.client.downloadFile(key);
  }

  close(): void {
    // JournalSyncMinio doesn't need explicit cleanup for file-level ops
  }
}
