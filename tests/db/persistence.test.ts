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

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "appData" },
  exists: fsMocks.exists,
  readFile: fsMocks.readFile,
  writeFile: fsMocks.writeFile,
  mkdir: fsMocks.mkdir,
  remove: fsMocks.remove,
  rename: fsMocks.rename,
}));

vi.mock("../../src/utils/tauri.js", () => ({
  isTauri: () => true,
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

  it("refuses to silently replace an unreadable persisted database", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    fsMocks.exists.mockImplementation(async (pathName: string) => pathName === DB_PATH);
    fsMocks.readFile.mockRejectedValue(new Error("permission denied"));

    await expect(loadDbFile()).rejects.toThrow(/refusing to start with an empty replacement/);
  });
});
