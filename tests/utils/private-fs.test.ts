import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensurePrivateDirectorySync,
  repairPrivateFileSync,
  writePrivateFileSync,
} from "../../src/utils/private-fs.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-private-fs-"));
  tempDirs.push(directory);
  return directory;
}

function mode(targetPath: string): number {
  return fs.statSync(targetPath).mode & 0o777;
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("private filesystem helper", () => {
  it("creates sensitive directories and files privately under umask 022", () => {
    const root = makeTempDir();
    const directory = path.join(root, "new", "private");
    const file = path.join(directory, "data.json");
    const oldUmask = process.umask(0o022);
    try {
      ensurePrivateDirectorySync(directory);
      writePrivateFileSync(file, "secret", { encoding: "utf8" });
    } finally {
      process.umask(oldUmask);
    }

    expect(fs.readFileSync(file, "utf8")).toBe("secret");
    if (process.platform !== "win32") {
      expect(mode(directory)).toBe(0o700);
      expect(mode(file)).toBe(0o600);
    }
  });

  it("repairs existing owned paths without replacing their data", () => {
    const root = makeTempDir();
    const directory = path.join(root, "existing");
    const file = path.join(directory, "data.json");
    fs.mkdirSync(directory, { mode: 0o755 });
    fs.writeFileSync(file, "keep", { mode: 0o644 });

    ensurePrivateDirectorySync(directory);
    expect(repairPrivateFileSync(file)).toBe(true);

    expect(fs.readFileSync(file, "utf8")).toBe("keep");
    if (process.platform !== "win32") {
      expect(mode(directory)).toBe(0o700);
      expect(mode(file)).toBe(0o600);
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects symlinks without changing their external targets",
    () => {
      const root = makeTempDir();
      const externalFile = path.join(root, "external.txt");
      const fileLink = path.join(root, "private.txt");
      const externalDirectory = path.join(root, "external-dir");
      const directoryLink = path.join(root, "private-dir");
      fs.writeFileSync(externalFile, "external", { mode: 0o644 });
      fs.mkdirSync(externalDirectory, { mode: 0o755 });
      fs.symlinkSync(externalFile, fileLink);
      fs.symlinkSync(externalDirectory, directoryLink, "dir");

      expect(() => repairPrivateFileSync(fileLink)).toThrow(/symbolic link/i);
      expect(() => writePrivateFileSync(fileLink, "overwrite")).toThrow(/symbolic link/i);
      expect(() => ensurePrivateDirectorySync(directoryLink)).toThrow(/symbolic link/i);
      expect(fs.readFileSync(externalFile, "utf8")).toBe("external");
      expect(mode(externalFile)).toBe(0o644);
      expect(mode(externalDirectory)).toBe(0o755);
    },
  );
});
