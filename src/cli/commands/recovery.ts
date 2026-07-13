import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../../config/env.js";
import {
  getNodeMigrationBackupDirectory,
  getNodeRestoreLockPath,
  getNodeRestoreMarkerPath,
  inspectNodeLiveConnectionLeases,
  listNodeMigrationBackups,
  restoreNodeMigrationBackup,
} from "../../db/migration-backup.js";

export interface RecoveryCommandOptions {
  db?: string;
  json?: boolean;
}

function selectedDatabasePath(options: RecoveryCommandOptions): string {
  return path.resolve(options.db ?? loadEnv().DB_PATH);
}

export function listRecoveryBackups(options: RecoveryCommandOptions = {}): void {
  const databasePath = selectedDatabasePath(options);
  const backupDirectory = getNodeMigrationBackupDirectory(databasePath);
  const backups = listNodeMigrationBackups(databasePath);
  const restoreMarkerPath = getNodeRestoreMarkerPath(databasePath);
  const restoreLockPath = getNodeRestoreLockPath(databasePath);
  const connectionLeases = inspectNodeLiveConnectionLeases(databasePath);
  const result = {
    databasePath,
    backupDirectory,
    interruptedRestore: fs.existsSync(restoreMarkerPath) ? restoreMarkerPath : null,
    restoreLock: fs.existsSync(restoreLockPath) ? restoreLockPath : null,
    connectionLeases,
    backups,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Database: ${databasePath}`);
  console.log(`Migration backups: ${backupDirectory}`);
  if (result.restoreLock) {
    console.log(
      `Restore ownership lock: ${result.restoreLock} (startup will wait only briefly and recover only after proving the owner dead or stale)`,
    );
  }
  if (result.interruptedRestore) {
    console.log(
      `Interrupted restore marker: ${result.interruptedRestore} (startup will complete or roll it back only after restore ownership is resolved)`,
    );
  }
  for (const lease of connectionLeases) {
    console.log(
      `Live connection lease: ${lease.leasePath} (pid=${lease.pid}, started=${lease.processStartedAt}, ${lease.live ? "live" : "stale"}: ${lease.reason})`,
    );
  }
  if (backups.length === 0) {
    console.log("No retained migration backups found.");
    return;
  }
  for (const backup of backups) console.log(backup);
}

export function restoreRecoveryBackup(
  backupPath: string,
  options: RecoveryCommandOptions = {},
): void {
  const databasePath = selectedDatabasePath(options);
  const resolvedBackupPath = path.resolve(backupPath);
  restoreNodeMigrationBackup(databasePath, resolvedBackupPath);
  const result = {
    restored: true,
    databasePath,
    backupPath: resolvedBackupPath,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Restored ${resolvedBackupPath} to ${databasePath}.`);
  console.log(
    "The selected snapshot may predate current migrations; run Junban normally to reapply them.",
  );
}
