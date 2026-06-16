import { beforeEach, describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
  exists: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "appData" },
  exists: fsMocks.exists,
  readFile: fsMocks.readFile,
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  remove: vi.fn(),
  rename: vi.fn(),
}));

vi.mock("../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));

describe("Tauri database persistence", () => {
  beforeEach(() => {
    fsMocks.exists.mockReset();
    fsMocks.readFile.mockReset();
  });

  it("checks the database file directly instead of probing the bare app data directory", async () => {
    const { loadDbFile } = await import("../../src/db/persistence.js");

    fsMocks.exists.mockResolvedValue(false);

    await expect(loadDbFile()).resolves.toBeNull();

    expect(fsMocks.exists).toHaveBeenCalledTimes(1);
    expect(fsMocks.exists).toHaveBeenCalledWith("ASF Junban/junban.db", {
      baseDir: "appData",
    });
    expect(fsMocks.exists).not.toHaveBeenCalledWith("ASF Junban", expect.anything());
    expect(fsMocks.readFile).not.toHaveBeenCalled();
  });
});
