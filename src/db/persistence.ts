import {
  readFile,
  writeFile,
  exists,
  mkdir,
  remove,
  rename,
  BaseDirectory,
} from "@tauri-apps/plugin-fs";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../utils/tauri.js";
import { recordDiagnostic } from "../utils/diagnostics.js";
import { createLogger } from "../utils/logger.js";
import { PersistenceBoundaryError } from "../core/errors.js";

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
export const WEB_SAVE_MARKER_PATH = `${DB_DIR}/${DB_FILE}.save-in-progress.json`;
const WEB_SAVE_MARKER_TEMP_PATH = `${WEB_SAVE_MARKER_PATH}.tmp`;
export const WEB_MIGRATION_BACKUP_DIRECTORY = `${DB_DIR}/backups`;
export const WEB_MIGRATION_BACKUP_PATH = `${WEB_MIGRATION_BACKUP_DIRECTORY}/${DB_FILE}.pre-migration.db`;
const WEB_MIGRATION_BACKUP_TEMP_PATH = `${WEB_MIGRATION_BACKUP_PATH}.tmp`;
const WEB_MIGRATION_BACKUP_PREVIOUS_PATH = `${WEB_MIGRATION_BACKUP_PATH}.previous`;

type DurableDatabaseDirectory = "database" | "migrationBackups";
type WritableDatabaseArtifact = "databaseTemp" | "saveMarkerTemp" | "migrationBackupTemp";
type RemovableDatabaseArtifact =
  | "databaseTemp"
  | "databaseBackup"
  | "saveMarker"
  | "saveMarkerTemp"
  | "migrationBackupTemp"
  | "migrationBackupPrevious";
type DatabaseRenameOperation =
  | "saveMarkerTempToMarker"
  | "databaseToBackup"
  | "databaseTempToDatabase"
  | "databaseBackupToDatabase"
  | "databaseToCorrupt"
  | "migrationBackupToPrevious"
  | "migrationBackupTempToBackup"
  | "migrationBackupPreviousToBackup";

interface NamespaceMutationOutcome {
  applied: boolean;
  durable: boolean;
  error: string | null;
}

const writableArtifactPaths: Record<WritableDatabaseArtifact, string> = {
  databaseTemp: DB_TEMP_PATH,
  saveMarkerTemp: WEB_SAVE_MARKER_TEMP_PATH,
  migrationBackupTemp: WEB_MIGRATION_BACKUP_TEMP_PATH,
};

const removableArtifactPaths: Record<RemovableDatabaseArtifact, string> = {
  databaseTemp: DB_TEMP_PATH,
  databaseBackup: DB_BACKUP_PATH,
  saveMarker: WEB_SAVE_MARKER_PATH,
  saveMarkerTemp: WEB_SAVE_MARKER_TEMP_PATH,
  migrationBackupTemp: WEB_MIGRATION_BACKUP_TEMP_PATH,
  migrationBackupPrevious: WEB_MIGRATION_BACKUP_PREVIOUS_PATH,
};

const renameOperationPaths: Record<DatabaseRenameOperation, readonly [string, string]> = {
  saveMarkerTempToMarker: [WEB_SAVE_MARKER_TEMP_PATH, WEB_SAVE_MARKER_PATH],
  databaseToBackup: [DB_PATH, DB_BACKUP_PATH],
  databaseTempToDatabase: [DB_TEMP_PATH, DB_PATH],
  databaseBackupToDatabase: [DB_BACKUP_PATH, DB_PATH],
  databaseToCorrupt: [DB_PATH, DB_CORRUPT_PATH],
  migrationBackupToPrevious: [WEB_MIGRATION_BACKUP_PATH, WEB_MIGRATION_BACKUP_PREVIOUS_PATH],
  migrationBackupTempToBackup: [WEB_MIGRATION_BACKUP_TEMP_PATH, WEB_MIGRATION_BACKUP_PATH],
  migrationBackupPreviousToBackup: [WEB_MIGRATION_BACKUP_PREVIOUS_PATH, WEB_MIGRATION_BACKUP_PATH],
};

const nativeWriteCommands: Record<WritableDatabaseArtifact, string> = {
  databaseTemp: "durable_write_database_temp",
  saveMarkerTemp: "durable_write_save_marker_temp",
  migrationBackupTemp: "durable_write_migration_backup_temp",
};

class NamespaceMutationError extends Error {
  constructor(
    message: string,
    readonly applied: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "NamespaceMutationError";
  }
}

function isNamespaceMutationOutcome(value: unknown): value is NamespaceMutationOutcome {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<NamespaceMutationOutcome>;
  return (
    typeof candidate.applied === "boolean" &&
    typeof candidate.durable === "boolean" &&
    (typeof candidate.error === "string" || candidate.error === null)
  );
}

async function ensureDatabaseDirectory(directory: DurableDatabaseDirectory): Promise<void> {
  if (isTauri()) {
    await invoke("durable_ensure_database_directory", { directory });
    return;
  }
  await mkdir(directory === "database" ? DB_DIR : WEB_MIGRATION_BACKUP_DIRECTORY, {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
}

async function writeDatabaseArtifact(
  artifact: WritableDatabaseArtifact,
  data: Uint8Array,
): Promise<void> {
  if (isTauri()) {
    // Raw IPC avoids serializing a whole sql.js image as a JSON number array.
    await invoke(nativeWriteCommands[artifact], data);
    return;
  }
  await writeFile(writableArtifactPaths[artifact], data, { baseDir: BaseDirectory.AppData });
}

async function renameDatabaseArtifact(operation: DatabaseRenameOperation): Promise<void> {
  if (isTauri()) {
    let outcome: unknown;
    try {
      outcome = await invoke<NamespaceMutationOutcome>("durable_rename_database_artifact", {
        operation,
      });
    } catch (cause) {
      // A lost IPC response cannot prove whether the native operation ran.
      throw new NamespaceMutationError(String(cause), true, { cause });
    }
    if (!isNamespaceMutationOutcome(outcome)) {
      throw new NamespaceMutationError("Native database rename returned an invalid outcome", true);
    }
    if (!outcome.durable) {
      throw new NamespaceMutationError(
        outcome.error ?? "Native database rename did not reach stable storage",
        outcome.applied,
      );
    }
    return;
  }

  const [source, destination] = renameOperationPaths[operation];
  try {
    await rename(source, destination, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  } catch (cause) {
    throw new NamespaceMutationError(String(cause), false, { cause });
  }
}

async function removeDatabaseArtifact(artifact: RemovableDatabaseArtifact): Promise<void> {
  if (isTauri()) {
    let outcome: unknown;
    try {
      outcome = await invoke<NamespaceMutationOutcome>("durable_remove_database_artifact", {
        artifact,
      });
    } catch (cause) {
      throw new NamespaceMutationError(String(cause), true, { cause });
    }
    if (!isNamespaceMutationOutcome(outcome)) {
      throw new NamespaceMutationError("Native database removal returned an invalid outcome", true);
    }
    if (!outcome.durable) {
      throw new NamespaceMutationError(
        outcome.error ?? "Native database removal did not reach stable storage",
        outcome.applied,
      );
    }
    return;
  }

  try {
    await remove(removableArtifactPaths[artifact], { baseDir: BaseDirectory.AppData });
  } catch (cause) {
    throw new NamespaceMutationError(String(cause), false, { cause });
  }
}

interface WebSaveMarker {
  version: 1;
  stagedSha256: string;
  stagedSize: number;
  hadFinal: boolean;
}

async function appDataExists(pathName: string): Promise<boolean> {
  return exists(pathName, { baseDir: BaseDirectory.AppData });
}

async function readAppDataFile(pathName: string): Promise<Uint8Array> {
  return readFile(pathName, { baseDir: BaseDirectory.AppData });
}

async function sha256(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(data));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function createWebSaveMarker(data: Uint8Array, hadFinal: boolean): Promise<WebSaveMarker> {
  return {
    version: 1,
    stagedSha256: await sha256(data),
    stagedSize: data.byteLength,
    hadFinal,
  };
}

async function writeWebSaveMarker(marker: WebSaveMarker): Promise<void> {
  if (await appDataExists(WEB_SAVE_MARKER_PATH)) {
    throw new Error(
      `An interrupted sql.js save marker remains at "${WEB_SAVE_MARKER_PATH}"; restart Junban so recovery can complete before writing again`,
    );
  }
  if (await appDataExists(WEB_SAVE_MARKER_TEMP_PATH)) {
    await removeDatabaseArtifact("saveMarkerTemp");
  }
  await writeDatabaseArtifact("saveMarkerTemp", new TextEncoder().encode(JSON.stringify(marker)));
  await renameDatabaseArtifact("saveMarkerTempToMarker");
}

async function readWebSaveMarker(): Promise<WebSaveMarker | null> {
  if (!(await appDataExists(WEB_SAVE_MARKER_PATH))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(await readAppDataFile(WEB_SAVE_MARKER_PATH)));
  } catch (error) {
    throw new Error(
      `The interrupted sql.js save marker at "${WEB_SAVE_MARKER_PATH}" is unreadable. Preserve the entire "${DB_DIR}" AppData directory and restore only with operator assistance.`,
      { cause: error },
    );
  }
  const candidate = parsed as Partial<WebSaveMarker>;
  if (
    candidate.version !== 1 ||
    typeof candidate.stagedSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(candidate.stagedSha256) ||
    typeof candidate.stagedSize !== "number" ||
    !Number.isSafeInteger(candidate.stagedSize) ||
    candidate.stagedSize < 0 ||
    typeof candidate.hadFinal !== "boolean"
  ) {
    throw new Error(
      `The interrupted sql.js save marker at "${WEB_SAVE_MARKER_PATH}" has an unsupported shape. Preserve the entire "${DB_DIR}" AppData directory and restore only with operator assistance.`,
    );
  }
  return candidate as WebSaveMarker;
}

async function matchesStagedGeneration(data: Uint8Array, marker: WebSaveMarker): Promise<boolean> {
  return data.byteLength === marker.stagedSize && (await sha256(data)) === marker.stagedSha256;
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

async function readValidCandidate(pathName: string): Promise<Uint8Array | null> {
  if (!(await appDataExists(pathName))) return null;
  const data = await readAppDataFile(pathName);
  return (await validateSqliteBytes(data)) ? data : null;
}

async function clearWebSaveMarker(): Promise<void> {
  await removeDatabaseArtifact("saveMarker");
}

async function quarantineFinalDatabase(reason: string): Promise<void> {
  if (await appDataExists(DB_CORRUPT_PATH)) {
    throw new Error(
      `Refusing to replace "${DB_CORRUPT_PATH}" while quarantining an invalid database. Preserve the entire "${DB_DIR}" AppData directory and recover manually.`,
    );
  }
  logger.error("Quarantining invalid persisted database", { reason });
  recordDiagnostic("storage", "Quarantining invalid persisted database", { reason }, "error");
  await renameDatabaseArtifact("databaseToCorrupt");
}

async function promoteEligibleRecoveryFile(
  sourcePath: string,
  reason: string,
  hadInvalidFinal: boolean,
): Promise<void> {
  logger.warn("Recovering eligible current-generation persisted database", {
    sourcePath,
    reason,
  });
  recordDiagnostic("storage", "Recovering eligible current-generation persisted database", {
    sourcePath,
    reason,
  });
  if (hadInvalidFinal) {
    await quarantineFinalDatabase(reason);
  }
  await renameDatabaseArtifact(
    sourcePath === DB_BACKUP_PATH ? "databaseBackupToDatabase" : "databaseTempToDatabase",
  );
  if (sourcePath !== DB_BACKUP_PATH && (await appDataExists(DB_BACKUP_PATH))) {
    await removeDatabaseArtifact("databaseBackup");
  }
  await clearWebSaveMarker();
}

function noEligibleCandidateError(hadMigrationBackup: boolean): Error {
  const migrationGuidance = hadMigrationBackup
    ? ` A retained pre-migration snapshot exists at "${WEB_MIGRATION_BACKUP_PATH}", but migration snapshots are never selected automatically. Stop Junban, preserve the entire "${DB_DIR}" AppData directory, then explicitly restore only if the operator accepts rolling back to older schema/data: junban recovery restore "<absolute AppData>/${WEB_MIGRATION_BACKUP_PATH}" --db "<absolute AppData>/${DB_PATH}".`
    : ` Preserve the entire "${DB_DIR}" AppData directory and seek SQLite recovery assistance.`;
  return new Error(
    `No eligible current-generation persisted database candidate was found; refusing to start with an empty replacement.${migrationGuidance}`,
  );
}

/** Retain exactly one validated pre-migration sql.js image in Tauri AppData. */
export async function saveDbMigrationBackup(data: Uint8Array): Promise<void> {
  if (!(await validateSqliteBytes(data))) {
    throw new Error("Refusing to retain an invalid pre-migration SQLite image");
  }
  await ensureDatabaseDirectory("migrationBackups");
  if (await appDataExists(WEB_MIGRATION_BACKUP_TEMP_PATH)) {
    await removeDatabaseArtifact("migrationBackupTemp");
  }
  await writeDatabaseArtifact("migrationBackupTemp", data);

  if (await appDataExists(WEB_MIGRATION_BACKUP_PREVIOUS_PATH)) {
    // A .previous file can survive power loss between the two backup renames.
    // The newly synced temp now protects the still-unmigrated live image.
    await removeDatabaseArtifact("migrationBackupPrevious");
  }
  const previousExists = await appDataExists(WEB_MIGRATION_BACKUP_PATH);
  if (previousExists) {
    try {
      await renameDatabaseArtifact("migrationBackupToPrevious");
    } catch (error) {
      if (error instanceof NamespaceMutationError && error.applied) {
        await renameDatabaseArtifact("migrationBackupPreviousToBackup").catch(() => undefined);
      }
      throw new Error(
        `Failed to prepare the previous pre-migration SQLite backup; migrations were not started: ${String(error)}`,
        { cause: error },
      );
    }
  }

  try {
    await renameDatabaseArtifact("migrationBackupTempToBackup");
  } catch (error) {
    if (previousExists) {
      await renameDatabaseArtifact("migrationBackupPreviousToBackup").catch(() => undefined);
    }
    throw new Error(
      `Failed to persist pre-migration SQLite backup; migrations were not started: ${String(error)}`,
      { cause: error },
    );
  }

  if (previousExists) {
    try {
      await removeDatabaseArtifact("migrationBackupPrevious");
    } catch (error) {
      throw new Error(
        `The pre-migration SQLite backup was published, but previous-backup cleanup was not durable; migrations were not started: ${String(error)}`,
        { cause: error },
      );
    }
  }
}

/** Explicitly roll back to the retained pre-migration sql.js image. */
export async function restoreDbMigrationBackup(): Promise<void> {
  const data = await readValidCandidate(WEB_MIGRATION_BACKUP_PATH);
  if (!data) {
    recordDiagnostic(
      "migration",
      "Explicit sql.js migration restore was rejected because the snapshot is missing or invalid",
      { path: WEB_MIGRATION_BACKUP_PATH },
      "error",
    );
    throw new Error("No valid retained web migration backup is available for explicit restore");
  }
  await saveDbFile(data);
  logger.warn("Explicitly restored retained pre-migration sql.js snapshot", {
    path: WEB_MIGRATION_BACKUP_PATH,
  });
  recordDiagnostic(
    "migration",
    "Explicitly restored retained pre-migration sql.js snapshot",
    {
      path: WEB_MIGRATION_BACKUP_PATH,
      automaticSelection: false,
      warning: "The database was intentionally rolled back to an older migration snapshot",
    },
    "warn",
  );
}

export async function loadDbFile(): Promise<Uint8Array | null> {
  try {
    const hadFinal = await appDataExists(DB_PATH);
    const hadTemp = await appDataExists(DB_TEMP_PATH);
    const hadBackup = await appDataExists(DB_BACKUP_PATH);
    const hadMigrationBackup = await appDataExists(WEB_MIGRATION_BACKUP_PATH);
    const saveMarker = await readWebSaveMarker();

    const finalData = hadFinal ? await readValidCandidate(DB_PATH) : null;
    if (finalData) {
      if (saveMarker) {
        if (hadTemp && hadBackup) {
          throw new Error(
            `Interrupted sql.js save has live, temp, and backup files simultaneously. Preserve the entire "${DB_DIR}" AppData directory for operator recovery.`,
          );
        }
        if (hadTemp) {
          const tempBytes = await readAppDataFile(DB_TEMP_PATH);
          if (!(await matchesStagedGeneration(tempBytes, saveMarker))) {
            throw new Error(
              `The sql.js temp file does not match its current-generation save marker. Preserve the entire "${DB_DIR}" AppData directory for operator recovery.`,
            );
          }
          await removeDatabaseArtifact("databaseTemp");
          await clearWebSaveMarker();
          recordDiagnostic(
            "storage",
            "Rolled back an interrupted sql.js save before final-file quarantine",
            { retainedFinal: DB_PATH },
            "warn",
          );
        } else if (await matchesStagedGeneration(finalData, saveMarker)) {
          if (hadBackup) {
            await removeDatabaseArtifact("databaseBackup");
          }
          await clearWebSaveMarker();
          recordDiagnostic(
            "storage",
            "Completed cleanup for a published current-generation sql.js save",
            { retainedFinal: DB_PATH },
            "warn",
          );
        } else if (!hadBackup) {
          await clearWebSaveMarker();
          recordDiagnostic(
            "storage",
            "Rolled back an interrupted sql.js save whose staged file was unavailable",
            { retainedFinal: DB_PATH },
            "warn",
          );
        } else {
          throw new Error(
            `The live sql.js database does not match its current-generation save marker while a backup is present. Preserve the entire "${DB_DIR}" AppData directory for operator recovery.`,
          );
        }
      }
      return finalData;
    }

    let eligibleTemp: Uint8Array | null = null;
    let eligibleBackup: Uint8Array | null = null;
    if (saveMarker && hadTemp) {
      const tempData = await readValidCandidate(DB_TEMP_PATH);
      if (tempData && (await matchesStagedGeneration(tempData, saveMarker))) {
        eligibleTemp = tempData;
      } else {
        recordDiagnostic(
          "storage",
          "Refused an ineligible sql.js temp recovery candidate",
          { path: DB_TEMP_PATH, reason: "invalid or not from the marked current generation" },
          "warn",
        );
      }
    }
    if (saveMarker?.hadFinal && hadBackup) {
      eligibleBackup = await readValidCandidate(DB_BACKUP_PATH);
    }

    if (eligibleTemp) {
      await promoteEligibleRecoveryFile(
        DB_TEMP_PATH,
        "final database missing or invalid with a marked current-generation temp present",
        hadFinal,
      );
      return eligibleTemp;
    }
    if (eligibleBackup) {
      await promoteEligibleRecoveryFile(
        DB_BACKUP_PATH,
        "final database missing or invalid with a marked ordinary backup present",
        hadFinal,
      );
      return eligibleBackup;
    }

    if (hadFinal || hadTemp || hadBackup || hadMigrationBackup || saveMarker) {
      throw noEligibleCandidateError(hadMigrationBackup);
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

async function recoverPublishedSaveCleanup(): Promise<boolean> {
  const marker = await readWebSaveMarker();
  if (!marker || !(await appDataExists(DB_PATH)) || (await appDataExists(DB_TEMP_PATH))) {
    return false;
  }

  const finalData = await readAppDataFile(DB_PATH);
  if (!(await matchesStagedGeneration(finalData, marker))) return false;

  try {
    if (await appDataExists(DB_BACKUP_PATH)) {
      await removeDatabaseArtifact("databaseBackup");
    }
    await clearWebSaveMarker();
  } catch (cause) {
    throw new PersistenceBoundaryError(
      "The current sql.js image was published, but its recovery metadata could not be cleaned up",
      "published",
      { cause },
    );
  }
  recordDiagnostic(
    "storage",
    "Completed in-process cleanup for a published current-generation sql.js save",
    { retainedFinal: DB_PATH },
    "warn",
  );
  return true;
}

/**
 * Publish a sql.js image. Packaged Tauri resolves only after native content and
 * namespace durability barriers; the non-Tauri fallback provides logical
 * temp/marker ordering but is necessarily best effort across power loss.
 */
export async function saveDbFile(data: Uint8Array): Promise<void> {
  try {
    await ensureDatabaseDirectory("database");
    if (await appDataExists(WEB_SAVE_MARKER_PATH)) {
      if (!(await recoverPublishedSaveCleanup())) {
        throw new PersistenceBoundaryError(
          `Cannot save while "${WEB_SAVE_MARKER_PATH}" records an interrupted write; restart Junban to recover it`,
          "ambiguous",
        );
      }
    }

    if (await appDataExists(DB_TEMP_PATH)) {
      await removeDatabaseArtifact("databaseTemp");
    }
    await writeDatabaseArtifact("databaseTemp", data);

    const staleBackupExists = await appDataExists(DB_BACKUP_PATH);
    if (staleBackupExists) {
      try {
        await removeDatabaseArtifact("databaseBackup");
      } catch (cause) {
        throw new PersistenceBoundaryError(
          `Failed to remove an unmarked stale sql.js backup before saving; the live database was left in place: ${String(cause)}`,
          "pre-publication",
          { cause },
        );
      }
    }

    const finalExists = await appDataExists(DB_PATH);
    await writeWebSaveMarker(await createWebSaveMarker(data, finalExists));

    let finalQuarantined = false;
    let promotionApplied = false;
    try {
      if (finalExists) {
        try {
          await renameDatabaseArtifact("databaseToBackup");
          finalQuarantined = true;
        } catch (cause) {
          finalQuarantined = cause instanceof NamespaceMutationError && cause.applied;
          throw cause;
        }
      }

      try {
        await renameDatabaseArtifact("databaseTempToDatabase");
        promotionApplied = true;
      } catch (cause) {
        promotionApplied = cause instanceof NamespaceMutationError && cause.applied;
        throw cause;
      }
    } catch (cause) {
      let restoredBackup = false;
      if (finalQuarantined && !promotionApplied) {
        try {
          await renameDatabaseArtifact("databaseBackupToDatabase");
          restoredBackup = true;
          await removeDatabaseArtifact("databaseTemp").catch(() => undefined);
          await clearWebSaveMarker().catch(() => undefined);
        } catch {
          // Publication is ambiguous when restoration itself cannot be confirmed.
        }
      }
      recordDiagnostic("storage", "Failed to promote persisted database temp file", {
        error: String(cause),
        restoredBackup,
        promotionApplied,
      });
      throw new PersistenceBoundaryError(
        cause instanceof Error ? cause.message : "Failed to promote persisted database temp file",
        restoredBackup || (!finalQuarantined && !promotionApplied)
          ? "pre-publication"
          : "ambiguous",
        { cause },
      );
    }

    try {
      if (finalExists) {
        await removeDatabaseArtifact("databaseBackup");
      }
      await clearWebSaveMarker();
    } catch (cause) {
      throw new PersistenceBoundaryError(
        "The current sql.js image was published, but backup/marker cleanup failed",
        "published",
        { cause },
      );
    }
  } catch (error) {
    if (error instanceof PersistenceBoundaryError) throw error;
    throw new PersistenceBoundaryError(
      error instanceof Error ? error.message : "Failed to prepare the sql.js image for publication",
      "pre-publication",
      { cause: error },
    );
  }
}
