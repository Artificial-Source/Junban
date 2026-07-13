import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
  exists: vi.fn(),
  readFile: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  createWebDb: vi.fn(),
}));

const nativeMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  tauri: true,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "appData" },
  exists: fsMocks.exists,
  readFile: fsMocks.readFile,
  writeFile: fsMocks.writeFile,
  mkdir: fsMocks.mkdir,
  remove: fsMocks.remove,
  rename: fsMocks.rename,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => nativeMocks.invoke(...args),
}));

vi.mock("../../src/utils/tauri.js", () => ({
  isTauri: () => nativeMocks.tauri,
}));

vi.mock("../../src/db/client-web.js", () => ({
  createWebDb: (...args: unknown[]) => fsMocks.createWebDb(...args),
}));

const DB_PATH = "ASF Junban/junban.db";
const TEMP_PATH = `${DB_PATH}.tmp`;
const BACKUP_PATH = `${DB_PATH}.bak`;
const CORRUPT_PATH = `${DB_PATH}.corrupt`;
const SAVE_MARKER_PATH = `${DB_PATH}.save-in-progress.json`;
const SAVE_MARKER_TEMP_PATH = `${SAVE_MARKER_PATH}.tmp`;
const MIGRATION_BACKUP_PATH = "ASF Junban/backups/junban.db.pre-migration.db";
const MIGRATION_BACKUP_TEMP_PATH = `${MIGRATION_BACKUP_PATH}.tmp`;
const MIGRATION_BACKUP_PREVIOUS_PATH = `${MIGRATION_BACKUP_PATH}.previous`;

const nativeWritePaths: Record<string, string> = {
  durable_write_database_temp: TEMP_PATH,
  durable_write_save_marker_temp: SAVE_MARKER_TEMP_PATH,
  durable_write_migration_backup_temp: MIGRATION_BACKUP_TEMP_PATH,
};

const nativeRenamePaths: Record<string, readonly [string, string]> = {
  saveMarkerTempToMarker: [SAVE_MARKER_TEMP_PATH, SAVE_MARKER_PATH],
  databaseToBackup: [DB_PATH, BACKUP_PATH],
  databaseTempToDatabase: [TEMP_PATH, DB_PATH],
  databaseBackupToDatabase: [BACKUP_PATH, DB_PATH],
  databaseToCorrupt: [DB_PATH, CORRUPT_PATH],
  migrationBackupToPrevious: [MIGRATION_BACKUP_PATH, MIGRATION_BACKUP_PREVIOUS_PATH],
  migrationBackupTempToBackup: [MIGRATION_BACKUP_TEMP_PATH, MIGRATION_BACKUP_PATH],
  migrationBackupPreviousToBackup: [MIGRATION_BACKUP_PREVIOUS_PATH, MIGRATION_BACKUP_PATH],
};

const nativeRemovePaths: Record<string, string> = {
  databaseTemp: TEMP_PATH,
  databaseBackup: BACKUP_PATH,
  saveMarker: SAVE_MARKER_PATH,
  saveMarkerTemp: SAVE_MARKER_TEMP_PATH,
  migrationBackupTemp: MIGRATION_BACKUP_TEMP_PATH,
  migrationBackupPrevious: MIGRATION_BACKUP_PREVIOUS_PATH,
};

async function markerBytes(data: Uint8Array, hadFinal: boolean): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(data));
  const stagedSha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return new TextEncoder().encode(
    JSON.stringify({ version: 1, stagedSha256, stagedSize: data.byteLength, hadFinal }),
  );
}

const tauriPaths = {
  oldPathBaseDir: "appData",
  newPathBaseDir: "appData",
};

describe("Tauri database persistence", () => {
  beforeEach(() => {
    nativeMocks.tauri = true;
    nativeMocks.invoke.mockReset();
    nativeMocks.invoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "durable_ensure_database_directory") {
        const directory = (args as { directory: string }).directory;
        await fsMocks.mkdir(directory === "database" ? "ASF Junban" : "ASF Junban/backups", {
          baseDir: "appData",
          recursive: true,
        });
        return undefined;
      }
      const writePath = nativeWritePaths[command];
      if (writePath) {
        await fsMocks.writeFile(writePath, args, { baseDir: "appData" });
        return undefined;
      }
      if (command === "durable_rename_database_artifact") {
        const operation = (args as { operation: string }).operation;
        const [source, destination] = nativeRenamePaths[operation];
        try {
          await fsMocks.rename(source, destination, tauriPaths);
          return { applied: true, durable: true, error: null };
        } catch (error) {
          return {
            applied: Boolean((error as Error & { applied?: boolean }).applied),
            durable: false,
            error: String(error),
          };
        }
      }
      if (command === "durable_remove_database_artifact") {
        const artifact = (args as { artifact: string }).artifact;
        try {
          await fsMocks.remove(nativeRemovePaths[artifact], { baseDir: "appData" });
          return { applied: true, durable: true, error: null };
        } catch (error) {
          return {
            applied: Boolean((error as Error & { applied?: boolean }).applied),
            durable: false,
            error: String(error),
          };
        }
      }
      throw new Error(`Unexpected native command: ${command}`);
    });
    fsMocks.exists.mockReset();
    fsMocks.readFile.mockReset();
    fsMocks.rename.mockReset();
    fsMocks.rename.mockResolvedValue(undefined);
    fsMocks.remove.mockReset();
    fsMocks.remove.mockResolvedValue(undefined);
    fsMocks.writeFile.mockReset();
    fsMocks.writeFile.mockResolvedValue(undefined);
    fsMocks.mkdir.mockReset();
    fsMocks.mkdir.mockResolvedValue(undefined);
    fsMocks.createWebDb.mockReset();
    fsMocks.createWebDb.mockResolvedValue({ sqlite: { close: vi.fn() } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("checks the database file directly instead of probing the bare app data directory", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockResolvedValue(false);

    await expect(loadDbFile()).resolves.toBeNull();

    expect(fsMocks.exists).toHaveBeenCalledWith(DB_PATH, { baseDir: "appData" });
    expect(fsMocks.exists).not.toHaveBeenCalledWith("ASF Junban", expect.anything());
    expect(fsMocks.readFile).not.toHaveBeenCalled();
  });

  it("recovers a marked current-generation temp when the final database is missing", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const data = new Uint8Array([1, 2, 3]);
    const marker = await markerBytes(data, false);

    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [TEMP_PATH, SAVE_MARKER_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) =>
      pathName === SAVE_MARKER_PATH ? marker : data,
    );

    await expect(loadDbFile()).resolves.toBe(data);

    expect(fsMocks.rename).toHaveBeenCalledWith(TEMP_PATH, DB_PATH, tauriPaths);
    expect(fsMocks.remove).toHaveBeenCalledWith(SAVE_MARKER_PATH, { baseDir: "appData" });
  });

  it("recovers a marked ordinary backup when temp publication was interrupted", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const staged = new Uint8Array([1, 2, 3]);
    const backup = new Uint8Array([4, 5, 6]);
    const marker = await markerBytes(staged, true);

    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [BACKUP_PATH, SAVE_MARKER_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) =>
      pathName === SAVE_MARKER_PATH ? marker : backup,
    );

    await expect(loadDbFile()).resolves.toBe(backup);
    expect(fsMocks.rename).toHaveBeenCalledWith(BACKUP_PATH, DB_PATH, tauriPaths);
  });

  it("quarantines an invalid final only after finding an eligible marked temp", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const corrupt = new Uint8Array([0]);
    const current = new Uint8Array([7, 8, 9]);
    const marker = await markerBytes(current, true);

    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [DB_PATH, TEMP_PATH, SAVE_MARKER_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) => {
      if (pathName === SAVE_MARKER_PATH) return marker;
      return pathName === DB_PATH ? corrupt : current;
    });
    fsMocks.createWebDb.mockImplementation(async (data: Uint8Array) => {
      if (data === corrupt) throw new Error("integrity_check failed");
      return { sqlite: { close: vi.fn() } };
    });

    await expect(loadDbFile()).resolves.toBe(current);
    expect(fsMocks.rename).toHaveBeenCalledWith(DB_PATH, CORRUPT_PATH, tauriPaths);
    expect(fsMocks.rename).toHaveBeenCalledWith(TEMP_PATH, DB_PATH, tauriPaths);
  });

  it("refuses a stale valid backup without a current-generation marker", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const corrupt = new Uint8Array([0]);
    const staleBackup = new Uint8Array([1]);

    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [DB_PATH, BACKUP_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) =>
      pathName === DB_PATH ? corrupt : staleBackup,
    );
    fsMocks.createWebDb.mockImplementation(async (data: Uint8Array) => {
      if (data === corrupt) throw new Error("injected corruption");
      return { sqlite: { close: vi.fn() } };
    });

    await expect(loadDbFile()).rejects.toThrow(/No eligible current-generation/i);
    expect(fsMocks.rename).not.toHaveBeenCalled();
    expect(fsMocks.remove).not.toHaveBeenCalled();
  });

  it("preserves all files and fails closed when only a migration snapshot remains", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(
      async (pathName: string) => pathName === MIGRATION_BACKUP_PATH,
    );

    await expect(loadDbFile()).rejects.toThrow(
      /migration snapshots are never selected automatically.*explicitly restore/i,
    );
    expect(fsMocks.readFile).not.toHaveBeenCalledWith(MIGRATION_BACKUP_PATH, expect.anything());
    expect(fsMocks.rename).not.toHaveBeenCalled();
    expect(fsMocks.remove).not.toHaveBeenCalled();
    expect(fsMocks.writeFile).not.toHaveBeenCalled();
  });

  it("refuses a temp whose bytes do not match the marked save generation", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const expected = new Uint8Array([1, 2, 3]);
    const stale = new Uint8Array([3, 2, 1]);
    const marker = await markerBytes(expected, false);
    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [TEMP_PATH, SAVE_MARKER_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) =>
      pathName === SAVE_MARKER_PATH ? marker : stale,
    );

    await expect(loadDbFile()).rejects.toThrow(/No eligible current-generation/i);
    expect(fsMocks.rename).not.toHaveBeenCalled();
  });

  it("rolls back an interrupted save when the prior final is still valid", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const final = new Uint8Array([4, 5, 6]);
    const staged = new Uint8Array([7, 8, 9]);
    const marker = await markerBytes(staged, true);
    fsMocks.exists.mockImplementation(async (pathName: string) =>
      [DB_PATH, TEMP_PATH, SAVE_MARKER_PATH].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) => {
      if (pathName === SAVE_MARKER_PATH) return marker;
      return pathName === DB_PATH ? final : staged;
    });

    await expect(loadDbFile()).resolves.toBe(final);
    expect(fsMocks.remove).toHaveBeenCalledWith(TEMP_PATH, { baseDir: "appData" });
    expect(fsMocks.remove).toHaveBeenCalledWith(SAVE_MARKER_PATH, { baseDir: "appData" });
    expect(fsMocks.rename).not.toHaveBeenCalled();
  });

  it("restores a migration snapshot only through the explicit API", async () => {
    const { restoreDbMigrationBackup } = await import("../../src/db/persistence.js");
    const migrationBackup = new Uint8Array([9, 8, 7]);
    fsMocks.exists.mockImplementation(
      async (pathName: string) => pathName === MIGRATION_BACKUP_PATH,
    );
    fsMocks.readFile.mockResolvedValue(migrationBackup);

    await expect(restoreDbMigrationBackup()).resolves.toBeUndefined();
    expect(fsMocks.writeFile).toHaveBeenCalledWith(TEMP_PATH, migrationBackup, {
      baseDir: "appData",
    });
    expect(fsMocks.rename).toHaveBeenCalledWith(TEMP_PATH, DB_PATH, tauriPaths);
  });

  it("aborts before migration when retaining the browser backup fails", async () => {
    const { saveDbMigrationBackup } = await import("../../src/db/persistence.js");
    const backupError = new Error("injected backup write failure");
    fsMocks.exists.mockResolvedValue(false);
    fsMocks.writeFile.mockRejectedValueOnce(backupError);

    await expect(saveDbMigrationBackup(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "injected backup write failure",
    );
    expect(fsMocks.rename).not.toHaveBeenCalled();
  });

  it("restores the previous retained migration backup when promotion fails", async () => {
    const { saveDbMigrationBackup } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(
      async (pathName: string) => pathName === MIGRATION_BACKUP_PATH,
    );
    fsMocks.rename
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("injected migration-backup promotion failure"))
      .mockResolvedValueOnce(undefined);

    await expect(saveDbMigrationBackup(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /migrations were not started/i,
    );
    expect(fsMocks.rename).toHaveBeenNthCalledWith(
      3,
      `${MIGRATION_BACKUP_PATH}.previous`,
      MIGRATION_BACKUP_PATH,
      tauriPaths,
    );
  });

  it("does not move the live database when stale-backup cleanup fails", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(async (pathName: string) => {
      if (pathName === SAVE_MARKER_PATH) return false;
      return pathName === BACKUP_PATH || pathName === DB_PATH;
    });
    fsMocks.remove.mockImplementation(async (pathName: string) => {
      if (pathName === BACKUP_PATH) throw new Error("injected backup cleanup failure");
    });

    await expect(saveDbFile(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /stale sql\.js backup.*live database was left in place/i,
    );
    expect(fsMocks.rename).not.toHaveBeenCalledWith(DB_PATH, BACKUP_PATH, tauriPaths);
    expect(fsMocks.writeFile).not.toHaveBeenCalledWith(
      SAVE_MARKER_TEMP_PATH,
      expect.anything(),
      expect.anything(),
    );
  });

  it("recovers published cleanup metadata in-process before the next save", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    const files = new Map<string, Uint8Array>([[DB_PATH, Uint8Array.of(9)]]);
    let failPublishedCleanup = true;
    fsMocks.exists.mockImplementation(async (pathName: string) => files.has(pathName));
    fsMocks.readFile.mockImplementation(async (pathName: string) => files.get(pathName)!);
    fsMocks.writeFile.mockImplementation(async (pathName: string, data: Uint8Array) => {
      files.set(pathName, data);
    });
    fsMocks.rename.mockImplementation(async (source: string, destination: string) => {
      const data = files.get(source);
      if (!data) throw new Error(`missing ${source}`);
      files.delete(source);
      files.set(destination, data);
    });
    fsMocks.remove.mockImplementation(async (pathName: string) => {
      if (pathName === BACKUP_PATH && failPublishedCleanup) {
        failPublishedCleanup = false;
        throw new Error("cleanup failed after publication");
      }
      files.delete(pathName);
    });

    await expect(saveDbFile(Uint8Array.of(1, 2, 3))).rejects.toMatchObject({
      publication: "published",
    });
    expect(files.has(DB_PATH)).toBe(true);
    expect(files.has(SAVE_MARKER_PATH)).toBe(true);

    await expect(saveDbFile(Uint8Array.of(4, 5, 6))).resolves.toBeUndefined();
    expect(files.get(DB_PATH)).toEqual(Uint8Array.of(4, 5, 6));
    expect(files.has(BACKUP_PATH)).toBe(false);
    expect(files.has(SAVE_MARKER_PATH)).toBe(false);
  });

  it("restores the backup when temp promotion fails", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    const promotionError = new Error("rename interrupted");
    fsMocks.exists.mockImplementation(async (pathName: string) => {
      if (pathName === SAVE_MARKER_PATH || pathName === BACKUP_PATH) return false;
      return pathName === DB_PATH;
    });
    fsMocks.rename.mockImplementation(async (source: string, destination: string) => {
      if (source === TEMP_PATH && destination === DB_PATH) throw promotionError;
    });

    await expect(saveDbFile(new Uint8Array([7, 8, 9]))).rejects.toThrow("rename interrupted");

    expect(fsMocks.writeFile).toHaveBeenCalledWith(TEMP_PATH, new Uint8Array([7, 8, 9]), {
      baseDir: "appData",
    });
    expect(fsMocks.rename).toHaveBeenCalledWith(DB_PATH, BACKUP_PATH, tauriPaths);
    expect(fsMocks.rename).toHaveBeenCalledWith(BACKUP_PATH, DB_PATH, tauriPaths);
  });

  it("orders synced content, marker publication, image publication, and cleanup", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockResolvedValue(false);

    await expect(saveDbFile(Uint8Array.of(1, 2, 3))).resolves.toBeUndefined();

    expect(nativeMocks.invoke.mock.calls).toEqual([
      ["durable_ensure_database_directory", { directory: "database" }],
      ["durable_write_database_temp", Uint8Array.of(1, 2, 3)],
      ["durable_write_save_marker_temp", expect.any(Uint8Array)],
      ["durable_rename_database_artifact", { operation: "saveMarkerTempToMarker" }],
      ["durable_rename_database_artifact", { operation: "databaseTempToDatabase" }],
      ["durable_remove_database_artifact", { artifact: "saveMarker" }],
    ]);
  });

  it("orders migration backup sync, rollover, publication, and cleanup", async () => {
    const { saveDbMigrationBackup } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(
      async (pathName: string) => pathName === MIGRATION_BACKUP_PATH,
    );

    await expect(saveDbMigrationBackup(Uint8Array.of(1, 2, 3))).resolves.toBeUndefined();

    expect(nativeMocks.invoke.mock.calls).toEqual([
      ["durable_ensure_database_directory", { directory: "migrationBackups" }],
      ["durable_write_migration_backup_temp", Uint8Array.of(1, 2, 3)],
      ["durable_rename_database_artifact", { operation: "migrationBackupToPrevious" }],
      ["durable_rename_database_artifact", { operation: "migrationBackupTempToBackup" }],
      ["durable_remove_database_artifact", { artifact: "migrationBackupPrevious" }],
    ]);
  });

  it("does not publish a marker when native staged-content sync fails", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    const defaultInvoke = nativeMocks.invoke.getMockImplementation()!;
    fsMocks.exists.mockResolvedValue(false);
    nativeMocks.invoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "durable_write_database_temp") throw new Error("injected sync_all failure");
      return defaultInvoke(command, args);
    });

    await expect(saveDbFile(Uint8Array.of(1, 2, 3))).rejects.toMatchObject({
      publication: "pre-publication",
    });
    expect(nativeMocks.invoke).not.toHaveBeenCalledWith(
      "durable_write_save_marker_temp",
      expect.anything(),
    );
    expect(fsMocks.rename).not.toHaveBeenCalled();
  });

  it("does not move the live database when native marker sync fails", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    const defaultInvoke = nativeMocks.invoke.getMockImplementation()!;
    fsMocks.exists.mockResolvedValue(false);
    nativeMocks.invoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "durable_write_save_marker_temp") {
        throw new Error("injected marker sync_all failure");
      }
      return defaultInvoke(command, args);
    });

    await expect(saveDbFile(Uint8Array.of(1, 2, 3))).rejects.toMatchObject({
      publication: "pre-publication",
    });
    expect(fsMocks.rename).not.toHaveBeenCalled();
  });

  it("classifies a published-but-unsynced native promotion as ambiguous", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(async (pathName: string) => pathName === DB_PATH);
    fsMocks.rename.mockImplementation(async (source: string, destination: string) => {
      if (source === TEMP_PATH && destination === DB_PATH) {
        throw Object.assign(new Error("injected parent directory sync failure"), {
          applied: true,
        });
      }
    });

    await expect(saveDbFile(Uint8Array.of(7, 8, 9))).rejects.toMatchObject({
      publication: "ambiguous",
    });
    expect(fsMocks.rename).not.toHaveBeenCalledWith(BACKUP_PATH, DB_PATH, tauriPaths);
  });

  it("characterizes every durable power-loss publication phase", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const prior = Uint8Array.of(4, 5, 6);
    const current = Uint8Array.of(7, 8, 9);
    const marker = await markerBytes(current, true);
    const phases: Array<{
      name: string;
      entries: Array<readonly [string, Uint8Array]>;
      expected: Uint8Array;
      retained: string[];
    }> = [
      {
        name: "staged content synced before marker publication",
        entries: [
          [DB_PATH, prior],
          [TEMP_PATH, current],
        ],
        expected: prior,
        retained: [DB_PATH, TEMP_PATH],
      },
      {
        name: "marker durable before final quarantine",
        entries: [
          [DB_PATH, prior],
          [TEMP_PATH, current],
          [SAVE_MARKER_PATH, marker],
        ],
        expected: prior,
        retained: [DB_PATH],
      },
      {
        name: "prior final durable as backup before promotion",
        entries: [
          [TEMP_PATH, current],
          [BACKUP_PATH, prior],
          [SAVE_MARKER_PATH, marker],
        ],
        expected: current,
        retained: [DB_PATH],
      },
      {
        name: "current final durable before cleanup",
        entries: [
          [DB_PATH, current],
          [BACKUP_PATH, prior],
          [SAVE_MARKER_PATH, marker],
        ],
        expected: current,
        retained: [DB_PATH],
      },
      {
        name: "cleanup durable",
        entries: [[DB_PATH, current]],
        expected: current,
        retained: [DB_PATH],
      },
    ];

    for (const phase of phases) {
      const files = new Map<string, Uint8Array>(phase.entries);
      fsMocks.exists.mockImplementation(async (pathName: string) => files.has(pathName));
      fsMocks.readFile.mockImplementation(async (pathName: string) => files.get(pathName)!);
      fsMocks.rename.mockImplementation(async (source: string, destination: string) => {
        const contents = files.get(source);
        if (!contents) throw new Error(`missing ${source} during ${phase.name}`);
        files.delete(source);
        files.set(destination, contents);
      });
      fsMocks.remove.mockImplementation(async (pathName: string) => {
        files.delete(pathName);
      });

      await expect(loadDbFile(), phase.name).resolves.toEqual(phase.expected);
      expect([...files.keys()].sort(), phase.name).toEqual([...phase.retained].sort());
    }
  });

  it("keeps non-Tauri publication explicitly on the best-effort filesystem path", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    nativeMocks.tauri = false;
    fsMocks.exists.mockResolvedValue(false);

    await expect(saveDbFile(Uint8Array.of(1, 2, 3))).resolves.toBeUndefined();

    expect(nativeMocks.invoke).not.toHaveBeenCalled();
    expect(fsMocks.writeFile).toHaveBeenCalledWith(TEMP_PATH, Uint8Array.of(1, 2, 3), {
      baseDir: "appData",
    });
    expect(fsMocks.rename).toHaveBeenCalledWith(TEMP_PATH, DB_PATH, tauriPaths);
  });

  it("refuses to silently replace an unreadable persisted database", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(async (pathName: string) => pathName === DB_PATH);
    fsMocks.readFile.mockRejectedValue(new Error("permission denied"));

    await expect(loadDbFile()).rejects.toThrow(/refusing to start with an empty replacement/);
  });
});
