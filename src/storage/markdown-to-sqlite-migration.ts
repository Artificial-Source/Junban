import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate as applyMigrations } from "drizzle-orm/better-sqlite3/migrator";
import { sql } from "drizzle-orm";
import * as schema from "../db/schema.js";
import { PublishedDurabilityUnconfirmedError } from "../core/errors.js";
import {
  PRIVATE_FILE_MODE,
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  preparePrivateSqlitePathSync,
  repairPrivateFileSync,
} from "../utils/private-fs.js";
import { MarkdownBackend, type MarkdownBackendOptions } from "./markdown-backend.js";
import {
  assertMarkdownMigrationRecoveryClear,
  beginMarkdownTransaction,
  rollbackMarkdownTransaction,
  type MarkdownTransaction,
} from "./markdown/recovery.js";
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

const LEGACY_MIGRATION_MARKER_FORMAT = "junban-markdown-sqlite-migration-v1";
const MIGRATION_MARKER_FORMAT = "junban-markdown-sqlite-migration-v2";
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
  /** Atomic destination link exists, but its directory is not synced yet. */
  | "published"
  | "durability-confirmed";

export interface MarkdownToSqliteMigrationOptions {
  source: string;
  destination: string;
  dryRun?: boolean;
  /** Must match the source vault's normal writer mode so migration owns its canonical lock. */
  sourcePrivateFiles?: boolean;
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
  /** True only when this report completed a retained post-publication retry. */
  verificationRetry?: boolean;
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
    directorySync: "planned" | "confirmed" | "unsupported";
  };
  synthesized: {
    chatMessageIds: number;
    pluginPermissionTimestamps: number;
  };
  intentionallyNotMigrated: readonly string[];
  emptyChatSessionsNotRepresentable: number;
}

type LegacyMigrationMarker = {
  format: typeof LEGACY_MIGRATION_MARKER_FORMAT;
  destination: string;
  temporaryDatabase: string;
};

type MigrationMarker = {
  format: typeof MIGRATION_MARKER_FORMAT;
  destination: string;
  temporaryDatabase: string;
  expectedReport: MarkdownToSqliteMigrationReport;
};

type AnyMigrationMarker = LegacyMigrationMarker | MigrationMarker;

export interface MarkdownMigrationDurabilityStatus {
  status: "pending";
  destination: string;
  inventory: MigrationInventory;
  inventoryMatch: boolean;
  checksumMatch: boolean;
  sqliteIntegrity: "ok";
  foreignKeyViolations: number;
  retryCommand: string;
}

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

function destinationSidecarPaths(destination: string): string[] {
  return [`${destination}-wal`, `${destination}-shm`, `${destination}-journal`];
}

function assertDestinationSidecarsAbsent(destination: string): void {
  const occupied = destinationSidecarPaths(destination).filter((candidate) =>
    lstatIfPresent(candidate),
  );
  if (occupied.length > 0) {
    throw new Error(
      `Refusing Markdown migration because destination SQLite data already exists: ${occupied.join(", ")}`,
    );
  }
}

function assertDestinationAbsent(destination: string): void {
  const occupied = [destination, ...destinationSidecarPaths(destination)].filter((candidate) =>
    lstatIfPresent(candidate),
  );
  if (occupied.length > 0) {
    throw new Error(
      `Refusing Markdown migration because destination SQLite data already exists: ${occupied.join(", ")}`,
    );
  }
}

type DirectorySyncResult = "confirmed" | "unsupported";

/** Treat only explicit platform/filesystem lack of directory fsync as unsupported. */
function syncDirectory(directoryPath: string): DirectorySyncResult {
  if (process.platform === "win32") return "unsupported";
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      directoryPath,
      fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0),
    );
    fs.fsyncSync(descriptor);
    return "confirmed";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (["EINVAL", "ENOTSUP", "ENOSYS", "EBADF"].includes(code ?? "")) {
      return "unsupported";
    }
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

const LEGACY_MIGRATION_INVENTORY_KEYS = [
  "tasks",
  "projects",
  "tags",
  "taskTags",
  "pluginSettings",
  "appSettings",
  "chatSessions",
  "chatMessages",
  "pluginPermissions",
  "templates",
  "sections",
  "taskComments",
  "taskActivity",
  "taskRelations",
  "dailyStats",
  "aiMemories",
] as const;

const PRE_RECEIPT_MIGRATION_INVENTORY_KEYS = [
  ...LEGACY_MIGRATION_INVENTORY_KEYS,
  "reminderOccurrences",
  "reminderDeliveryLeases",
] as const;

const MIGRATION_INVENTORY_KEYS: Array<keyof MigrationInventory> = [
  "tasks",
  "projects",
  "tags",
  "taskTags",
  "pluginSettings",
  "appSettings",
  "chatSessions",
  "chatMessages",
  "pluginPermissions",
  "templates",
  "sections",
  "taskComments",
  "taskActivity",
  "taskRelations",
  "dailyStats",
  "aiMemories",
  "reminderOccurrences",
  "reminderDeliveryLeases",
  "operationReceipts",
  "operationReceiptAuthorities",
];

function isStoredInventory(value: unknown): value is MigrationInventory {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const inventory = value as Record<string, unknown>;
  const keys = Object.keys(inventory).sort().join("\0");
  const currentKeys = [...MIGRATION_INVENTORY_KEYS].sort().join("\0");
  const preReceiptKeys = [...PRE_RECEIPT_MIGRATION_INVENTORY_KEYS].sort().join("\0");
  const legacyKeys = [...LEGACY_MIGRATION_INVENTORY_KEYS].sort().join("\0");
  const recognizedKeys =
    keys === currentKeys
      ? MIGRATION_INVENTORY_KEYS
      : keys === preReceiptKeys
        ? PRE_RECEIPT_MIGRATION_INVENTORY_KEYS
        : LEGACY_MIGRATION_INVENTORY_KEYS;
  return (
    (keys === currentKeys || keys === preReceiptKeys || keys === legacyKeys) &&
    recognizedKeys.every(
      (key) => Number.isSafeInteger(inventory[key]) && (inventory[key] as number) >= 0,
    )
  );
}

function isStoredMigrationReport(
  value: unknown,
  destination: string,
): value is MarkdownToSqliteMigrationReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const report = value as Partial<MarkdownToSqliteMigrationReport>;
  return (
    report.status === "migrated" &&
    report.dryRun === false &&
    typeof report.source?.path === "string" &&
    isStoredInventory(report.source.inventory) &&
    typeof report.source.checksum === "string" &&
    typeof report.source.recognizedContentChecksum === "string" &&
    report.destination?.path === destination &&
    isStoredInventory(report.destination.inventory) &&
    typeof report.destination.checksum === "string" &&
    report.destination.published === true &&
    report.validation?.sourceStable === true &&
    report.validation.inventoryMatch === true &&
    report.validation.checksumMatch === true &&
    report.validation.sqliteIntegrity === "ok" &&
    report.validation.foreignKeyViolations === 0 &&
    report.validation.directorySync === "planned"
  );
}

function readMigrationMarker(markerPath: string): AnyMigrationMarker | undefined {
  const stats = lstatIfPresent(markerPath);
  if (!stats || stats.isSymbolicLink() || !stats.isFile()) return undefined;
  if (
    (process.platform !== "win32" && (stats.mode & 0o777) !== PRIVATE_FILE_MODE) ||
    (process.platform !== "win32" &&
      typeof process.geteuid === "function" &&
      stats.uid !== process.geteuid())
  ) {
    return undefined;
  }
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(markerPath, fs.constants.O_RDONLY | NO_FOLLOW);
    const opened = fs.fstatSync(descriptor);
    if (
      !opened.isFile() ||
      opened.dev !== stats.dev ||
      opened.ino !== stats.ino ||
      (process.platform !== "win32" && (opened.mode & 0o777) !== PRIVATE_FILE_MODE)
    ) {
      return undefined;
    }
    const value = JSON.parse(fs.readFileSync(descriptor, "utf8")) as Partial<MigrationMarker>;
    const current = fs.lstatSync(markerPath);
    if (
      current.isSymbolicLink() ||
      !current.isFile() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    ) {
      return undefined;
    }
    if (
      (value.format !== MIGRATION_MARKER_FORMAT &&
        value.format !== LEGACY_MIGRATION_MARKER_FORMAT) ||
      typeof value.destination !== "string" ||
      typeof value.temporaryDatabase !== "string"
    ) {
      return undefined;
    }
    const destination = path.resolve(value.destination);
    if (
      value.format === MIGRATION_MARKER_FORMAT &&
      !isStoredMigrationReport(value.expectedReport, destination)
    ) {
      return undefined;
    }
    return value as AnyMigrationMarker;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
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

    const temporaryStats = lstatIfPresent(temporaryDatabase);
    const destinationStats = lstatIfPresent(destination);
    if (
      marker.format === MIGRATION_MARKER_FORMAT &&
      temporaryStats?.isFile() &&
      !temporaryStats.isSymbolicLink() &&
      destinationStats?.isFile() &&
      !destinationStats.isSymbolicLink() &&
      temporaryStats.dev === destinationStats.dev &&
      temporaryStats.ino === destinationStats.ino
    ) {
      // Publication happened but its retained durability authority has not been
      // cleared. Never delete either hard link from generic crash cleanup.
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
  if (cleaned > 0) syncDirectory(directory);
  return cleaned;
}

function createMigrationTemporaryDatabase(
  destination: string,
  expectedReport: MarkdownToSqliteMigrationReport,
): {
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
        expectedReport,
      };
      fs.writeFileSync(markerDescriptor, `${JSON.stringify(marker)}\n`, "utf8");
      fs.fsyncSync(markerDescriptor);
      fs.closeSync(markerDescriptor);
      markerDescriptor = undefined;
      // Make cleanup authority durable before any database inode can appear.
      syncDirectory(directory);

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
      syncDirectory(directory);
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
    syncDirectory(path.dirname(temporaryDatabase));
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
    insertRows(
      snapshot.reminderOccurrences,
      (row) => void tx.insert(schema.reminderOccurrences).values(row).run(),
    );
    if (snapshot.reminderDeliveryLease) {
      tx.insert(schema.reminderDeliveryLease).values(snapshot.reminderDeliveryLease).run();
    }
    insertRows(
      snapshot.operationReceipts,
      (row) => void tx.insert(schema.operationReceipts).values(row).run(),
    );
    tx.insert(schema.operationReceiptAuthority).values(snapshot.operationReceiptAuthority).run();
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
    reminderOccurrences: db.select().from(schema.reminderOccurrences).all(),
    reminderDeliveryLease: db.select().from(schema.reminderDeliveryLease).all()[0] ?? null,
    operationReceipts: db.select().from(schema.operationReceipts).all(),
    operationReceiptAuthority: db.select().from(schema.operationReceiptAuthority).all()[0] ?? {
      scope: "task-mutations",
      prunedThroughIssuedAt: 0,
      updatedAt: new Date(0).toISOString(),
    },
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
}

function inventoriesMatch(left: MigrationInventory, right: MigrationInventory): boolean {
  // Retained v2 publication markers from releases before reminder inventory categories remain
  // verifiable through their complete legacy inventory plus the normalized full-snapshot checksum.
  return (Object.keys(left) as Array<keyof MigrationInventory>).every(
    (key) => left[key] === right[key],
  );
}

type PendingPublishedMigration = {
  marker: MigrationMarker;
  markerPath: string;
  temporaryDatabase: string;
};

function findPendingPublishedMigration(
  destinationPath: string,
): PendingPublishedMigration | undefined {
  const destination = path.resolve(destinationPath);
  const directory = path.dirname(destination);
  const directoryStats = lstatIfPresent(directory);
  if (!directoryStats) return undefined;
  if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
    throw new Error(`Migration destination parent is not a real directory: ${directory}`);
  }
  const destinationStats = lstatIfPresent(destination);
  if (!destinationStats || destinationStats.isSymbolicLink() || !destinationStats.isFile()) {
    return undefined;
  }

  const prefix = migrationTempPrefix(destination);
  const pending: PendingPublishedMigration[] = [];
  for (const entry of fs.readdirSync(directory)) {
    if (!entry.startsWith(prefix) || !entry.endsWith(".tmp.marker.json")) continue;
    const token = entry.slice(prefix.length, -".tmp.marker.json".length);
    if (!TEMP_TOKEN_PATTERN.test(token)) continue;
    const markerPath = path.join(directory, entry);
    const temporaryDatabase = markerPath.slice(0, -".marker.json".length);
    const marker = readMigrationMarker(markerPath);
    if (
      !marker ||
      marker.format !== MIGRATION_MARKER_FORMAT ||
      path.resolve(marker.destination) !== destination ||
      path.resolve(marker.temporaryDatabase) !== temporaryDatabase
    ) {
      continue;
    }
    const temporaryStats = lstatIfPresent(temporaryDatabase);
    if (
      !temporaryStats ||
      temporaryStats.isSymbolicLink() ||
      !temporaryStats.isFile() ||
      temporaryStats.dev !== destinationStats.dev ||
      temporaryStats.ino !== destinationStats.ino
    ) {
      continue;
    }
    pending.push({ marker, markerPath, temporaryDatabase });
  }
  if (pending.length > 1) {
    throw new Error(`Refusing ambiguous retained migration durability state for ${destination}`);
  }
  return pending[0];
}

function validatePendingPublishedMigration(pending: PendingPublishedMigration): {
  inventoryMatch: boolean;
  checksumMatch: boolean;
  sqliteIntegrity: "ok";
  foreignKeyViolations: number;
} {
  const verified = verifySqliteDatabase(pending.temporaryDatabase);
  const inventory = migrationInventory(verified.snapshot);
  const checksum = migrationChecksum(verified.snapshot);
  return {
    inventoryMatch: inventoriesMatch(
      pending.marker.expectedReport.destination.inventory,
      inventory,
    ),
    checksumMatch: pending.marker.expectedReport.destination.checksum === checksum,
    sqliteIntegrity: verified.integrity,
    foreignKeyViolations: verified.foreignKeyViolations,
  };
}

/** Non-mutating status inspection for an atomically published, unsynced migration. */
export function getMarkdownMigrationDurabilityStatus(
  destinationPath: string,
): MarkdownMigrationDurabilityStatus | undefined {
  const destination = path.resolve(destinationPath);
  const pending = findPendingPublishedMigration(destination);
  if (!pending) return undefined;
  assertDestinationSidecarsAbsent(destination);
  const validation = validatePendingPublishedMigration(pending);
  return {
    status: "pending",
    destination,
    inventory: pending.marker.expectedReport.destination.inventory,
    ...validation,
    retryCommand: `junban storage migrate --destination ${destination} --verify`,
  };
}

/** Revalidate retained publication authority, retry directory fsync, then clear it. */
export function verifyPublishedMarkdownMigration(
  destinationPath: string,
): MarkdownToSqliteMigrationReport {
  const destination = path.resolve(destinationPath);
  assertTrustedPathSync(destination);
  const pending = findPendingPublishedMigration(destination);
  if (!pending) {
    throw new Error(`No retained published migration durability state exists for ${destination}`);
  }
  assertDestinationSidecarsAbsent(destination);
  const validation = validatePendingPublishedMigration(pending);
  if (!validation.inventoryMatch || !validation.checksumMatch) {
    throw new Error(
      `Retained published migration validation mismatch (inventory=${validation.inventoryMatch}, checksum=${validation.checksumMatch}); state and destination were left intact`,
    );
  }

  let directorySync: DirectorySyncResult;
  try {
    directorySync = syncDirectory(path.dirname(destination));
  } catch (error) {
    throw new PublishedDurabilityUnconfirmedError(destination, error);
  }

  const report: MarkdownToSqliteMigrationReport = {
    ...pending.marker.expectedReport,
    verificationRetry: true,
    validation: {
      ...pending.marker.expectedReport.validation,
      ...validation,
      directorySync,
    },
  };
  cleanupCurrentMigrationArtifacts(pending.temporaryDatabase, pending.markerPath);
  return report;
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

  let sourcePath = canonicalizeMarkdownVaultPath(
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

  // This gate precedes every source-record read and performs no recovery,
  // cleanup, lock reclamation, permission repair, or vault mutation.
  sourcePath = assertMarkdownMigrationRecoveryClear(sourcePath);
  assertTrustedPathSync(destination, { requireTrustedParents: !options.dryRun });
  if (!options.dryRun) cleanupInterruptedMarkdownMigration(destination);
  assertDestinationAbsent(destination);

  const sourcePrivateFiles = options.sourcePrivateFiles ?? true;
  const source = new MarkdownBackend(sourcePath.basePath, sourcePrivateFiles, {
    ...options.sourceBackendOptions,
    readOnly: true,
  });
  source.initialize();
  assertMarkdownMigrationRecoveryClear(sourcePath);
  const capacity = source.getCapacityInfo();
  const sourceContentChecksum = source.getRecognizedContentChecksum();
  const rawSourceSnapshot = source.createMigrationSnapshot();
  const prepared = prepareMigrationSnapshot(rawSourceSnapshot);
  const plannedSnapshot = prepared.snapshot;
  const sourceInventory = migrationInventory(plannedSnapshot);
  const sourceChecksum = migrationChecksum(plannedSnapshot);
  options.onPhase?.("source-read");

  const sourceReport = {
    path: sourcePath.basePath,
    recognizedFiles: capacity.recognizedFiles,
    recognizedTaskFiles: capacity.recognizedTaskFiles,
    overMarkdownCeiling: capacity.overLimit,
    inventory: sourceInventory,
    checksum: sourceChecksum,
    recognizedContentChecksum: sourceContentChecksum,
  };
  const synthesized = {
    chatMessageIds: prepared.synthesizedChatMessageIds,
    pluginPermissionTimestamps: prepared.synthesizedPluginPermissionTimestamps,
  };

  if (options.dryRun) {
    assertMarkdownMigrationRecoveryClear(sourcePath);
    source.initialize();
    assertMarkdownMigrationRecoveryClear(sourcePath);
    const sourceStable = source.getRecognizedContentChecksum() === sourceContentChecksum;
    if (!sourceStable) throw new Error("Markdown source changed during migration dry run");
    return {
      status: "dry-run",
      dryRun: true,
      source: sourceReport,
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
        directorySync: "planned",
      },
      synthesized,
      intentionallyNotMigrated: MARKDOWN_TO_SQLITE_NON_RECORD_OMISSIONS,
      emptyChatSessionsNotRepresentable: rawSourceSnapshot.emptyChatSessions.length,
    };
  }

  const expectedReport: MarkdownToSqliteMigrationReport = {
    status: "migrated",
    dryRun: false,
    source: sourceReport,
    destination: {
      path: destination,
      inventory: sourceInventory,
      checksum: sourceChecksum,
      published: true,
      uncapped: true,
    },
    validation: {
      sourceStable: true,
      inventoryMatch: true,
      checksumMatch: true,
      sqliteIntegrity: "ok",
      foreignKeyViolations: 0,
      directorySync: "planned",
    },
    synthesized,
    intentionallyNotMigrated: MARKDOWN_TO_SQLITE_NON_RECORD_OMISSIONS,
    emptyChatSessionsNotRepresentable: rawSourceSnapshot.emptyChatSessions.length,
  };

  const directory = path.dirname(destination);
  ensurePrivateDirectorySync(directory);
  assertDestinationAbsent(destination);
  const { temporaryDatabase, markerPath } = createMigrationTemporaryDatabase(
    destination,
    expectedReport,
  );
  let sqlite: NativeDatabase | undefined;
  let published = false;
  let durabilityConfirmed = false;
  let sourceCutoverLock: MarkdownTransaction | undefined;
  const releaseSourceCutoverLock = (): void => {
    if (!sourceCutoverLock) return;
    const lock = sourceCutoverLock;
    sourceCutoverLock = undefined;
    // The cutover transaction journals no source path; rollback is a strict lock/state cleanup.
    rollbackMarkdownTransaction(lock, sourcePrivateFiles);
  };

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

    // Close the last check-to-publish race with the canonical lock for the source writer mode.
    // Lock acquisition never recovers or mutates source records and fails closed
    // if any writer owns the vault. Hold it across the final reload/hash, no-replace link, and
    // destination-parent fsync so every reported destination has one cutover source generation.
    sourcePath = assertMarkdownMigrationRecoveryClear(sourcePath);
    sourceCutoverLock = beginMarkdownTransaction(sourcePath, sourcePrivateFiles);
    source.initialize();
    const sourceStable = source.getRecognizedContentChecksum() === sourceContentChecksum;
    if (!sourceStable) {
      throw new Error("Markdown source changed during migration; destination was not published");
    }
    options.onPhase?.("source-reverified");

    publishWithoutReplace(temporaryDatabase, destination);
    published = true;
    // Catch WAL/SHM/rollback-journal paths that appeared in the final absence-
    // to-link race. Publication is retained and reported unconfirmed rather
    // than deleting a valid destination inode after the atomic boundary.
    assertDestinationSidecarsAbsent(destination);
    options.onPhase?.("published");

    const directorySync = syncDirectory(directory);
    durabilityConfirmed = true;
    options.onPhase?.("durability-confirmed");
    releaseSourceCutoverLock();

    return {
      ...expectedReport,
      destination: {
        ...expectedReport.destination,
        inventory: destinationInventory,
        checksum: destinationChecksum,
      },
      validation: {
        sourceStable,
        inventoryMatch,
        checksumMatch,
        sqliteIntegrity: verified.integrity,
        foreignKeyViolations: verified.foreignKeyViolations,
        directorySync,
      },
    };
  } catch (error) {
    let failure: unknown = error;
    try {
      releaseSourceCutoverLock();
    } catch (releaseError) {
      failure = new AggregateError(
        [error, releaseError],
        "Markdown migration failed and source cutover lock cleanup also failed",
      );
    }
    if (published && !durabilityConfirmed) {
      if (failure instanceof PublishedDurabilityUnconfirmedError) throw failure;
      throw new PublishedDurabilityUnconfirmedError(destination, failure);
    }
    throw failure;
  } finally {
    try {
      sqlite?.close();
    } catch {
      // Artifact cleanup below remains best effort and marker-authenticated.
    }
    if (!published || durabilityConfirmed) {
      cleanupCurrentMigrationArtifacts(temporaryDatabase, markerPath);
    }
  }
}
