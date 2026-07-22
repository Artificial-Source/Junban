import { createHash } from "node:crypto";
import {
  canonicalJson,
  canonicalStorageSnapshotPayload,
  prepareStorageSnapshot,
  type StorageMigrationSnapshot,
} from "./storage-snapshot.js";

export type {
  MigrationCategory,
  MigrationInventory,
  PluginPermissionMigrationRow,
  StorageMigrationSnapshot,
  TaskTagMigrationRow,
} from "./storage-snapshot.js";
export {
  assertMigrationIntegrity,
  canonicalJson,
  canonicalStorageSnapshotPayload,
  prepareStorageSnapshot,
  migrationInventory,
  pluginIdFromPermissionSettingKey,
  pluginPermissionSettingKey,
} from "./storage-snapshot.js";

export interface PreparedMigrationSnapshot {
  snapshot: StorageMigrationSnapshot;
  synthesizedChatMessageIds: number;
  synthesizedPluginPermissionTimestamps: number;
}

/** Assign cross-backend chat identities while preserving migration metadata. */
export function prepareMigrationSnapshot(
  input: StorageMigrationSnapshot,
): PreparedMigrationSnapshot {
  const prepared = prepareStorageSnapshot(input);
  return {
    ...prepared,
    synthesizedPluginPermissionTimestamps: prepared.snapshot.pluginPermissions.length,
  };
}

/** SHA-256 of normalized representable records, independent of row/file ordering. */
export function migrationChecksum(snapshot: StorageMigrationSnapshot): string {
  return createHash("sha256")
    .update(canonicalJson(canonicalStorageSnapshotPayload(snapshot)))
    .digest("hex");
}
