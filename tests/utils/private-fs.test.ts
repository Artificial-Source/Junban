import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensurePrivateDirectorySync,
  repairPrivateFileSync,
  repairPrivatePathsSync,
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
  vi.restoreAllMocks();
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

  it.skipIf(process.platform === "win32" || typeof process.geteuid !== "function")(
    "rejects foreign effective-user ownership before chmod",
    () => {
      const root = makeTempDir();
      const file = path.join(root, "foreign.txt");
      fs.writeFileSync(file, "keep", { mode: 0o644 });
      const realEffectiveUid = process.geteuid!();
      const chmodSpy = vi.spyOn(fs, "fchmodSync");
      vi.spyOn(process, "geteuid").mockReturnValue(realEffectiveUid + 1);

      expect(() => repairPrivateFileSync(file)).toThrow(/effective uid/i);
      expect(chmodSpy).not.toHaveBeenCalled();
      expect(mode(file)).toBe(0o644);
      expect(fs.readFileSync(file, "utf8")).toBe("keep");
    },
  );

  it.skipIf(process.platform === "win32")("preflights every path before changing any mode", () => {
    const root = makeTempDir();
    const directory = path.join(root, "vault");
    const file = path.join(directory, "task.md");
    const external = path.join(root, "external.md");
    const unsafe = path.join(directory, "settings.yaml");
    fs.mkdirSync(directory, { mode: 0o755 });
    fs.writeFileSync(file, "keep", { mode: 0o644 });
    fs.writeFileSync(external, "external", { mode: 0o644 });
    fs.symlinkSync(external, unsafe);

    expect(() =>
      repairPrivatePathsSync([
        { path: directory, type: "directory" },
        { path: file, type: "file" },
        { path: unsafe, type: "file" },
      ]),
    ).toThrow(/symbolic link/i);

    expect(mode(directory)).toBe(0o755);
    expect(mode(file)).toBe(0o644);
    expect(mode(external)).toBe(0o644);
  });

  it.skipIf(process.platform === "win32")("restores earlier modes when a later chmod fails", () => {
    const root = makeTempDir();
    const first = path.join(root, "first.txt");
    const second = path.join(root, "second.txt");
    fs.writeFileSync(first, "first", { mode: 0o644 });
    fs.writeFileSync(second, "second", { mode: 0o644 });
    const originalChmod = fs.fchmodSync;
    let chmodCalls = 0;
    vi.spyOn(fs, "fchmodSync").mockImplementation((descriptor, requestedMode) => {
      chmodCalls += 1;
      if (chmodCalls === 2) throw new Error("injected chmod failure");
      return originalChmod(descriptor, requestedMode);
    });

    let failure: unknown;
    try {
      repairPrivatePathsSync([
        { path: first, type: "file" },
        { path: second, type: "file" },
      ]);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      cause: expect.objectContaining({ message: "injected chmod failure" }),
    });

    expect(mode(first)).toBe(0o644);
    expect(mode(second)).toBe(0o644);
  });

  it.skipIf(process.platform === "win32")(
    "rejects intermediate symlinks before creating or writing through them",
    () => {
      const root = makeTempDir();
      const external = path.join(root, "external");
      const linkedParent = path.join(root, "linked-parent");
      fs.mkdirSync(external, { mode: 0o700 });
      fs.symlinkSync(external, linkedParent, "dir");

      expect(() =>
        writePrivateFileSync(path.join(linkedParent, "nested", "secret.txt"), "secret"),
      ).toThrow(/ancestor|real directory/i);
      expect(fs.existsSync(path.join(external, "nested", "secret.txt"))).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects non-sticky group/other-writable ancestors",
    () => {
      const root = makeTempDir();
      const writableAncestor = path.join(root, "writable");
      const privateChild = path.join(writableAncestor, "private-child");
      fs.mkdirSync(privateChild, { recursive: true, mode: 0o700 });
      fs.chmodSync(writableAncestor, 0o777);

      expect(() => writePrivateFileSync(path.join(privateChild, "secret.txt"), "secret")).toThrow(
        /group\/other-writable.*sticky/i,
      );
      expect(fs.existsSync(path.join(privateChild, "secret.txt"))).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "allows a private child beneath a legitimate sticky temporary parent",
    () => {
      const root = makeTempDir();
      const privateChild = path.join(root, "private-child");
      fs.mkdirSync(privateChild, { mode: 0o700 });
      fs.chmodSync(root, 0o1777);

      const file = path.join(privateChild, "secret.txt");
      writePrivateFileSync(file, "secret");
      expect(fs.readFileSync(file, "utf-8")).toBe("secret");
      expect(mode(privateChild)).toBe(0o700);
      expect(mode(file)).toBe(0o600);
    },
  );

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
