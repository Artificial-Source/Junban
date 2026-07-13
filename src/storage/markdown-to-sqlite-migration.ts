import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate as applyMigrations } from "drizzle-orm/better-sqlite3/migrator";
import { sql } from "drizzle-orm";
import * as schema from "../db/schema.js";
import {
  PRIVATE_FILE_MODE,
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  preparePrivateSqlitePathSync,
  repairPrivateFileSync,
} from "../utils/private-fs.js";
import { MarkdownBackend, type MarkdownBackendOptions } from "./markdown-backend.js";
import { canonicalizeMarkdownVaultPath } from "./markdown/vault-path.js";
import {
  assertMigrationIntegrity,
  migrationChecksum,
  migrationInventory,
  pluginIdFromPermissionSettingKey,
  pluginPermissionSettingKey,
  prepareMigrationSnapshot,
  type MigrationInventory,
  type StorageMigrationSnapshot,
} from "./migration-snapshot.js";

const MIGRATION_MARKER_FORMAT = "junban-markdown-sqlite-migration-v1";
const TEMP_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const NO_FOLLOW = process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../db/migrations",
);

export const MARKDOWN_TO_SQLITE_NON_RECORD_OMISSIONS = [
  "Unrecognized vault content (attachments, .git data, and other user files) is not an IStorage record and remains only in the read-only source vault.",
  "Markdown transaction/recovery journals, filenames, directory layout, and filesystem metadata are backend implementation state, not domain records, and are not embedded in SQLite.",
  "A chat YAML document with zero messages has no representable row because both backends derive sessions from messages and SQLite has no standalone chat-session table.",
] as const;

export type MarkdownMigrationPhase =
  | "source-read"
  | "destination-created"
  | "copied"
  | "destination-verified"
  | "source-reverified"
  | "published";

export interface MarkdownToSqliteMigrationOptions {
  source: string;
  destination: string;
  dryRun?: boolean;
  /** Internal deterministic characterization hook; production callers omit it. */
  sourceBackendOptions?: Pick<
    MarkdownBackendOptions,
    "caseInsensitivePaths" | "recognizedFileCeilingForTests"
  >;
  /** Internal failure/crash injection hook used by focused migration tests. */
  onPhase?: (phase: MarkdownMigrationPhase) => void;
}

export interface MarkdownToSqliteMigrationReport {
  status: "dry-run" | "migrated";
  dryRun: boolean;
  source: {
    path: string;
    recognizedFiles: number;
    recognizedTaskFiles: number;
    overMarkdownCeiling: boolean;
    inventory: MigrationInventory;
    checksum: string;
    recognizedContentChecksum: string;
  };
  destination: {
    path: string;
    inventory: MigrationInventory;
    checksum: string;
    published: boolean;
    uncapped: true;
  };
  validation: {
    sourceStable: boolean;
    inventoryMatch: boolean;
    checksumMatch: boolean;
    sqliteIntegrity: "ok" | "planned";
    foreignKeyViolations: number;
  };
  synthesized: {
    chatMessageIds: number;
    pluginPermissionTimestamps: number;
  };
  intentionallyNotMigrated: readonly string[];
  emptyChatSessionsNotRepresentable: number;
}

type MigrationMarker = {
  format: typeof MIGRATION_MARKER_FORMAT;
  destination: string;
  temporaryDatabase: string;
};

type NativeDatabase = InstanceType<typeof Database>;
type MigrationDatabase = BetterSQLite3Database<typeof schema>;

function lstatIfPresent(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function isPathContained(
  rootPath: string,
  candidatePath: string,
  pathApi: path.PlatformPath = path,
  caseInsensitive = false,
): boolean {
  const normalize = (value: string): string => {
    const normalized = pathApi.resolve(value);
    return caseInsensitive ? normalized.normalize("NFC").toLowerCase() : normalized;
  };
  const root = normalize(rootPath);
  const candidate = normalize(candidatePath);
  const relative = pathApi.relative(root, candidate);
  return (
    relative === "" ||
    (!pathApi.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${pathApi.sep}`))
  );
}

function assertDestinationAbsent(destination: string): void {
  const occupied = [destination, `${destination}-wal`, `${destination}-shm`].filter((candidate) =>
    lstatIfPresent(candidate),
  );
  if (occupied.length > 0) {
    throw new Error(
      `Refusing Markdown migration because destination SQLite data already exists: ${occupied.join(", ")}`,
    );
  }
}

function syncDirectoryBestEffort(directoryPath: string): boolean {
  if (process.platform === "win32") return false;
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      directoryPath,
      fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0),
    );
    fs.fsyncSync(descriptor);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (["EINVAL", "ENOTSUP", "ENOSYS", "EBADF"].includes(code ?? "")) return false;
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function migrationTempPrefix(destination: string): string {
  return `.${path.basename(destination)}.junban-migrate-`;
}

function markerPathForTemporaryDatabase(temporaryDatabase: string): string {
  return `${temporaryDatabase}.marker.json`;
}

function safeRemoveRegularFile(targetPath: string): boolean {
  const stats = lstatIfPresent(targetPath);
  if (!stats) return true;
  if (stats.isSymbolicLink() || !stats.isFile()) return false;
  if (
    process.platform !== "win32" &&
    typeof process.geteuid === "function" &&
    stats.uid !== process.geteuid()
  ) {
    return false;
  }
  fs.unlinkSync(targetPath);
  return true;
}

function readMigrationMarker(markerPath: string): MigrationMarker | undefined {
  const stats = lstatIfPresent(markerPath);
  if (!stats || stats.isSymbolicLink() || !stats.isFile()) return undefined;
  if (
    process.platform !== "win32" &&
    typeof process.geteuid === "function" &&
    stats.uid !== process.geteuid()
  ) {
    return undefined;
  }
  try {
    const value = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Partial<MigrationMarker>;
    if (
      value.format !== MIGRATION_MARKER_FORMAT ||
      typeof value.destination !== "string" ||
      typeof value.temporaryDatabase !== "string"
    ) {
      return undefined;
    }
    return value as MigrationMarker;
  } catch {
    return undefined;
  }
}

/** Remove only authenticated sibling artifacts left by an interrupted prior invocation. */
export function cleanupInterruptedMarkdownMigration(destinationPath: string): number {
  const destination = path.resolve(destinationPath);
  const directory = path.dirname(destination);
  if (!lstatIfPresent(directory)?.isDirectory()) return 0;
  const prefix = migrationTempPrefix(destination);
  let cleaned = 0;

  for (const entry of fs.readdirSync(directory)) {
    if (!entry.startsWith(prefix) || !entry.endsWith(".tmp.marker.json")) continue;
    const token = entry.slice(prefix.length, -".tmp.marker.json".length);
    if (!TEMP_TOKEN_PATTERN.test(token)) continue;
    const markerPath = path.join(directory, entry);
    const temporaryDatabase = markerPath.slice(0, -".marker.json".length);
    const marker = readMigrationMarker(markerPath);
    if (
      !marker ||
      path.resolve(marker.destination) !== destination ||
      path.resolve(marker.temporaryDatabase) !== temporaryDatabase
    ) {
      continue;
    }

    const dataRemoved = [
      `${temporaryDatabase}-wal`,
      `${temporaryDatabase}-shm`,
      `${temporaryDatabase}-journal`,
      temporaryDatabase,
    ].every((candidate) => safeRemoveRegularFile(candidate));
    if (dataRemoved && safeRemoveRegularFile(markerPath)) cleaned += 1;
  }
  if (cleaned > 0) syncDirectoryBestEffort(directory);
  return cleaned;
}

function createMigrationTemporaryDatabase(destination: string): {
  temporaryDatabase: string;
  markerPath: string;
} {
  const directory = path.dirname(destination);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = randomBytes(32).toString("hex");
    const temporaryDatabase = path.join(
      directory,
      `${migrationTempPrefix(destination)}${token}.tmp`,
    );
    const markerPath = markerPathForTemporaryDatabase(temporaryDatabase);
    let markerDescriptor: number | undefined;
    let databaseDescriptor: number | undefined;
    let markerCreated = false;
    let databaseCreated = false;
    try {
      markerDescriptor = fs.openSync(
        markerPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
        PRIVATE_FILE_MODE,
      );
      markerCreated = true;
      const marker: MigrationMarker = {
        format: MIGRATION_MARKER_FORMAT,
        destination,
        temporaryDatabase,
      };
      fs.writeFileSync(markerDescriptor, `${JSON.stringify(marker)}\n`, "utf8");
      fs.fsyncSync(markerDescriptor);
      fs.closeSync(markerDescriptor);
      markerDescriptor = undefined;
      // Make cleanup authority durable before any database inode can appear.
      syncDirectoryBestEffort(directory);

      // Reserve the database itself exclusively. SQLite may open this inode,
      // but migration never adopts or truncates a pre-existing random sibling.
      databaseDescriptor = fs.openSync(
        temporaryDatabase,
        fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
        PRIVATE_FILE_MODE,
      );
      databaseCreated = true;
      fs.fsyncSync(databaseDescriptor);
      fs.closeSync(databaseDescriptor);
      databaseDescriptor = undefined;
      syncDirectoryBestEffort(directory);
      return { temporaryDatabase, markerPath };
    } catch (error) {
      if (markerDescriptor !== undefined) fs.closeSync(markerDescriptor);
      if (databaseDescriptor !== undefined) fs.closeSync(databaseDescriptor);
      if (databaseCreated) safeRemoveRegularFile(temporaryDatabase);
      if (markerCreated) safeRemoveRegularFile(markerPath);
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error(`Could not allocate a private migration temporary file beside ${destination}`);
}

function cleanupCurrentMigrationArtifacts(temporaryDatabase: string, markerPath: string): void {
  let dataRemoved = true;
  for (const candidate of [
    `${temporaryDatabase}-wal`,
    `${temporaryDatabase}-shm`,
    `${temporaryDatabase}-journal`,
    temporaryDatabase,
  ]) {
    try {
      dataRemoved = safeRemoveRegularFile(candidate) && dataRemoved;
    } catch {
      dataRemoved = false;
      // Retain the authenticated marker so the next invocation can retry cleanup.
    }
  }
  if (dataRemoved) {
    try {
      safeRemoveRegularFile(markerPath);
    } catch {
      // A marker without data is harmless and can be removed on the next run.
    }
  }
  try {
    syncDirectoryBestEffort(path.dirname(temporaryDatabase));
  } catch {
    // Cleanup durability cannot invalidate an already-published database.
  }
}

function insertRows<T>(rows: readonly T[], insert: (row: T) => void): void {
  for (const row of rows) insert(row);
}

function copySnapshotTransactionally(
  db: MigrationDatabase,
  snapshot: StorageMigrationSnapshot,
  permissionTimestamp: string,
): void {
  assertMigrationIntegrity(snapshot);
  db.transaction((tx) => {
    tx.run(sql`PRAGMA defer_foreign_keys = ON`);
    insertRows(snapshot.projects, (row) => void tx.insert(schema.projects).values(row).run());
    insertRows(snapshot.tags, (row) => void tx.insert(schema.tags).values(row).run());
    insertRows(snapshot.sections, (row) => void tx.insert(schema.sections).values(row).run());
    insertRows(snapshot.tasks, (row) => void tx.insert(schema.tasks).values(row).run());
    insertRows(snapshot.taskTags, (row) => void tx.insert(schema.taskTags).values(row).run());
    insertRows(
      snapshot.pluginSettings,
      (row) => void tx.insert(schema.pluginSettings).values(row).run(),
    );
    insertRows(snapshot.appSettings, (row) => void tx.insert(schema.appSettings).values(row).run());
    insertRows(
      snapshot.pluginPermissions,
      (row) =>
        void tx
          .insert(schema.appSettings)
          .values({
            key: pluginPermissionSettingKey(row.pluginId),
            value: JSON.stringify(row.permissions),
            updatedAt: permissionTimestamp,
          })
          .run(),
    );
    insertRows(
      snapshot.chatMessages,
      (row) =>
        void tx
          .insert(schema.chatMessages)
          .values({
            ...row,
            role: row.role as "system" | "user" | "assistant" | "tool",
          })
          .run(),
    );
    insertRows(snapshot.templates, (row) => void tx.insert(schema.taskTemplates).values(row).run());
    insertRows(
      snapshot.taskComments,
      (row) => void tx.insert(schema.taskComments).values(row).run(),
    );
    insertRows(
      snapshot.taskActivity,
      (row) => void tx.insert(schema.taskActivity).values(row).run(),
    );
    insertRows(
      snapshot.taskRelations,
      (row) => void tx.insert(schema.taskRelations).values(row).run(),
    );
    insertRows(snapshot.dailyStats, (row) => void tx.insert(schema.dailyStats).values(row).run());
    insertRows(snapshot.aiMemories, (row) => void tx.insert(schema.aiMemories).values(row).run());
  });
}

function readSqliteMigrationSnapshot(db: MigrationDatabase): StorageMigrationSnapshot {
  const appSettings = db.select().from(schema.appSettings).all();
  const ordinarySettings: typeof appSettings = [];
  const pluginPermissions: StorageMigrationSnapshot["pluginPermissions"] = [];
  for (const setting of appSettings) {
    const pluginId = pluginIdFromPermissionSettingKey(setting.key);
    if (pluginId === undefined) {
      ordinarySettings.push(setting);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(setting.value);
    } catch (error) {
      throw new Error(`Migrated plugin permissions for ${pluginId} are not valid JSON`, {
        cause: error,
      });
    }
    if (!Array.isArray(parsed) || !parsed.every((permission) => typeof permission === "string")) {
      throw new Error(`Migrated plugin permissions for ${pluginId} are not a string array`);
    }
    pluginPermissions.push({ pluginId, permissions: parsed });
  }

  return {
    tasks: db
      .select()
      .from(schema.tasks)
      .all()
      .map((row) => ({ ...row, dueTime: row.dueTime ?? false })),
    projects: db.select().from(schema.projects).all(),
    tags: db.select().from(schema.tags).all(),
    taskTags: db.select().from(schema.taskTags).all(),
    pluginSettings: db.select().from(schema.pluginSettings).all(),
    appSettings: ordinarySettings,
    chatMessages: db.select().from(schema.chatMessages).all(),
    pluginPermissions,
    templates: db
      .select()
      .from(schema.taskTemplates)
      .all()
      .map((row) => ({ ...row, sortOrder: row.sortOrder ?? 0 })),
    sections: db.select().from(schema.sections).all(),
    taskComments: db.select().from(schema.taskComments).all(),
    taskActivity: db.select().from(schema.taskActivity).all(),
    taskRelations: db.select().from(schema.taskRelations).all(),
    dailyStats: db.select().from(schema.dailyStats).all(),
    aiMemories: db.select().from(schema.aiMemories).all(),
    emptyChatSessions: [],
  };
}

function verifySqliteDatabase(temporaryDatabase: string): {
  snapshot: StorageMigrationSnapshot;
  integrity: "ok";
  foreignKeyViolations: number;
} {
  const sqlite = new Database(temporaryDatabase, { readonly: true, fileMustExist: true });
  try {
    const integrity = sqlite.pragma("integrity_check", { simple: true });
    if (integrity !== "ok")
      throw new Error(`Destination integrity_check returned ${String(integrity)}`);
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(`Destination has ${violations.length} foreign-key violation(s)`);
    }
    const db = drizzle(sqlite, { schema });
    const snapshot = readSqliteMigrationSnapshot(db);
    assertMigrationIntegrity(snapshot);
    return { snapshot, integrity: "ok", foreignKeyViolations: violations.length };
  } finally {
    sqlite.close();
  }
}

function fsyncPrivateDatabase(databasePath: string): void {
  repairPrivateFileSync(databasePath);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(databasePath, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function publishWithoutReplace(temporaryDatabase: string, destination: string): void {
  assertDestinationAbsent(destination);
  const temporaryStats = fs.lstatSync(temporaryDatabase);
  if (temporaryStats.isSymbolicLink() || !temporaryStats.isFile()) {
    throw new Error(`Migration temporary database is not a regular file: ${temporaryDatabase}`);
  }

  try {
    fs.linkSync(temporaryDatabase, destination);
  } catch (error) {
    // link(2) is the atomic no-replace publication boundary. If a platform
    // surfaced an error after completing it, accept only the exact same inode.
    const destinationStats = lstatIfPresent(destination);
    if (
      !destinationStats ||
      destinationStats.isSymbolicLink() ||
      !destinationStats.isFile() ||
      destinationStats.dev !== temporaryStats.dev ||
      destinationStats.ino !== temporaryStats.ino
    ) {
      throw error;
    }
  }
  // The destination is the same already-validated 0600 inode as the temp.
  // Avoid any fallible metadata operation after the publication boundary.
  try {
    syncDirectoryBestEffort(path.dirname(destination));
  } catch {
    // The complete private image is already atomically published. Do not turn
    // post-publication directory-sync diagnostics into a destructive retry.
  }
}

function inventoriesMatch(left: MigrationInventory, right: MigrationInventory): boolean {
  return (Object.keys(left) as Array<keyof MigrationInventory>).every(
    (key) => left[key] === right[key],
  );
}

export function migrateMarkdownToSqlite(
  options: MarkdownToSqliteMigrationOptions,
): MarkdownToSqliteMigrationReport {
  if (!options.source.trim() || !options.destination.trim()) {
    throw new Error("Markdown migration requires explicit non-empty source and destination paths");
  }
  if (options.destination === ":memory:") {
    throw new Error("Markdown migration destination must be a persistent new SQLite path");
  }

  const sourcePath = canonicalizeMarkdownVaultPath(
    options.source,
    options.sourceBackendOptions?.caseInsensitivePaths,
  );
  if (!sourcePath.rootIdentity) {
    throw new Error(`Markdown migration source vault does not exist: ${sourcePath.basePath}`);
  }
  const destination = path.resolve(options.destination);
  if (isPathContained(sourcePath.basePath, destination, path, sourcePath.caseInsensitive)) {
    throw new Error(
      "SQLite migration destination must be outside the read-only Markdown source vault",
    );
  }

  assertTrustedPathSync(destination, { requireTrustedParents: !options.dryRun });
  if (!options.dryRun) cleanupInterruptedMarkdownMigration(destination);
  assertDestinationAbsent(destination);

  const source = new MarkdownBackend(sourcePath.basePath, true, {
    ...options.sourceBackendOptions,
    readOnly: true,
  });
  source.initialize();
  const capacity = source.getCapacityInfo();
  const sourceContentChecksum = source.getRecognizedContentChecksum();
  const rawSourceSnapshot = source.createMigrationSnapshot();
  const prepared = prepareMigrationSnapshot(rawSourceSnapshot);
  const plannedSnapshot = prepared.snapshot;
  const sourceInventory = migrationInventory(plannedSnapshot);
  const sourceChecksum = migrationChecksum(plannedSnapshot);
  options.onPhase?.("source-read");

  if (options.dryRun) {
    source.initialize();
    const sourceStable = source.getRecognizedContentChecksum() === sourceContentChecksum;
    if (!sourceStable) throw new Error("Markdown source changed during migration dry run");
    return {
      status: "dry-run",
      dryRun: true,
      source: {
        path: sourcePath.basePath,
        recognizedFiles: capacity.recognizedFiles,
        recognizedTaskFiles: capacity.recognizedTaskFiles,
        overMarkdownCeiling: capacity.overLimit,
        inventory: sourceInventory,
        checksum: sourceChecksum,
        recognizedContentChecksum: sourceContentChecksum,
      },
      destination: {
        path: destination,
        inventory: sourceInventory,
        checksum: sourceChecksum,
        published: false,
        uncapped: true,
      },
      validation: {
        sourceStable,
        inventoryMatch: true,
        checksumMatch: true,
        sqliteIntegrity: "planned",
        foreignKeyViolations: 0,
      },
      synthesized: {
        chatMessageIds: prepared.synthesizedChatMessageIds,
        pluginPermissionTimestamps: prepared.synthesizedPluginPermissionTimestamps,
      },
      intentionallyNotMigrated: MARKDOWN_TO_SQLITE_NON_RECORD_OMISSIONS,
      emptyChatSessionsNotRepresentable: rawSourceSnapshot.emptyChatSessions.length,
    };
  }

  const directory = path.dirname(destination);
  ensurePrivateDirectorySync(directory);
  assertDestinationAbsent(destination);
  const { temporaryDatabase, markerPath } = createMigrationTemporaryDatabase(destination);
  let sqlite: NativeDatabase | undefined;
  let published = false;

  try {
    preparePrivateSqlitePathSync(temporaryDatabase);
    sqlite = new Database(temporaryDatabase);
    sqlite.pragma("journal_mode = DELETE");
    sqlite.pragma("synchronous = FULL");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    // The exclusive disposable sibling needs schema application but never the
    // live-database restore/backup protocol (there is no prior database).
    applyMigrations(db, { migrationsFolder: MIGRATIONS_FOLDER });
    options.onPhase?.("destination-created");

    const permissionTimestamp = new Date().toISOString();
    copySnapshotTransactionally(db, plannedSnapshot, permissionTimestamp);
    options.onPhase?.("copied");
    sqlite.close();
    sqlite = undefined;
    fsyncPrivateDatabase(temporaryDatabase);

    const verified = verifySqliteDatabase(temporaryDatabase);
    const destinationInventory = migrationInventory(verified.snapshot);
    const destinationChecksum = migrationChecksum(verified.snapshot);
    const inventoryMatch = inventoriesMatch(sourceInventory, destinationInventory);
    const checksumMatch = sourceChecksum === destinationChecksum;
    if (!inventoryMatch || !checksumMatch) {
      throw new Error(
        `Markdown migration validation mismatch (inventory=${inventoryMatch}, checksum=${checksumMatch})`,
      );
    }
    options.onPhase?.("destination-verified");

    // Re-enumerate and re-hash recognized source files after the complete copy.
    // No lock or mutation is performed; a concurrent source change aborts before publication.
    source.initialize();
    const sourceStable = source.getRecognizedContentChecksum() === sourceContentChecksum;
    if (!sourceStable)
      throw new Error("Markdown source changed during migration; destination was not published");
    options.onPhase?.("source-reverified");

    publishWithoutReplace(temporaryDatabase, destination);
    published = true;
    options.onPhase?.("published");

    return {
      status: "migrated",
      dryRun: false,
      source: {
        path: sourcePath.basePath,
        recognizedFiles: capacity.recognizedFiles,
        recognizedTaskFiles: capacity.recognizedTaskFiles,
        overMarkdownCeiling: capacity.overLimit,
        inventory: sourceInventory,
        checksum: sourceChecksum,
        recognizedContentChecksum: sourceContentChecksum,
      },
      destination: {
        path: destination,
        inventory: destinationInventory,
        checksum: destinationChecksum,
        published,
        uncapped: true,
      },
      validation: {
        sourceStable,
        inventoryMatch,
        checksumMatch,
        sqliteIntegrity: verified.integrity,
        foreignKeyViolations: verified.foreignKeyViolations,
      },
      synthesized: {
        chatMessageIds: prepared.synthesizedChatMessageIds,
        pluginPermissionTimestamps: prepared.synthesizedPluginPermissionTimestamps,
      },
      intentionallyNotMigrated: MARKDOWN_TO_SQLITE_NON_RECORD_OMISSIONS,
      emptyChatSessionsNotRepresentable: rawSourceSnapshot.emptyChatSessions.length,
    };
  } finally {
    try {
      sqlite?.close();
    } catch {
      // Artifact cleanup below remains best effort and marker-authenticated.
    }
    cleanupCurrentMigrationArtifacts(temporaryDatabase, markerPath);
  }
}
