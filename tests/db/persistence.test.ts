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

    expect(fsMocks.exists).toHaveBeenCalledWith("ASF Junban/junban.db", {
      baseDir: "appData",
    });
    expect(fsMocks.exists).not.toHaveBeenCalledWith("ASF Junban", expect.anything());
    expect(fsMocks.readFile).not.toHaveBeenCalled();
  });

  it("recovers a completed tmp write when the final database is missing", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const data = new Uint8Array([1, 2, 3]);

    fsMocks.exists.mockImplementation(async (pathName: string) => {
      if (pathName === "ASF Junban/junban.db") return false;
      if (pathName === "ASF Junban/junban.db.tmp") return true;
      return false;
    });
    fsMocks.readFile.mockResolvedValue(data);

    await expect(loadDbFile()).resolves.toBe(data);

    expect(fsMocks.rename).toHaveBeenCalledWith(
      "ASF Junban/junban.db.tmp",
      "ASF Junban/junban.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
    expect(fsMocks.readFile).toHaveBeenCalledWith("ASF Junban/junban.db.tmp", {
      baseDir: "appData",
    });
  });

  it("recovers the backup when both final and tmp files are missing", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const data = new Uint8Array([4, 5, 6]);

    fsMocks.exists.mockImplementation(async (pathName: string) => {
      if (pathName === "ASF Junban/junban.db") return false;
      if (pathName === "ASF Junban/junban.db.tmp") return false;
      if (pathName === "ASF Junban/junban.db.bak") return true;
      return false;
    });
    fsMocks.readFile.mockResolvedValue(data);

    await expect(loadDbFile()).resolves.toBe(data);

    expect(fsMocks.rename).toHaveBeenCalledWith(
      "ASF Junban/junban.db.bak",
      "ASF Junban/junban.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
  });

  it("falls back to a valid backup when the final database fails integrity validation", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const corrupt = new Uint8Array([0]);
    const backup = new Uint8Array([1]);

    fsMocks.exists.mockImplementation(async (pathName: string) => {
      if (pathName === "ASF Junban/junban.db") return true;
      if (pathName === "ASF Junban/junban.db.tmp") return false;
      if (pathName === "ASF Junban/junban.db.bak") return true;
      return false;
    });
    fsMocks.readFile.mockImplementation(async (pathName: string) => {
      if (pathName === "ASF Junban/junban.db") return corrupt;
      if (pathName === "ASF Junban/junban.db.bak") return backup;
      throw new Error(`unexpected read: ${pathName}`);
    });
    fsMocks.createWebDb.mockImplementation(async (data: Uint8Array) => {
      if (data === corrupt) throw new Error("integrity_check failed");
      return { sqlite: { close: vi.fn() } };
    });

    await expect(loadDbFile()).resolves.toBe(backup);

    expect(fsMocks.rename).toHaveBeenCalledWith(
      "ASF Junban/junban.db",
      "ASF Junban/junban.db.corrupt",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
    expect(fsMocks.rename).toHaveBeenCalledWith(
      "ASF Junban/junban.db.bak",
      "ASF Junban/junban.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
  });

  it("recovers a corrupt final database from the retained migration backup", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");
    const corrupt = new Uint8Array([0]);
    const migrationBackup = new Uint8Array([9, 8, 7]);

    fsMocks.exists.mockImplementation(async (pathName: string) =>
      ["ASF Junban/junban.db", "ASF Junban/backups/junban.db.pre-migration.db"].includes(pathName),
    );
    fsMocks.readFile.mockImplementation(async (pathName: string) =>
      pathName === "ASF Junban/junban.db" ? corrupt : migrationBackup,
    );
    fsMocks.createWebDb.mockImplementation(async (data: Uint8Array) => {
      if (data === corrupt) throw new Error("injected corruption");
      return { sqlite: { close: vi.fn() } };
    });

    await expect(loadDbFile()).resolves.toBe(migrationBackup);
    expect(fsMocks.writeFile).toHaveBeenCalledWith("ASF Junban/junban.db.tmp", migrationBackup, {
      baseDir: "appData",
    });
    expect(fsMocks.rename).toHaveBeenCalledWith(
      "ASF Junban/junban.db.tmp",
      "ASF Junban/junban.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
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
      async (pathName: string) => pathName === "ASF Junban/backups/junban.db.pre-migration.db",
    );
    fsMocks.rename
      .mockResolvedValueOnce(undefined) // retained -> previous
      .mockRejectedValueOnce(new Error("injected migration-backup promotion failure"))
      .mockResolvedValueOnce(undefined); // previous -> retained

    await expect(saveDbMigrationBackup(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /migrations were not started/i,
    );
    expect(fsMocks.rename).toHaveBeenNthCalledWith(
      3,
      "ASF Junban/backups/junban.db.pre-migration.db.previous",
      "ASF Junban/backups/junban.db.pre-migration.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
  });

  it("restores the backup when temp promotion fails", async () => {
    const { saveDbFile } = await import("../../src/db/persistence.js");
    const promotionError = new Error("rename interrupted");

    fsMocks.exists.mockResolvedValue(true);
    fsMocks.rename
      .mockResolvedValueOnce(undefined) // final -> backup
      .mockRejectedValueOnce(promotionError) // temp -> final
      .mockResolvedValueOnce(undefined); // backup -> final rollback

    await expect(saveDbFile(new Uint8Array([7, 8, 9]))).rejects.toThrow("rename interrupted");

    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      "ASF Junban/junban.db.tmp",
      new Uint8Array([7, 8, 9]),
      { baseDir: "appData" },
    );
    expect(fsMocks.rename).toHaveBeenNthCalledWith(
      3,
      "ASF Junban/junban.db.bak",
      "ASF Junban/junban.db",
      {
        oldPathBaseDir: "appData",
        newPathBaseDir: "appData",
      },
    );
  });

  it("refuses to silently replace an unreadable persisted database", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");

    fsMocks.exists.mockImplementation(
      async (pathName: string) => pathName === "ASF Junban/junban.db",
    );
    fsMocks.readFile.mockRejectedValue(new Error("permission denied"));

    await expect(loadDbFile()).rejects.toThrow(/refusing to start with an empty replacement/);
  });
});
