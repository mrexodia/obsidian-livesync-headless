/** Remote backend types supported by livesync-headless */
export type RemoteType = "couchdb" | "s3";

/** CouchDB connection configuration */
export interface CouchDBConfig {
  url: string;
  database: string;
  username: string;
  password: string;
}

/** S3/MinIO connection configuration */
export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  usePathStyle: boolean;
}

/** Encryption settings */
export interface EncryptionConfig {
  enabled: boolean;
  /** E2EE passphrase */
  passphrase: string;
  /** Path obfuscation passphrase (often same as passphrase) */
  obfuscatePassphrase: string;
}

/** Per-vault configuration stored locally */
export interface VaultConfig {
  /** User-friendly name for this vault */
  name: string;
  /** Local directory path */
  path: string;
  /** Remote backend type */
  remoteType: RemoteType;
  /** CouchDB configuration (when remoteType is "couchdb") */
  couchdb?: CouchDBConfig;
  /** S3 configuration (when remoteType is "s3") */
  s3?: S3Config;
  /** Encryption settings */
  encryption: EncryptionConfig;
  /** Device name for version history */
  deviceName: string;
  /** Chunk size for document splitting */
  customChunkSize: number;
  /** Minimum chunk size */
  minimumChunkSize: number;
  /** Base directory within the vault to sync */
  baseDir: string;
}

/** Top-level application config */
export interface AppConfig {
  /** Configured vault connections, keyed by vault name */
  vaults: Record<string, VaultConfig>;
}
