import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { directoryFsyncSupported, fileFsyncOpenFlag } from "../utils/fsync-policy.js";
import { DESKTOP_SERVER_ENV } from "./protocol.js";

export const DESKTOP_STORAGE_AUTHORITY_FORMAT = "junban-desktop-storage-authority" as const;
export const DESKTOP_STORAGE_AUTHORITY_VERSION = 1 as const;
export const DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION = 1 as const;
export const DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES = 16 * 1024;
export const DESKTOP_STORAGE_DATABASE_MAX_BYTES = 4 * 1024 * 1024 * 1024;

const DATABASE_FILE = "junban.db";
const TEMP_FILE = `${DATABASE_FILE}.tmp`;
const BACKUP_FILE = `${DATABASE_FILE}.bak`;
const CORRUPT_FILE = `${DATABASE_FILE}.corrupt`;
const SAVE_MARKER_FILE = `${DATABASE_FILE}.save-in-progress.json`;
const SAVE_MARKER_TEMP_FILE = `${SAVE_MARKER_FILE}.tmp`;
const LEGACY_GUARD_MARKER_TEMP_FILE = `${SAVE_MARKER_FILE}.authority.tmp`;
const LEGACY_WAL_FILE = `${DATABASE_FILE}-wal`;
const LEGACY_SHM_FILE = `${DATABASE_FILE}-shm`;
const AUTHORITY_MARKER_FILE = "storage-authority.json";
const AUTHORITY_MARKER_TEMP_FILE = `${AUTHORITY_MARKER_FILE}.tmp`;
const SERVER_DATABASE_TEMP_FILE = `${DATABASE_FILE}.authority.tmp`;
const CUTOVER_BACKUP_DIRECTORY = path.join("backups", "desktop-authority-v1");
const CUTOVER_BACKUP_FILE = "junban.db.pre-cutover.db";
const CUTOVER_BACKUP_TEMP_FILE = `${CUTOVER_BACKUP_FILE}.tmp`;
const LEGACY_GUARD_BYTES = Buffer.from(
  "JUNBAN DESKTOP STORAGE AUTHORITY — DO NOT OPEN AS SQLITE\n",
);
const LEGACY_GUARD_STAGED_SHA256 = "0".repeat(64);

export type DesktopStorageAuthorityBoundary =
  | "backup-temp-synced"
  | "backup-published"
  | "server-temp-synced"
  | "server-database-published"
  | "authority-temp-synced"
  | "authority-published"
  | "legacy-guard-temp-synced"
  | "legacy-guard-marker-published"
  | "legacy-final-removed"
  | "legacy-backup-removed";

export interface DesktopStorageAuthorityOptions {
  legacyDirectory: string;
  serverDirectory: string;
  buildVersion: string;
  onBoundary?: (boundary: DesktopStorageAuthorityBoundary) => void | Promise<void>;
}

export interface DesktopStorageAuthorityResult {
  status: "fresh" | "migrated" | "existing";
  databasePath: string;
  backupPath: string | null;
}

interface LegacySaveMarker {
  version: 1;
  stagedSha256: string;
  stagedSize: number;
  hadFinal: boolean;
}

interface DesktopStorageAuthorityMarker {
  format: typeof DESKTOP_STORAGE_AUTHORITY_FORMAT;
  version: typeof DESKTOP_STORAGE_AUTHORITY_VERSION;
  protocol: typeof DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION;
  createdByBuildVersion: string;
  source: "fresh" | "legacy-final" | "legacy-temp" | "legacy-backup";
  sourceSha256: string | null;
  backup: typeof CUTOVER_BACKUP_FILE | null;
}

interface Candidate {
  source: DesktopStorageAuthorityMarker["source"];
  path: string;
  sha256: string;
}

interface AuthorityPaths {
  legacyDirectory: string;
  serverDirectory: string;
  final: string;
  temp: string;
  backup: string;
  corrupt: string;
  saveMarker: string;
  saveMarkerTemp: string;
  legacyGuardMarkerTemp: string;
  legacyWal: string;
  legacyShm: string;
  serverDatabase: string;
  serverTemp: string;
  authorityMarker: string;
  authorityMarkerTemp: string;
  cutoverBackupDirectory: string;
  cutoverBackup: string;
  cutoverBackupTemp: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
}

function requireAbsoluteDirectory(value: string, name: string): string {
  if (
    !value ||
    Buffer.byteLength(value, "utf8") > 4_096 ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  ) {
    throw new Error(`${name} must be a bounded absolute path`);
  }
  return path.resolve(value);
}

function authorityPaths(options: DesktopStorageAuthorityOptions): AuthorityPaths {
  const legacyDirectory = requireAbsoluteDirectory(
    options.legacyDirectory,
    "legacy database directory",
  );
  const serverDirectory = requireAbsoluteDirectory(
    options.serverDirectory,
    "server database directory",
  );
  if (
    serverDirectory === legacyDirectory ||
    !serverDirectory.startsWith(`${legacyDirectory}${path.sep}`)
  ) {
    throw new Error("Server database directory must be a child of the legacy database directory");
  }
  return {
    legacyDirectory,
    serverDirectory,
    final: path.join(legacyDirectory, DATABASE_FILE),
    temp: path.join(legacyDirectory, TEMP_FILE),
    backup: path.join(legacyDirectory, BACKUP_FILE),
    corrupt: path.join(legacyDirectory, CORRUPT_FILE),
    saveMarker: path.join(legacyDirectory, SAVE_MARKER_FILE),
    saveMarkerTemp: path.join(legacyDirectory, SAVE_MARKER_TEMP_FILE),
    legacyGuardMarkerTemp: path.join(legacyDirectory, LEGACY_GUARD_MARKER_TEMP_FILE),
    legacyWal: path.join(legacyDirectory, LEGACY_WAL_FILE),
    legacyShm: path.join(legacyDirectory, LEGACY_SHM_FILE),
    serverDatabase: path.join(serverDirectory, DATABASE_FILE),
    serverTemp: path.join(serverDirectory, SERVER_DATABASE_TEMP_FILE),
    authorityMarker: path.join(serverDirectory, AUTHORITY_MARKER_FILE),
    authorityMarkerTemp: path.join(serverDirectory, AUTHORITY_MARKER_TEMP_FILE),
    cutoverBackupDirectory: path.join(legacyDirectory, CUTOVER_BACKUP_DIRECTORY),
    cutoverBackup: path.join(legacyDirectory, CUTOVER_BACKUP_DIRECTORY, CUTOVER_BACKUP_FILE),
    cutoverBackupTemp: path.join(
      legacyDirectory,
      CUTOVER_BACKUP_DIRECTORY,
      CUTOVER_BACKUP_TEMP_FILE,
    ),
  };
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function assertPlainEntry(filePath: string, type: "file" | "directory"): Promise<void> {
  const details = await lstat(filePath);
  if (details.isSymbolicLink() || (type === "file" ? !details.isFile() : !details.isDirectory())) {
    throw new Error(`Desktop storage authority refuses a non-${type} namespace entry`);
  }
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  const existed = await exists(directory);
  const parent = path.dirname(directory);
  const parentExisted = await exists(parent);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await assertPlainEntry(directory, "directory");
  if (process.platform !== "win32") await chmod(directory, 0o700);
  await syncDirectory(directory);
  if (!existed) {
    await syncDirectory(parent);
    if (!parentExisted) {
      const grandparent = path.dirname(parent);
      if (grandparent !== parent) await syncDirectory(grandparent);
    }
  }
}

async function syncFile(filePath: string): Promise<void> {
  const handle = await open(filePath, fileFsyncOpenFlag());
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory: string): Promise<void> {
  if (!directoryFsyncSupported()) return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function removeIfPresent(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
  await syncDirectory(path.dirname(filePath));
}

async function publishRename(source: string, destination: string): Promise<void> {
  await rename(source, destination);
  await syncDirectory(path.dirname(destination));
}

async function sha256File(filePath: string): Promise<string> {
  const details = await stat(filePath);
  if (!details.isFile() || details.size > DESKTOP_STORAGE_DATABASE_MAX_BYTES) {
    throw new Error("Desktop storage database candidate is missing, invalid, or too large");
  }
  const hash = createHash("sha256");
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (position < details.size) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    if (position !== details.size)
      throw new Error("Desktop storage database candidate changed while reading");
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function validSqliteCandidate(filePath: string): Promise<Candidate["sha256"] | null> {
  if (!(await exists(filePath))) return null;
  await assertPlainEntry(filePath, "file");
  try {
    const checksum = await sha256File(filePath);
    const database = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
      const row = database.pragma("quick_check", { simple: true });
      if (row !== "ok") return null;
    } finally {
      database.close();
    }
    return checksum;
  } catch {
    return null;
  }
}

async function readBoundedJson(filePath: string, maximumBytes: number): Promise<unknown> {
  const details = await lstat(filePath);
  if (details.isSymbolicLink() || !details.isFile() || details.size > maximumBytes)
    throw new Error("Authority marker is invalid or oversized");
  return JSON.parse(await readFile(filePath, "utf8")) as unknown;
}

async function readLegacySaveMarker(filePath: string): Promise<LegacySaveMarker | null> {
  if (!(await exists(filePath))) return null;
  let value: unknown;
  try {
    value = await readBoundedJson(filePath, DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES);
  } catch {
    throw new Error("LEGACY_SAVE_MARKER_INVALID");
  }
  if (
    !isPlainObject(value) ||
    !exactKeys(value, ["version", "stagedSha256", "stagedSize", "hadFinal"]) ||
    value.version !== 1 ||
    typeof value.stagedSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.stagedSha256) ||
    !Number.isSafeInteger(value.stagedSize) ||
    Number(value.stagedSize) < 0 ||
    typeof value.hadFinal !== "boolean"
  ) {
    throw new Error("LEGACY_SAVE_MARKER_INVALID");
  }
  return value as unknown as LegacySaveMarker;
}

async function matchesMarker(filePath: string, marker: LegacySaveMarker): Promise<boolean> {
  const details = await lstat(filePath);
  if (details.isSymbolicLink() || !details.isFile()) return false;
  return details.size === marker.stagedSize && (await sha256File(filePath)) === marker.stagedSha256;
}

async function selectLegacyCandidate(paths: AuthorityPaths): Promise<Candidate | null> {
  if ((await exists(paths.legacyWal)) || (await exists(paths.legacyShm))) {
    throw new Error("LEGACY_DATABASE_WAL_RECOVERY_REQUIRED");
  }
  const [hadFinal, hadTemp, hadBackup, marker] = await Promise.all([
    exists(paths.final),
    exists(paths.temp),
    exists(paths.backup),
    readLegacySaveMarker(paths.saveMarker),
  ]);
  const finalSha = hadFinal ? await validSqliteCandidate(paths.final) : null;

  if (finalSha) {
    if (marker) {
      if (hadTemp && hadBackup) throw new Error("LEGACY_SAVE_AMBIGUOUS");
      if (hadTemp && !(await matchesMarker(paths.temp, marker))) {
        throw new Error("LEGACY_TEMP_GENERATION_MISMATCH");
      }
      if (!hadTemp && hadBackup && !(await matchesMarker(paths.final, marker))) {
        throw new Error("LEGACY_SAVE_AMBIGUOUS");
      }
    }
    return { source: "legacy-final", path: paths.final, sha256: finalSha };
  }

  const tempSha = marker && hadTemp ? await validSqliteCandidate(paths.temp) : null;
  const eligibleTemp = tempSha && marker && (await matchesMarker(paths.temp, marker));
  const backupSha = marker?.hadFinal && hadBackup ? await validSqliteCandidate(paths.backup) : null;

  if (eligibleTemp && tempSha) return { source: "legacy-temp", path: paths.temp, sha256: tempSha };
  if (backupSha) return { source: "legacy-backup", path: paths.backup, sha256: backupSha };

  const migrationBackup = path.join(paths.legacyDirectory, "backups", "junban.db.pre-migration.db");
  if (hadFinal || hadTemp || hadBackup || marker || (await exists(migrationBackup))) {
    throw new Error("LEGACY_DATABASE_RECOVERY_REQUIRED");
  }
  return null;
}

function parseAuthorityMarker(value: unknown): DesktopStorageAuthorityMarker {
  if (
    !isPlainObject(value) ||
    !exactKeys(value, [
      "format",
      "version",
      "protocol",
      "createdByBuildVersion",
      "source",
      "sourceSha256",
      "backup",
    ]) ||
    value.format !== DESKTOP_STORAGE_AUTHORITY_FORMAT ||
    value.version !== DESKTOP_STORAGE_AUTHORITY_VERSION ||
    value.protocol !== DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION ||
    !isBuildVersion(value.createdByBuildVersion) ||
    !["fresh", "legacy-final", "legacy-temp", "legacy-backup"].includes(String(value.source)) ||
    !(
      value.sourceSha256 === null ||
      (typeof value.sourceSha256 === "string" && /^[a-f0-9]{64}$/.test(value.sourceSha256))
    ) ||
    !(value.backup === null || value.backup === CUTOVER_BACKUP_FILE)
  ) {
    throw new Error("DESKTOP_STORAGE_AUTHORITY_INVALID");
  }
  const marker = value as unknown as DesktopStorageAuthorityMarker;
  const hasFreshShape = marker.sourceSha256 === null && marker.backup === null;
  const hasMigratedShape = marker.sourceSha256 !== null && marker.backup === CUTOVER_BACKUP_FILE;
  if (
    (marker.source === "fresh" && !hasFreshShape) ||
    (marker.source !== "fresh" && !hasMigratedShape)
  ) {
    throw new Error("DESKTOP_STORAGE_AUTHORITY_INVALID");
  }
  return marker;
}

async function isPristineEmptyDatabase(filePath: string): Promise<boolean> {
  if (!(await validSqliteCandidate(filePath))) return false;
  let database: Database.Database | null = null;
  try {
    database = new Database(filePath, { readonly: true, fileMustExist: true });
    const count = database
      .prepare("SELECT COUNT(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
      .pluck()
      .get();
    return count === 0;
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

async function createPristineDatabase(destination: string): Promise<string> {
  await rm(destination, { force: true });
  const database = new Database(destination);
  try {
    database.pragma("journal_mode = DELETE");
    database.exec("VACUUM");
  } finally {
    database.close();
  }
  if (process.platform !== "win32") await chmod(destination, 0o600);
  await syncFile(destination);
  const sha256 = await validSqliteCandidate(destination);
  if (!sha256) throw new Error("DESKTOP_STORAGE_FRESH_DATABASE_INVALID");
  return sha256;
}

async function copyVerifiedDatabase(
  source: string,
  destination: string,
  expectedSha256: string,
): Promise<void> {
  await rm(destination, { force: true });
  await copyFile(source, destination);
  await syncFile(destination);
  const actualSha256 = await validSqliteCandidate(destination);
  if (actualSha256 !== expectedSha256) {
    throw new Error("DESKTOP_STORAGE_COPY_VERIFICATION_FAILED");
  }
}

async function publishVerifiedDatabase(
  tempPath: string,
  finalPath: string,
  expectedSha256: string,
  conflictCode: string,
): Promise<void> {
  if (await exists(finalPath)) {
    if ((await validSqliteCandidate(finalPath)) !== expectedSha256) throw new Error(conflictCode);
    await removeIfPresent(tempPath);
    return;
  }
  try {
    await publishRename(tempPath, finalPath);
  } catch (error) {
    if (!(await exists(finalPath)) || (await validSqliteCandidate(finalPath)) !== expectedSha256) {
      throw error;
    }
    await removeIfPresent(tempPath);
  }
}

async function writeSynced(filePath: string, data: Uint8Array): Promise<void> {
  await rm(filePath, { force: true });
  await writeFile(filePath, data, { mode: 0o600, flag: "wx" });
  await syncFile(filePath);
}

function jsonBytes(value: unknown): Buffer {
  const data = Buffer.from(`${JSON.stringify(value)}\n`);
  if (data.byteLength > DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES) {
    throw new Error("Desktop storage authority marker is oversized");
  }
  return data;
}

async function exactPlainFile(filePath: string, expected: Uint8Array): Promise<boolean> {
  if (!(await exists(filePath))) return false;
  try {
    const details = await lstat(filePath);
    if (details.isSymbolicLink() || !details.isFile() || details.size !== expected.byteLength) {
      return false;
    }
    return Buffer.from(await readFile(filePath)).equals(Buffer.from(expected));
  } catch {
    return false;
  }
}

async function publishImmutableFile(
  tempPath: string,
  finalPath: string,
  expected: Uint8Array,
  conflictCode: string,
): Promise<void> {
  if (await exists(finalPath)) {
    if (!(await exactPlainFile(finalPath, expected))) throw new Error(conflictCode);
    await removeIfPresent(tempPath);
    return;
  }
  try {
    await publishRename(tempPath, finalPath);
  } catch (error) {
    if (!(await exactPlainFile(finalPath, expected))) throw error;
    await removeIfPresent(tempPath);
  }
}

const LEGACY_GUARD_MARKER: LegacySaveMarker = {
  version: 1,
  stagedSha256: LEGACY_GUARD_STAGED_SHA256,
  stagedSize: 0,
  hadFinal: false,
};
const LEGACY_GUARD_MARKER_BYTES = jsonBytes(LEGACY_GUARD_MARKER);

/** First-cutover-only cleanup. Existing authority must never call this destructive path. */
async function publishFirstCutoverLegacyGuard(
  paths: AuthorityPaths,
  onBoundary: DesktopStorageAuthorityOptions["onBoundary"],
): Promise<void> {
  await writeSynced(paths.temp, LEGACY_GUARD_BYTES);
  await onBoundary?.("legacy-guard-temp-synced");

  if (await exists(paths.final)) await removeIfPresent(paths.final);
  await onBoundary?.("legacy-final-removed");
  if (await exists(paths.backup)) await removeIfPresent(paths.backup);
  await onBoundary?.("legacy-backup-removed");
  if (await exists(paths.saveMarkerTemp)) await removeIfPresent(paths.saveMarkerTemp);

  // Removing/replacing an old save marker is safe only after every SQLite
  // candidate is gone. If Windows stops between these operations, the synced
  // guard marker temp plus authority transition marker make replay deterministic.
  await writeSynced(paths.legacyGuardMarkerTemp, LEGACY_GUARD_MARKER_BYTES);
  if (await exists(paths.saveMarker)) await removeIfPresent(paths.saveMarker);
  await publishRename(paths.legacyGuardMarkerTemp, paths.saveMarker);
  await onBoundary?.("legacy-guard-marker-published");
}

async function publishGuardIntoCleanNamespace(
  paths: AuthorityPaths,
  onBoundary: DesktopStorageAuthorityOptions["onBoundary"],
): Promise<void> {
  if (!(await exactPlainFile(paths.temp, LEGACY_GUARD_BYTES))) {
    await writeSynced(paths.temp, LEGACY_GUARD_BYTES);
    await onBoundary?.("legacy-guard-temp-synced");
  }
  if (!(await exactPlainFile(paths.legacyGuardMarkerTemp, LEGACY_GUARD_MARKER_BYTES))) {
    await writeSynced(paths.legacyGuardMarkerTemp, LEGACY_GUARD_MARKER_BYTES);
  }
  await publishRename(paths.legacyGuardMarkerTemp, paths.saveMarker);
  await onBoundary?.("legacy-guard-marker-published");
}

async function validateOrRecreateExistingLegacyGuard(
  paths: AuthorityPaths,
  onBoundary: DesktopStorageAuthorityOptions["onBoundary"],
): Promise<void> {
  try {
    const [final, temp, backup, saveMarker, saveMarkerTemp, guardMarkerTemp, wal, shm] =
      await Promise.all([
        exists(paths.final),
        exists(paths.temp),
        exists(paths.backup),
        exists(paths.saveMarker),
        exists(paths.saveMarkerTemp),
        exists(paths.legacyGuardMarkerTemp),
        exists(paths.legacyWal),
        exists(paths.legacyShm),
      ]);
    const tempIsGuard = temp && (await exactPlainFile(paths.temp, LEGACY_GUARD_BYTES));
    const markerIsGuard =
      saveMarker && (await exactPlainFile(paths.saveMarker, LEGACY_GUARD_MARKER_BYTES));
    const stagedMarkerIsGuard =
      guardMarkerTemp &&
      (await exactPlainFile(paths.legacyGuardMarkerTemp, LEGACY_GUARD_MARKER_BYTES));
    const hasUnsafeExtra = final || backup || saveMarkerTemp || wal || shm;

    if (tempIsGuard && markerIsGuard && !guardMarkerTemp && !hasUnsafeExtra) return;

    const namespaceMissing =
      !final &&
      !temp &&
      !backup &&
      !saveMarker &&
      !saveMarkerTemp &&
      !guardMarkerTemp &&
      !wal &&
      !shm;
    const cleanGuardPublicationInterrupted =
      tempIsGuard && !saveMarker && !hasUnsafeExtra && (!guardMarkerTemp || stagedMarkerIsGuard);
    if (namespaceMissing || cleanGuardPublicationInterrupted) {
      await publishGuardIntoCleanNamespace(paths, onBoundary);
      return;
    }
  } catch {
    // Every malformed, non-plain, or unreadable legacy artifact is the same
    // stable fail-closed downgrade signal once server authority exists.
  }
  throw new Error("LEGACY_DOWNGRADE_ARTIFACTS_PRESENT");
}

async function validateExistingAuthority(
  paths: AuthorityPaths,
  marker: DesktopStorageAuthorityMarker,
  onBoundary: DesktopStorageAuthorityOptions["onBoundary"],
): Promise<DesktopStorageAuthorityResult> {
  if (!(await validSqliteCandidate(paths.serverDatabase))) {
    throw new Error("DESKTOP_STORAGE_DATABASE_MISSING");
  }
  if (marker.source !== "fresh") {
    const backupSha = await validSqliteCandidate(paths.cutoverBackup);
    if (!backupSha || backupSha !== marker.sourceSha256) {
      throw new Error("DESKTOP_STORAGE_BACKUP_INVALID");
    }
  }
  await validateOrRecreateExistingLegacyGuard(paths, onBoundary);
  return {
    status: "existing",
    databasePath: paths.serverDatabase,
    backupPath: marker.backup ? paths.cutoverBackup : null,
  };
}

async function readAuthorityMarkerFile(filePath: string): Promise<DesktopStorageAuthorityMarker> {
  try {
    return parseAuthorityMarker(
      await readBoundedJson(filePath, DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES),
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("DESKTOP_STORAGE_")) throw error;
    throw new Error("DESKTOP_STORAGE_AUTHORITY_INVALID");
  }
}

async function resumeInterruptedAuthorityPublication(
  paths: AuthorityPaths,
  marker: DesktopStorageAuthorityMarker,
  onBoundary: DesktopStorageAuthorityOptions["onBoundary"],
): Promise<DesktopStorageAuthorityResult> {
  const serverSha = await validSqliteCandidate(paths.serverDatabase);
  if (
    (marker.source === "fresh" && !(await isPristineEmptyDatabase(paths.serverDatabase))) ||
    (marker.source !== "fresh" && serverSha !== marker.sourceSha256)
  ) {
    throw new Error("DESKTOP_STORAGE_DATABASE_CONFLICT");
  }
  if (marker.source === "fresh") {
    if (await exists(paths.cutoverBackup)) throw new Error("DESKTOP_STORAGE_BACKUP_CONFLICT");
  } else if ((await validSqliteCandidate(paths.cutoverBackup)) !== marker.sourceSha256) {
    throw new Error("DESKTOP_STORAGE_BACKUP_CONFLICT");
  }

  const markerBytes = jsonBytes(marker);
  if (!(await exactPlainFile(paths.authorityMarkerTemp, markerBytes))) {
    throw new Error("DESKTOP_STORAGE_AUTHORITY_TRANSITION_INVALID");
  }
  await publishFirstCutoverLegacyGuard(paths, onBoundary);
  await publishImmutableFile(
    paths.authorityMarkerTemp,
    paths.authorityMarker,
    markerBytes,
    "DESKTOP_STORAGE_AUTHORITY_CONFLICT",
  );
  await onBoundary?.("authority-published");
  return {
    status: marker.source === "fresh" ? "fresh" : "migrated",
    databasePath: paths.serverDatabase,
    backupPath: marker.backup ? paths.cutoverBackup : null,
  };
}

export async function ensureDesktopStorageNamespace(
  legacyDirectory: string,
  serverDirectory: string,
): Promise<void> {
  const paths = authorityPaths({ legacyDirectory, serverDirectory, buildVersion: "0.0.0" });
  if (path.basename(paths.legacyDirectory) === "ASF Junban") {
    await ensurePrivateDirectory(path.dirname(paths.legacyDirectory));
  }
  await ensurePrivateDirectory(paths.legacyDirectory);
  await ensurePrivateDirectory(paths.serverDirectory);
}

/**
 * Recover the legacy sql.js whole-file namespace and commit one-way server
 * authority before better-sqlite3 opens the live database.
 */
export async function prepareDesktopStorageAuthority(
  options: DesktopStorageAuthorityOptions,
): Promise<DesktopStorageAuthorityResult> {
  if (!isBuildVersion(options.buildVersion)) throw new Error("Desktop build version is invalid");
  const paths = authorityPaths(options);
  await ensureDesktopStorageNamespace(paths.legacyDirectory, paths.serverDirectory);

  if (await exists(paths.authorityMarker)) {
    const marker = await readAuthorityMarkerFile(paths.authorityMarker);
    if (await exists(paths.authorityMarkerTemp)) {
      if (!(await exactPlainFile(paths.authorityMarkerTemp, jsonBytes(marker)))) {
        throw new Error("DESKTOP_STORAGE_AUTHORITY_TRANSITION_INVALID");
      }
      await removeIfPresent(paths.authorityMarkerTemp);
    }
    return validateExistingAuthority(paths, marker, options.onBoundary);
  }
  if (await exists(paths.authorityMarkerTemp)) {
    let marker: DesktopStorageAuthorityMarker;
    try {
      marker = await readAuthorityMarkerFile(paths.authorityMarkerTemp);
    } catch {
      throw new Error("DESKTOP_STORAGE_AUTHORITY_TRANSITION_INVALID");
    }
    return resumeInterruptedAuthorityPublication(paths, marker, options.onBoundary);
  }

  const candidate = await selectLegacyCandidate(paths);
  const resumeFreshPublication =
    !candidate &&
    (await exists(paths.serverDatabase)) &&
    (await isPristineEmptyDatabase(paths.serverDatabase));
  if (candidate) {
    await ensurePrivateDirectory(path.dirname(paths.cutoverBackupDirectory));
    await ensurePrivateDirectory(paths.cutoverBackupDirectory);
    await copyVerifiedDatabase(candidate.path, paths.cutoverBackupTemp, candidate.sha256);
    await options.onBoundary?.("backup-temp-synced");
    await publishVerifiedDatabase(
      paths.cutoverBackupTemp,
      paths.cutoverBackup,
      candidate.sha256,
      "DESKTOP_STORAGE_BACKUP_CONFLICT",
    );
    await options.onBoundary?.("backup-published");

    if (candidate.source !== "legacy-final" && (await exists(paths.final))) {
      if (await exists(paths.corrupt)) throw new Error("LEGACY_CORRUPT_QUARANTINE_OCCUPIED");
      await publishRename(paths.final, paths.corrupt);
    }

    await copyVerifiedDatabase(candidate.path, paths.serverTemp, candidate.sha256);
    await options.onBoundary?.("server-temp-synced");
    await publishVerifiedDatabase(
      paths.serverTemp,
      paths.serverDatabase,
      candidate.sha256,
      "DESKTOP_STORAGE_DATABASE_CONFLICT",
    );
    await options.onBoundary?.("server-database-published");
  } else if (resumeFreshPublication) {
    await options.onBoundary?.("server-database-published");
  } else if (await exists(paths.serverDatabase)) {
    throw new Error("DESKTOP_STORAGE_AUTHORITY_MISSING");
  } else {
    const pristineSha = await createPristineDatabase(paths.serverTemp);
    await options.onBoundary?.("server-temp-synced");
    await publishVerifiedDatabase(
      paths.serverTemp,
      paths.serverDatabase,
      pristineSha,
      "DESKTOP_STORAGE_DATABASE_CONFLICT",
    );
    await options.onBoundary?.("server-database-published");
  }

  const marker: DesktopStorageAuthorityMarker = {
    format: DESKTOP_STORAGE_AUTHORITY_FORMAT,
    version: DESKTOP_STORAGE_AUTHORITY_VERSION,
    protocol: DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
    createdByBuildVersion: options.buildVersion,
    source: candidate?.source ?? "fresh",
    sourceSha256: candidate?.sha256 ?? null,
    backup: candidate ? CUTOVER_BACKUP_FILE : null,
  };
  const markerBytes = jsonBytes(marker);
  await writeSynced(paths.authorityMarkerTemp, markerBytes);
  await syncDirectory(path.dirname(paths.authorityMarkerTemp));
  await options.onBoundary?.("authority-temp-synced");

  await publishFirstCutoverLegacyGuard(paths, options.onBoundary);
  await publishImmutableFile(
    paths.authorityMarkerTemp,
    paths.authorityMarker,
    markerBytes,
    "DESKTOP_STORAGE_AUTHORITY_CONFLICT",
  );
  await options.onBoundary?.("authority-published");
  return {
    status: candidate ? "migrated" : "fresh",
    databasePath: paths.serverDatabase,
    backupPath: candidate ? paths.cutoverBackup : null,
  };
}

export async function prepareDesktopStorageAuthorityFromEnvironment(
  source: NodeJS.ProcessEnv,
  buildVersion: string,
): Promise<DesktopStorageAuthorityResult | null> {
  const legacyDirectory = source[DESKTOP_SERVER_ENV.legacyDatabaseDirectory];
  const serverDirectory = source[DESKTOP_SERVER_ENV.serverDatabaseDirectory];
  if (legacyDirectory === undefined && serverDirectory === undefined) return null;
  if (!legacyDirectory || !serverDirectory)
    throw new Error("Desktop storage authority environment is incomplete");
  const expectedDatabase = path.join(path.resolve(serverDirectory), DATABASE_FILE);
  if (
    source.STORAGE_MODE !== "sqlite" ||
    !source.DB_PATH ||
    path.resolve(source.DB_PATH) !== expectedDatabase
  ) {
    throw new Error("Desktop storage authority database contract is invalid");
  }
  return prepareDesktopStorageAuthority({ legacyDirectory, serverDirectory, buildVersion });
}
