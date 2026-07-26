import Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { directoryFsyncSupported, fileFsyncOpenFlag } from "../utils/fsync-policy.js";
import {
  DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
  DESKTOP_STORAGE_AUTHORITY_FORMAT,
  DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES,
  DESKTOP_STORAGE_AUTHORITY_VERSION,
  DESKTOP_STORAGE_DATABASE_MAX_BYTES,
} from "./storage-authority.js";
import { DESKTOP_OWNER_LOCK_ENV } from "./owner-lock.js";
import { DESKTOP_SERVER_ENV } from "./protocol.js";

const RECOVERY_FORMAT = "junban-desktop-explicit-recovery" as const;
const RECOVERY_VERSION = 1 as const;
const RECOVERY_MARKER_FILE = "explicit-recovery.json";
const RECOVERY_MARKER_TEMP_FILE = `${RECOVERY_MARKER_FILE}.tmp`;
const RECOVERY_ARCHIVE_RELATIVE = path.join("backups", "desktop-authority-v1", "explicit-recovery");
const PRE_CUTOVER_BACKUP_RELATIVE = path.join(
  "backups",
  "desktop-authority-v1",
  "junban.db.pre-cutover.db",
);
const AUTHORITY_MARKER_RELATIVE = path.join("server", "storage-authority.json");
const DATABASE_STAGE_FILE = "junban.db.explicit-recovery.tmp";
const DATABASE_ROLLBACK_STAGE_FILE = "junban.db.explicit-recovery.rollback.tmp";
const RECOVERY_MARKER_MAX_BYTES = 16 * 1024;
const ARTIFACT_NAMES = ["junban.db", "junban.db-wal", "junban.db-shm"] as const;

type RecoveryArtifactName = (typeof ARTIFACT_NAMES)[number];

export type DesktopExplicitRecoveryBoundary =
  | "marker-published"
  | "archive-published"
  | "wal-removed"
  | "database-published"
  | "marker-cleared";

export interface DesktopExplicitRecoveryOptions {
  legacyDirectory: string;
  serverDirectory: string;
  buildVersion: string;
  onBoundary?: (boundary: DesktopExplicitRecoveryBoundary) => void | Promise<void>;
  shouldAbort?: () => boolean;
}

interface RecoveryArtifact {
  name: RecoveryArtifactName;
  present: boolean;
  size: number | null;
  sha256: string | null;
}

interface RecoveryMarker {
  format: typeof RECOVERY_FORMAT;
  version: typeof RECOVERY_VERSION;
  protocol: typeof DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION;
  createdByBuildVersion: string;
  backupSha256: string;
  archiveId: string;
  artifacts: RecoveryArtifact[];
}

interface RecoveryPaths {
  legacyDirectory: string;
  serverDirectory: string;
  backup: string;
  authorityMarker: string;
  marker: string;
  markerTemp: string;
  archiveRoot: string;
  databaseStage: string;
  databaseRollbackStage: string;
}

export type DesktopExplicitRecoveryResult = "completed" | "rolled-back";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function boundedAbsoluteDirectory(value: string, label: string): string {
  if (
    !value ||
    Buffer.byteLength(value, "utf8") > 4_096 ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  ) {
    throw new Error(`DESKTOP_RECOVERY_${label}_INVALID`);
  }
  return path.resolve(value);
}

export function desktopExplicitRecoveryOptionsFromEnvironment(
  source: NodeJS.ProcessEnv,
  buildVersion: string,
  shouldAbort?: () => boolean,
): DesktopExplicitRecoveryOptions {
  const legacyDirectory = source[DESKTOP_SERVER_ENV.legacyDatabaseDirectory];
  const serverDirectory = source[DESKTOP_SERVER_ENV.serverDatabaseDirectory];
  if (!legacyDirectory || !serverDirectory) {
    throw new Error("DESKTOP_RECOVERY_PATH_INVALID");
  }
  const resolvedServer = path.resolve(serverDirectory);
  if (
    source.STORAGE_MODE !== "sqlite" ||
    !source.DB_PATH ||
    path.resolve(source.DB_PATH) !== path.join(resolvedServer, "junban.db") ||
    !source[DESKTOP_OWNER_LOCK_ENV] ||
    path.resolve(source[DESKTOP_OWNER_LOCK_ENV]) !== path.join(resolvedServer, "owner.lock")
  ) {
    throw new Error("DESKTOP_RECOVERY_PATH_INVALID");
  }
  return { legacyDirectory, serverDirectory, buildVersion, shouldAbort };
}

function recoveryPaths(options: DesktopExplicitRecoveryOptions): RecoveryPaths {
  const legacyDirectory = boundedAbsoluteDirectory(options.legacyDirectory, "LEGACY_PATH");
  const serverDirectory = boundedAbsoluteDirectory(options.serverDirectory, "SERVER_PATH");
  if (
    serverDirectory !== path.join(legacyDirectory, "server") ||
    path.basename(legacyDirectory) !== "ASF Junban"
  ) {
    throw new Error("DESKTOP_RECOVERY_PATH_INVALID");
  }
  return {
    legacyDirectory,
    serverDirectory,
    backup: path.join(legacyDirectory, PRE_CUTOVER_BACKUP_RELATIVE),
    authorityMarker: path.join(legacyDirectory, AUTHORITY_MARKER_RELATIVE),
    marker: path.join(serverDirectory, RECOVERY_MARKER_FILE),
    markerTemp: path.join(serverDirectory, RECOVERY_MARKER_TEMP_FILE),
    archiveRoot: path.join(legacyDirectory, RECOVERY_ARCHIVE_RELATIVE),
    databaseStage: path.join(serverDirectory, DATABASE_STAGE_FILE),
    databaseRollbackStage: path.join(serverDirectory, DATABASE_ROLLBACK_STAGE_FILE),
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

async function assertPlainDirectory(directory: string): Promise<void> {
  let details;
  try {
    details = await lstat(directory);
  } catch {
    throw new Error("DESKTOP_RECOVERY_PATH_INVALID");
  }
  if (!details.isDirectory() || details.isSymbolicLink()) {
    throw new Error("DESKTOP_RECOVERY_PATH_INVALID");
  }
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  const parent = path.dirname(directory);
  const existed = await exists(directory);
  await mkdir(directory, { recursive: false, mode: 0o700 }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  await assertPlainDirectory(directory);
  if (process.platform !== "win32") await chmod(directory, 0o700);
  await syncDirectory(directory);
  if (!existed) await syncDirectory(parent);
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

async function syncFile(filePath: string): Promise<void> {
  const handle = await open(filePath, fileFsyncOpenFlag());
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readBoundedPlainFile(filePath: string, maximumBytes: number): Promise<Buffer> {
  const details = await lstat(filePath);
  if (details.isSymbolicLink() || !details.isFile() || details.size > maximumBytes) {
    throw new Error("DESKTOP_RECOVERY_ARTIFACT_INVALID");
  }
  return readFile(filePath);
}

/** Remove only a bounded plain temporary after its authoritative source is verified. */
async function discardRecognizedTemporary(
  filePath: string,
  maximumBytes: number,
  errorCode: string,
): Promise<boolean> {
  let details;
  try {
    details = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(errorCode);
  }
  if (details.isSymbolicLink() || !details.isFile() || details.size > maximumBytes) {
    throw new Error(errorCode);
  }
  await rm(filePath);
  await syncDirectory(path.dirname(filePath));
  return true;
}

async function sha256File(filePath: string, expectedSize?: number): Promise<string> {
  const details = await stat(filePath);
  if (
    !details.isFile() ||
    details.size > DESKTOP_STORAGE_DATABASE_MAX_BYTES ||
    (expectedSize !== undefined && details.size !== expectedSize)
  ) {
    throw new Error("DESKTOP_RECOVERY_ARTIFACT_INVALID");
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
    if (position !== details.size) throw new Error("DESKTOP_RECOVERY_ARTIFACT_CHANGED");
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function exactPlainArtifact(
  filePath: string,
  expected: Pick<RecoveryArtifact, "size" | "sha256">,
): Promise<boolean> {
  if (expected.size === null || expected.sha256 === null) return false;
  try {
    const details = await lstat(filePath);
    return (
      details.isFile() &&
      !details.isSymbolicLink() &&
      details.size === expected.size &&
      (await sha256File(filePath, expected.size)) === expected.sha256
    );
  } catch {
    return false;
  }
}

async function validSqliteSha256(filePath: string): Promise<string | null> {
  try {
    const details = await lstat(filePath);
    if (
      details.isSymbolicLink() ||
      !details.isFile() ||
      details.size > DESKTOP_STORAGE_DATABASE_MAX_BYTES
    ) {
      return null;
    }
    const sha256 = await sha256File(filePath, details.size);
    const database = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
      if (database.pragma("quick_check", { simple: true }) !== "ok") return null;
    } finally {
      database.close();
    }
    return sha256;
  } catch {
    return null;
  }
}

async function inspectCurrentArtifacts(paths: RecoveryPaths): Promise<RecoveryArtifact[]> {
  const artifacts: RecoveryArtifact[] = [];
  for (const name of ARTIFACT_NAMES) {
    const filePath = path.join(paths.serverDirectory, name);
    try {
      const details = await lstat(filePath);
      if (
        details.isSymbolicLink() ||
        !details.isFile() ||
        details.size > DESKTOP_STORAGE_DATABASE_MAX_BYTES
      ) {
        throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_INVALID");
      }
      artifacts.push({
        name,
        present: true,
        size: details.size,
        sha256: await sha256File(filePath, details.size),
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        artifacts.push({ name, present: false, size: null, sha256: null });
        continue;
      }
      if (
        error instanceof Error &&
        ["DESKTOP_RECOVERY_CURRENT_DATABASE_INVALID", "DESKTOP_RECOVERY_ARTIFACT_INVALID"].includes(
          error.message,
        )
      ) {
        throw error;
      }
      throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_INVALID");
    }
  }
  return artifacts;
}

async function authorizedBackupSha256(paths: RecoveryPaths): Promise<string> {
  let authority: unknown;
  try {
    authority = JSON.parse(
      (
        await readBoundedPlainFile(
          paths.authorityMarker,
          DESKTOP_STORAGE_AUTHORITY_MAX_MARKER_BYTES,
        )
      ).toString("utf8"),
    ) as unknown;
  } catch {
    throw new Error("DESKTOP_RECOVERY_AUTHORITY_INVALID");
  }
  if (
    !isRecord(authority) ||
    !exactKeys(authority, [
      "format",
      "version",
      "protocol",
      "createdByBuildVersion",
      "source",
      "sourceSha256",
      "backup",
    ]) ||
    authority.format !== DESKTOP_STORAGE_AUTHORITY_FORMAT ||
    authority.version !== DESKTOP_STORAGE_AUTHORITY_VERSION ||
    authority.protocol !== DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION ||
    !isBuildVersion(authority.createdByBuildVersion) ||
    !["legacy-final", "legacy-temp", "legacy-backup"].includes(String(authority.source)) ||
    !isSha256(authority.sourceSha256) ||
    authority.backup !== "junban.db.pre-cutover.db"
  ) {
    throw new Error("DESKTOP_RECOVERY_AUTHORITY_INVALID");
  }
  const backupSha256 = await validSqliteSha256(paths.backup);
  if (backupSha256 !== authority.sourceSha256) {
    throw new Error("DESKTOP_RECOVERY_BACKUP_INVALID");
  }
  return backupSha256;
}

function parseRecoveryArtifact(
  value: unknown,
  expectedName: RecoveryArtifactName,
): RecoveryArtifact {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["name", "present", "size", "sha256"]) ||
    value.name !== expectedName ||
    typeof value.present !== "boolean"
  ) {
    throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
  }
  if (value.present) {
    if (
      !Number.isSafeInteger(value.size) ||
      Number(value.size) < 0 ||
      Number(value.size) > DESKTOP_STORAGE_DATABASE_MAX_BYTES ||
      !isSha256(value.sha256)
    ) {
      throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
    }
  } else if (value.size !== null || value.sha256 !== null) {
    throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
  }
  return value as unknown as RecoveryArtifact;
}

function parseRecoveryMarker(value: unknown): RecoveryMarker {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "format",
      "version",
      "protocol",
      "createdByBuildVersion",
      "backupSha256",
      "archiveId",
      "artifacts",
    ]) ||
    value.format !== RECOVERY_FORMAT ||
    value.version !== RECOVERY_VERSION ||
    value.protocol !== DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION ||
    !isBuildVersion(value.createdByBuildVersion) ||
    !isSha256(value.backupSha256) ||
    typeof value.archiveId !== "string" ||
    !/^recovery-[0-9]{1,20}-[a-f0-9]{32}$/.test(value.archiveId) ||
    !Array.isArray(value.artifacts) ||
    value.artifacts.length !== ARTIFACT_NAMES.length
  ) {
    throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
  }
  const artifacts = value.artifacts as unknown[];
  return {
    format: RECOVERY_FORMAT,
    version: RECOVERY_VERSION,
    protocol: DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
    createdByBuildVersion: value.createdByBuildVersion,
    backupSha256: value.backupSha256,
    archiveId: value.archiveId,
    artifacts: ARTIFACT_NAMES.map((name, index) => parseRecoveryArtifact(artifacts[index], name)),
  };
}

function markerBytes(marker: RecoveryMarker): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(marker)}\n`);
  if (bytes.byteLength > RECOVERY_MARKER_MAX_BYTES) {
    throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
  }
  return bytes;
}

async function readRecoveryMarker(filePath: string): Promise<RecoveryMarker> {
  try {
    return parseRecoveryMarker(
      JSON.parse(
        (await readBoundedPlainFile(filePath, RECOVERY_MARKER_MAX_BYTES)).toString("utf8"),
      ) as unknown,
    );
  } catch (error) {
    if (error instanceof Error && error.message === "DESKTOP_RECOVERY_TRANSITION_INVALID") {
      throw error;
    }
    throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
  }
}

async function publishRecoveryMarker(paths: RecoveryPaths, marker: RecoveryMarker): Promise<void> {
  const bytes = markerBytes(marker);
  await writeFile(paths.markerTemp, bytes, { flag: "wx", mode: 0o600 });
  await syncFile(paths.markerTemp);
  await rename(paths.markerTemp, paths.marker);
  await syncDirectory(paths.serverDirectory);
}

async function pendingRecoveryMarker(paths: RecoveryPaths): Promise<RecoveryMarker | null> {
  const [hasMarker, hasTemporary] = await Promise.all([
    exists(paths.marker),
    exists(paths.markerTemp),
  ]);
  if (!hasMarker && !hasTemporary) return null;

  if (hasMarker) {
    const marker = await readRecoveryMarker(paths.marker);
    if (hasTemporary) {
      const temporary = await readBoundedPlainFile(paths.markerTemp, RECOVERY_MARKER_MAX_BYTES);
      if (!temporary.equals(markerBytes(marker))) {
        throw new Error("DESKTOP_RECOVERY_TRANSITION_INVALID");
      }
      await rm(paths.markerTemp);
      await syncDirectory(paths.serverDirectory);
    }
    return marker;
  }

  try {
    const marker = await readRecoveryMarker(paths.markerTemp);
    await rename(paths.markerTemp, paths.marker);
    await syncDirectory(paths.serverDirectory);
    return marker;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "DESKTOP_RECOVERY_TRANSITION_INVALID") {
      throw error;
    }
    // No final marker means no destructive boundary could have started. A
    // bounded plain incomplete publication is therefore stale and disposable.
    await discardRecognizedTemporary(
      paths.markerTemp,
      RECOVERY_MARKER_MAX_BYTES,
      "DESKTOP_RECOVERY_TRANSITION_INVALID",
    );
    return null;
  }
}

function abortIfRequested(options: DesktopExplicitRecoveryOptions): void {
  if (options.shouldAbort?.()) throw new Error("DESKTOP_RECOVERY_PARENT_EXITED");
}

async function ensureArchive(
  paths: RecoveryPaths,
  marker: RecoveryMarker,
  options: DesktopExplicitRecoveryOptions,
): Promise<string> {
  abortIfRequested(options);
  const authorityBackupDirectory = path.dirname(paths.archiveRoot);
  await assertPlainDirectory(paths.legacyDirectory);
  await assertPlainDirectory(path.join(paths.legacyDirectory, "backups"));
  await assertPlainDirectory(authorityBackupDirectory);
  if (!(await exists(paths.archiveRoot))) await ensurePrivateDirectory(paths.archiveRoot);
  else await assertPlainDirectory(paths.archiveRoot);

  const archive = path.join(paths.archiveRoot, marker.archiveId);
  if (!(await exists(archive))) await ensurePrivateDirectory(archive);
  else await assertPlainDirectory(archive);

  const allowedEntries = new Set(
    marker.artifacts.flatMap((artifact) => [artifact.name, `${artifact.name}.tmp`]),
  );
  const archiveDirectory = await opendir(archive);
  let entryCount = 0;
  for await (const entry of archiveDirectory) {
    entryCount += 1;
    if (entryCount > allowedEntries.size || !allowedEntries.has(entry.name)) {
      throw new Error("DESKTOP_RECOVERY_ARCHIVE_INVALID");
    }
  }

  for (const artifact of marker.artifacts) {
    abortIfRequested(options);
    const source = path.join(paths.serverDirectory, artifact.name);
    const destination = path.join(archive, artifact.name);
    const temporary = `${destination}.tmp`;
    if (!artifact.present) {
      if ((await exists(destination)) || (await exists(temporary))) {
        throw new Error("DESKTOP_RECOVERY_ARCHIVE_INVALID");
      }
      continue;
    }
    if (await exactPlainArtifact(destination, artifact)) {
      if (await exists(temporary)) {
        // A verified final archive artifact is a complete authoritative copy;
        // any bounded plain copy temporary is stale after an interrupted sync.
        await discardRecognizedTemporary(
          temporary,
          DESKTOP_STORAGE_DATABASE_MAX_BYTES,
          "DESKTOP_RECOVERY_ARCHIVE_INVALID",
        );
      }
      continue;
    }
    if (await exists(destination)) throw new Error("DESKTOP_RECOVERY_ARCHIVE_INVALID");
    if ((await exists(temporary)) && !(await exactPlainArtifact(temporary, artifact))) {
      // The live generation remains authoritative until archive publication.
      // Do not discard a partial copy unless that exact source still verifies.
      if (!(await exactPlainArtifact(source, artifact))) {
        throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_CHANGED");
      }
      await discardRecognizedTemporary(
        temporary,
        DESKTOP_STORAGE_DATABASE_MAX_BYTES,
        "DESKTOP_RECOVERY_ARCHIVE_INVALID",
      );
    }
    if (!(await exists(temporary))) {
      if (!(await exactPlainArtifact(source, artifact))) {
        throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_CHANGED");
      }
      await copyFile(source, temporary);
      if (process.platform !== "win32") await chmod(temporary, 0o600);
      await syncFile(temporary);
      if (!(await exactPlainArtifact(temporary, artifact))) {
        throw new Error("DESKTOP_RECOVERY_ARCHIVE_INVALID");
      }
    }
    await rename(temporary, destination);
    await syncDirectory(archive);
  }
  await syncDirectory(archive);
  await syncDirectory(paths.archiveRoot);
  await options.onBoundary?.("archive-published");
  return archive;
}

async function removeWalSidecars(
  paths: RecoveryPaths,
  marker: RecoveryMarker,
  options: DesktopExplicitRecoveryOptions,
): Promise<void> {
  abortIfRequested(options);
  for (const name of ["junban.db-wal", "junban.db-shm"] as const) {
    const artifact = marker.artifacts.find((entry) => entry.name === name)!;
    const filePath = path.join(paths.serverDirectory, name);
    if (await exists(filePath)) {
      if (!artifact.present || !(await exactPlainArtifact(filePath, artifact))) {
        throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_CHANGED");
      }
      await rm(filePath);
    }
  }
  await syncDirectory(paths.serverDirectory);
  await options.onBoundary?.("wal-removed");
}

async function stageBackup(paths: RecoveryPaths, marker: RecoveryMarker): Promise<void> {
  if ((await validSqliteSha256(paths.backup)) !== marker.backupSha256) {
    throw new Error("DESKTOP_RECOVERY_BACKUP_INVALID");
  }
  if (await exists(paths.databaseStage)) {
    if ((await validSqliteSha256(paths.databaseStage)) === marker.backupSha256) return;
    await discardRecognizedTemporary(
      paths.databaseStage,
      DESKTOP_STORAGE_DATABASE_MAX_BYTES,
      "DESKTOP_RECOVERY_STAGE_INVALID",
    );
  }
  await copyFile(paths.backup, paths.databaseStage);
  if (process.platform !== "win32") await chmod(paths.databaseStage, 0o600);
  await syncFile(paths.databaseStage);
  if ((await validSqliteSha256(paths.databaseStage)) !== marker.backupSha256) {
    throw new Error("DESKTOP_RECOVERY_STAGE_INVALID");
  }
}

async function publishBackup(
  paths: RecoveryPaths,
  marker: RecoveryMarker,
  options: DesktopExplicitRecoveryOptions,
): Promise<void> {
  abortIfRequested(options);
  await stageBackup(paths, marker);
  const destination = path.join(paths.serverDirectory, "junban.db");
  if ((await validSqliteSha256(destination)) === marker.backupSha256) {
    await discardRecognizedTemporary(
      paths.databaseStage,
      DESKTOP_STORAGE_DATABASE_MAX_BYTES,
      "DESKTOP_RECOVERY_STAGE_INVALID",
    );
    await syncDirectory(paths.serverDirectory);
    await options.onBoundary?.("database-published");
    return;
  }

  const current = marker.artifacts[0];
  if (
    (current.present && !(await exactPlainArtifact(destination, current))) ||
    (!current.present && (await exists(destination)))
  ) {
    throw new Error("DESKTOP_RECOVERY_CURRENT_DATABASE_CHANGED");
  }
  try {
    await rename(paths.databaseStage, destination);
  } catch (error) {
    if ((await validSqliteSha256(destination)) !== marker.backupSha256) throw error;
    await discardRecognizedTemporary(
      paths.databaseStage,
      DESKTOP_STORAGE_DATABASE_MAX_BYTES,
      "DESKTOP_RECOVERY_STAGE_INVALID",
    );
  }
  await syncFile(destination);
  await syncDirectory(paths.serverDirectory);
  await options.onBoundary?.("database-published");
}

async function restoreArchivedGeneration(
  paths: RecoveryPaths,
  marker: RecoveryMarker,
  archive: string,
  options: DesktopExplicitRecoveryOptions,
): Promise<void> {
  abortIfRequested(options);
  for (const artifact of marker.artifacts) {
    const destination = path.join(paths.serverDirectory, artifact.name);
    if (!artifact.present) {
      if (!(await exists(destination))) continue;
      if (
        artifact.name === "junban.db" &&
        (await validSqliteSha256(destination)) === marker.backupSha256
      ) {
        await rm(destination);
        continue;
      }
      throw new Error("DESKTOP_RECOVERY_ROLLBACK_CONFLICT");
    }
    if (await exactPlainArtifact(destination, artifact)) continue;
    const source = path.join(archive, artifact.name);
    if (!(await exactPlainArtifact(source, artifact))) {
      throw new Error("DESKTOP_RECOVERY_ARCHIVE_INVALID");
    }
    const temporary =
      artifact.name === "junban.db"
        ? paths.databaseRollbackStage
        : path.join(paths.serverDirectory, `${artifact.name}.explicit-recovery.rollback.tmp`);
    if ((await exists(temporary)) && !(await exactPlainArtifact(temporary, artifact))) {
      // The archive was verified immediately above and is the only rollback
      // source, so a bounded partial stage can be safely recreated from it.
      await discardRecognizedTemporary(
        temporary,
        DESKTOP_STORAGE_DATABASE_MAX_BYTES,
        "DESKTOP_RECOVERY_ROLLBACK_CONFLICT",
      );
    }
    if (!(await exists(temporary))) {
      await copyFile(source, temporary);
      if (process.platform !== "win32") await chmod(temporary, 0o600);
      await syncFile(temporary);
      if (!(await exactPlainArtifact(temporary, artifact))) {
        throw new Error("DESKTOP_RECOVERY_ROLLBACK_CONFLICT");
      }
    }
    await rename(temporary, destination);
    await syncFile(destination);
    await syncDirectory(paths.serverDirectory);
  }
  await syncDirectory(paths.serverDirectory);
}

async function clearRecoveryMarker(
  paths: RecoveryPaths,
  options: DesktopExplicitRecoveryOptions,
): Promise<void> {
  abortIfRequested(options);
  await rm(paths.marker);
  await syncDirectory(paths.serverDirectory);
  await options.onBoundary?.("marker-cleared");
}

async function completePendingRecovery(
  paths: RecoveryPaths,
  marker: RecoveryMarker,
  options: DesktopExplicitRecoveryOptions,
): Promise<DesktopExplicitRecoveryResult> {
  const archive = await ensureArchive(paths, marker, options);
  if ((await validSqliteSha256(paths.backup)) === marker.backupSha256) {
    await removeWalSidecars(paths, marker, options);
    await publishBackup(paths, marker, options);
    await clearRecoveryMarker(paths, options);
    return "completed";
  }

  await restoreArchivedGeneration(paths, marker, archive, options);
  await clearRecoveryMarker(paths, options);
  return "rolled-back";
}

/** Resolve a prior explicit-recovery transition while the shared owner guard is held. */
export async function resolvePendingDesktopExplicitRecovery(
  options: DesktopExplicitRecoveryOptions,
): Promise<DesktopExplicitRecoveryResult | null> {
  if (!isBuildVersion(options.buildVersion)) throw new Error("DESKTOP_RECOVERY_BUILD_INVALID");
  const paths = recoveryPaths(options);
  await assertPlainDirectory(paths.legacyDirectory);
  await assertPlainDirectory(paths.serverDirectory);
  const marker = await pendingRecoveryMarker(paths);
  if (!marker) return null;
  return completePendingRecovery(paths, marker, options);
}

/**
 * Archive the exact live generation and publish the authority-bound pre-cutover
 * image. The caller must hold the desktop owner guard for the whole operation.
 */
export async function restoreDesktopPreCutoverBackup(
  options: DesktopExplicitRecoveryOptions,
): Promise<DesktopExplicitRecoveryResult> {
  if (!isBuildVersion(options.buildVersion)) throw new Error("DESKTOP_RECOVERY_BUILD_INVALID");
  const paths = recoveryPaths(options);
  await assertPlainDirectory(paths.legacyDirectory);
  await assertPlainDirectory(paths.serverDirectory);

  const pending = await pendingRecoveryMarker(paths);
  if (pending) return completePendingRecovery(paths, pending, options);

  abortIfRequested(options);
  const backupSha256 = await authorizedBackupSha256(paths);
  const artifacts = await inspectCurrentArtifacts(paths);
  const marker: RecoveryMarker = {
    format: RECOVERY_FORMAT,
    version: RECOVERY_VERSION,
    protocol: DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
    createdByBuildVersion: options.buildVersion,
    backupSha256,
    archiveId: `recovery-${Date.now()}-${randomBytes(16).toString("hex")}`,
    artifacts,
  };
  await publishRecoveryMarker(paths, marker);
  await options.onBoundary?.("marker-published");
  return completePendingRecovery(paths, marker, options);
}
