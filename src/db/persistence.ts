import {
  readFile,
  writeFile,
  exists,
  mkdir,
  remove,
  rename,
  BaseDirectory,
} from "@tauri-apps/plugin-fs";
import { isTauri } from "../utils/tauri.js";
import { recordDiagnostic } from "../utils/diagnostics.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("db-persistence");

const DB_DIR = "ASF Junban";
const DB_FILE = "junban.db";
const DB_TEMP_FILE = `${DB_FILE}.tmp`;
const DB_BACKUP_FILE = `${DB_FILE}.bak`;
const DB_CORRUPT_FILE = `${DB_FILE}.corrupt`;
const DB_PATH = `${DB_DIR}/${DB_FILE}`;
const DB_TEMP_PATH = `${DB_DIR}/${DB_TEMP_FILE}`;
const DB_BACKUP_PATH = `${DB_DIR}/${DB_BACKUP_FILE}`;
const DB_CORRUPT_PATH = `${DB_DIR}/${DB_CORRUPT_FILE}`;
export const WEB_MIGRATION_BACKUP_DIRECTORY = `${DB_DIR}/backups`;
export const WEB_MIGRATION_BACKUP_PATH = `${WEB_MIGRATION_BACKUP_DIRECTORY}/${DB_FILE}.pre-migration.db`;
const WEB_MIGRATION_BACKUP_TEMP_PATH = `${WEB_MIGRATION_BACKUP_PATH}.tmp`;
const WEB_MIGRATION_BACKUP_PREVIOUS_PATH = `${WEB_MIGRATION_BACKUP_PATH}.previous`;

async function appDataExists(pathName: string): Promise<boolean> {
  return exists(pathName, { baseDir: BaseDirectory.AppData });
}

async function readAppDataFile(pathName: string): Promise<Uint8Array> {
  return readFile(pathName, { baseDir: BaseDirectory.AppData });
}

async function validateSqliteBytes(data: Uint8Array): Promise<boolean> {
  try {
    const { createWebDb } = await import("./client-web.js");
    const { sqlite } = await createWebDb(data);
    sqlite.close();
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("Ignoring invalid persisted database candidate", { error: message });
    recordDiagnostic("storage", "Ignoring invalid persisted database candidate", {
      error: message,
    });
    return false;
  }
}

async function promoteRecoveryFile(sourcePath: string, reason: string): Promise<void> {
  logger.warn("Recovering persisted database", { sourcePath, reason });
  recordDiagnostic("storage", "Recovering persisted database", { sourcePath, reason });
  await remove(DB_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  await rename(sourcePath, DB_PATH, {
    oldPathBaseDir: BaseDirectory.AppData,
    newPathBaseDir: BaseDirectory.AppData,
  });
}

async function quarantineFinalDatabase(reason: string): Promise<void> {
  logger.error("Quarantining invalid persisted database", { reason });
  recordDiagnostic("storage", "Quarantining invalid persisted database", { reason }, "error");
  await remove(DB_CORRUPT_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  await rename(DB_PATH, DB_CORRUPT_PATH, {
    oldPathBaseDir: BaseDirectory.AppData,
    newPathBaseDir: BaseDirectory.AppData,
  }).catch(() => undefined);
}

async function readValidCandidate(pathName: string): Promise<Uint8Array | null> {
  if (!(await appDataExists(pathName))) return null;
  const data = await readAppDataFile(pathName);
  return (await validateSqliteBytes(data)) ? data : null;
}

async function restoreMigrationBackupBytes(data: Uint8Array, reason: string): Promise<void> {
  logger.warn("Recovering persisted database from retained migration backup", { reason });
  recordDiagnostic("storage", "Recovering persisted database from retained migration backup", {
    path: WEB_MIGRATION_BACKUP_PATH,
    reason,
  });
  await saveDbFile(data);
}

/** Retain exactly one validated pre-migration sql.js image in Tauri AppData. */
export async function saveDbMigrationBackup(data: Uint8Array): Promise<void> {
  if (!(await validateSqliteBytes(data))) {
    throw new Error("Refusing to retain an invalid pre-migration SQLite image");
  }
  await mkdir(WEB_MIGRATION_BACKUP_DIRECTORY, {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
  await remove(WEB_MIGRATION_BACKUP_TEMP_PATH, { baseDir: BaseDirectory.AppData }).catch(
    () => undefined,
  );
  await writeFile(WEB_MIGRATION_BACKUP_TEMP_PATH, data, { baseDir: BaseDirectory.AppData });

  const previousExists = await appDataExists(WEB_MIGRATION_BACKUP_PATH);
  if (previousExists) {
    await remove(WEB_MIGRATION_BACKUP_PREVIOUS_PATH, {
      baseDir: BaseDirectory.AppData,
    }).catch(() => undefined);
    await rename(WEB_MIGRATION_BACKUP_PATH, WEB_MIGRATION_BACKUP_PREVIOUS_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  }

  try {
    await rename(WEB_MIGRATION_BACKUP_TEMP_PATH, WEB_MIGRATION_BACKUP_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  } catch (error) {
    if (previousExists) {
      await rename(WEB_MIGRATION_BACKUP_PREVIOUS_PATH, WEB_MIGRATION_BACKUP_PATH, {
        oldPathBaseDir: BaseDirectory.AppData,
        newPathBaseDir: BaseDirectory.AppData,
      }).catch(() => undefined);
    }
    throw new Error(
      `Failed to persist pre-migration SQLite backup; migrations were not started: ${String(error)}`,
      { cause: error },
    );
  }

  if (previousExists) {
    await remove(WEB_MIGRATION_BACKUP_PREVIOUS_PATH, {
      baseDir: BaseDirectory.AppData,
    }).catch(() => undefined);
  }
}

export async function restoreDbMigrationBackup(): Promise<void> {
  const data = await readValidCandidate(WEB_MIGRATION_BACKUP_PATH);
  if (!data) throw new Error("No valid retained web migration backup is available");
  await restoreMigrationBackupBytes(data, "explicit operator recovery");
}

export async function loadDbFile(): Promise<Uint8Array | null> {
  try {
    const hadFinal = await appDataExists(DB_PATH);
    const hadTemp = await appDataExists(DB_TEMP_PATH);
    const hadBackup = await appDataExists(DB_BACKUP_PATH);
    const hadMigrationBackup = await appDataExists(WEB_MIGRATION_BACKUP_PATH);

    const finalData = hadFinal ? await readValidCandidate(DB_PATH) : null;
    if (finalData) return finalData;

    if (hadFinal) {
      await quarantineFinalDatabase("final database failed integrity validation");
    }

    const tempData = hadTemp ? await readValidCandidate(DB_TEMP_PATH) : null;
    if (tempData) {
      await promoteRecoveryFile(
        DB_TEMP_PATH,
        "final database missing or invalid with valid tmp present",
      );
      return tempData;
    }

    const backupData = hadBackup ? await readValidCandidate(DB_BACKUP_PATH) : null;
    if (backupData) {
      await promoteRecoveryFile(
        DB_BACKUP_PATH,
        "final database missing or invalid with valid backup present",
      );
      return backupData;
    }

    const migrationBackupData = hadMigrationBackup
      ? await readValidCandidate(WEB_MIGRATION_BACKUP_PATH)
      : null;
    if (migrationBackupData) {
      await restoreMigrationBackupBytes(
        migrationBackupData,
        "final, temporary, and ordinary backup candidates were missing or invalid",
      );
      return migrationBackupData;
    }

    if (hadFinal || hadTemp || hadBackup || hadMigrationBackup) {
      throw new Error(
        "No valid persisted database candidate found; refusing to start with an empty replacement",
      );
    }

    return null;
  } catch (err) {
    recordDiagnostic(
      "storage",
      "Failed to load persisted database; refusing to start with an empty replacement",
      { error: String(err) },
      "error",
    );
    if (isTauri()) {
      throw new Error(
        `Failed to load persisted database; refusing to start with an empty replacement: ${String(err)}`,
        { cause: err },
      );
    }
    return null;
  }
}

export async function saveDbFile(data: Uint8Array): Promise<void> {
  await mkdir(DB_DIR, { baseDir: BaseDirectory.AppData, recursive: true });

  await remove(DB_TEMP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  await writeFile(DB_TEMP_PATH, data, {
    baseDir: BaseDirectory.AppData,
  });

  const finalExists = await exists(DB_PATH, { baseDir: BaseDirectory.AppData });
  if (finalExists) {
    await remove(DB_BACKUP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
    await rename(DB_PATH, DB_BACKUP_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  }

  try {
    await rename(DB_TEMP_PATH, DB_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  } catch (err) {
    recordDiagnostic("storage", "Failed to promote persisted database temp file", {
      error: String(err),
      restoredBackup: finalExists,
    });
    if (finalExists) {
      await rename(DB_BACKUP_PATH, DB_PATH, {
        oldPathBaseDir: BaseDirectory.AppData,
        newPathBaseDir: BaseDirectory.AppData,
      }).catch(() => undefined);
    }
    throw err;
  }

  if (finalExists) {
    await remove(DB_BACKUP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  }
}
