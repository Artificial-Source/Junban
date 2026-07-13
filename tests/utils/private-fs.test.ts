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

  it("announces transaction-owned temporary paths before creating them", () => {
    const root = makeTempDir();
    const file = path.join(root, "tracked.txt");
    fs.writeFileSync(file, "before");
    const announced: string[] = [];

    writePrivateFileSync(file, "after", {
      beforeTemporaryPath: (artifactPath) => {
        expect(fs.existsSync(artifactPath)).toBe(false);
        announced.push(artifactPath);
      },
    });

    expect(announced.length).toBeGreaterThanOrEqual(2);
    expect(announced.some((artifactPath) => artifactPath.includes(".junban-tmp-"))).toBe(true);
    expect(announced.some((artifactPath) => artifactPath.includes(".junban-old-"))).toBe(true);
    expect(announced.every((artifactPath) => !fs.existsSync(artifactPath))).toBe(true);
    expect(fs.readFileSync(file, "utf-8")).toBe("after");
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

      expect(() => repairPrivateFileSync(file)).toThrow(/root or effective uid|effective uid/i);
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

  it.skipIf(
    process.platform === "win32" ||
      typeof process.geteuid !== "function" ||
      process.geteuid() !== 0,
  )("rejects foreign-owned private ancestors even when they are not writable", () => {
    const root = makeTempDir();
    const foreign = path.join(root, "foreign");
    const child = path.join(foreign, "private-child");
    fs.mkdirSync(child, { recursive: true, mode: 0o700 });
    fs.chownSync(foreign, 1, 1);
    fs.chmodSync(foreign, 0o755);

    expect(() => writePrivateFileSync(path.join(child, "secret.txt"), "secret")).toThrow(
      /root or effective uid/i,
    );
    expect(fs.existsSync(path.join(child, "secret.txt"))).toBe(false);
  });

  it.skipIf(
    process.platform === "win32" ||
      typeof process.geteuid !== "function" ||
      process.geteuid() !== 0,
  )("does not trust a sticky writable ancestor owned by another uid", () => {
    const root = makeTempDir();
    const foreign = path.join(root, "foreign-sticky");
    const child = path.join(foreign, "private-child");
    fs.mkdirSync(child, { recursive: true, mode: 0o700 });
    fs.chownSync(foreign, 1, 1);
    fs.chmodSync(foreign, 0o1777);

    expect(() => writePrivateFileSync(path.join(child, "secret.txt"), "secret")).toThrow(
      /root or effective uid/i,
    );
    expect(fs.existsSync(path.join(child, "secret.txt"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "preserves shared file ownership and mode across atomic replacement",
    () => {
      const root = makeTempDir();
      const file = path.join(root, "shared.txt");
      fs.writeFileSync(file, "before", { mode: 0o664 });
      fs.chmodSync(file, 0o2664);
      const before = fs.statSync(file);

      writePrivateFileSync(file, "after", { enforceMode: false });

      const after = fs.statSync(file);
      expect(fs.readFileSync(file, "utf8")).toBe("after");
      expect(after.uid).toBe(before.uid);
      expect(after.gid).toBe(before.gid);
      expect(after.mode & 0o7777).toBe(before.mode & 0o7777);
    },
  );

  it("continues after partial writes until every byte is staged", () => {
    const root = makeTempDir();
    const file = path.join(root, "partial.txt");
    const originalWrite = fs.writeSync;
    let injectPartial = true;
    vi.spyOn(fs, "writeSync").mockImplementation((descriptor, buffer, offset, length, position) => {
      if (injectPartial) {
        injectPartial = false;
        return originalWrite(descriptor, buffer, offset, Math.min(length, 2), position);
      }
      return originalWrite(descriptor, buffer, offset, length, position);
    });

    writePrivateFileSync(file, "complete replacement");
    expect(fs.readFileSync(file, "utf8")).toBe("complete replacement");
  });

  it("keeps existing bytes when closing the staged replacement fails", () => {
    const root = makeTempDir();
    const file = path.join(root, "close-failure.txt");
    fs.writeFileSync(file, "original");
    const originalOpen = fs.openSync;
    const originalClose = fs.closeSync;
    let tempDescriptor: number | undefined;
    let injected = false;
    vi.spyOn(fs, "openSync").mockImplementation((target, flags, mode) => {
      const descriptor = originalOpen(target, flags, mode);
      if (String(target).includes(".junban-tmp-")) tempDescriptor = descriptor;
      return descriptor;
    });
    vi.spyOn(fs, "closeSync").mockImplementation((descriptor) => {
      if (!injected && descriptor === tempDescriptor) {
        injected = true;
        throw Object.assign(new Error("injected close failure"), { code: "EIO" });
      }
      return originalClose(descriptor);
    });

    expect(() => writePrivateFileSync(file, "replacement")).toThrow(/write file/i);
    expect(fs.readFileSync(file, "utf8")).toBe("original");
    expect(fs.readdirSync(root).filter((name) => name.includes(".junban-"))).toEqual([]);
  });

  it("keeps existing bytes and cleans its temp when rename fails", () => {
    const root = makeTempDir();
    const file = path.join(root, "settings.json");
    fs.writeFileSync(file, "original");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
    });

    expect(() => writePrivateFileSync(file, "replacement")).toThrow(/write file/i);
    expect(fs.readFileSync(file, "utf8")).toBe("original");
    expect(fs.readdirSync(root).filter((name) => name.includes(".junban-"))).toEqual([]);
  });

  it("restores original bytes after a Windows-mode copied backup and successful rename", () => {
    const root = makeTempDir();
    const file = path.join(root, "windows-rollback.bin");
    const originalBytes = Buffer.from([0, 1, 2, 3, 255, 128, 64]);
    fs.writeFileSync(file, originalBytes, { mode: 0o664 });
    const originalTimestamp = new Date("2024-01-02T03:04:05.000Z");
    fs.utimesSync(file, originalTimestamp, originalTimestamp);
    const originalMode = mode(file);
    const originalMtime = fs.statSync(file).mtimeMs;
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("hard links unavailable"), { code: "EPERM" });
    });

    const originalRename = fs.renameSync;
    let replacementPublished = false;
    vi.spyOn(fs, "renameSync").mockImplementation((source, destination) => {
      const result = originalRename(source, destination);
      if (String(source).includes(".junban-tmp-")) replacementPublished = true;
      return result;
    });
    const originalLstat = fs.lstatSync;
    let injected = false;
    vi.spyOn(fs, "lstatSync").mockImplementation((target, options) => {
      if (!injected && replacementPublished && path.resolve(String(target)) === file) {
        injected = true;
        throw Object.assign(new Error("injected post-rename validation failure"), { code: "EIO" });
      }
      return originalLstat(target, options as never);
    });

    expect(() =>
      writePrivateFileSync(file, Buffer.from("replacement"), { enforceMode: false }),
    ).toThrow(/write file/i);
    expect(replacementPublished).toBe(true);
    expect(fs.readFileSync(file)).toEqual(originalBytes);
    expect(fs.statSync(file).mtimeMs).toBe(originalMtime);
    if (process.platform !== "win32") expect(mode(file)).toBe(originalMode);
    expect(fs.readdirSync(root).filter((name) => name.includes(".junban-"))).toEqual([]);
  });

  it.each([
    ["linked", false],
    ["copied", true],
  ])("cleans its %s prior-content backup after normal replacement", (_kind, forceCopy) => {
    const root = makeTempDir();
    const file = path.join(root, `cleanup-${_kind}.txt`);
    fs.writeFileSync(file, "original");
    const linkSpy = vi.spyOn(fs, "linkSync");
    if (forceCopy) {
      linkSpy.mockImplementation(() => {
        throw Object.assign(new Error("hard links unavailable"), { code: "EPERM" });
      });
    }

    writePrivateFileSync(file, "replacement");

    expect(fs.readFileSync(file, "utf8")).toBe("replacement");
    expect(linkSpy).toHaveBeenCalled();
    expect(fs.readdirSync(root).filter((name) => name.includes(".junban-"))).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "restores existing bytes when the post-replacement parent directory fsync fails",
    () => {
      const root = makeTempDir();
      const file = path.join(root, "settings.json");
      fs.writeFileSync(file, "original");
      const originalFsync = fs.fsyncSync;
      let directorySyncs = 0;
      vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
        if (fs.fstatSync(descriptor).isDirectory()) {
          directorySyncs += 1;
          if (directorySyncs === 2) {
            throw Object.assign(new Error("injected directory fsync failure"), { code: "EIO" });
          }
        }
        return originalFsync(descriptor);
      });

      expect(() => writePrivateFileSync(file, "replacement")).toThrow(/write file/i);
      expect(directorySyncs).toBeGreaterThanOrEqual(2);
      expect(fs.readFileSync(file, "utf8")).toBe("original");
      expect(fs.readdirSync(root).filter((name) => name.includes(".junban-"))).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "detects a destination symlink race without writing through it",
    () => {
      const root = makeTempDir();
      const file = path.join(root, "private.txt");
      const external = path.join(root, "external.txt");
      fs.writeFileSync(file, "original");
      fs.writeFileSync(external, "external");
      const originalLstat = fs.lstatSync;
      let raced = false;
      vi.spyOn(fs, "lstatSync").mockImplementation((target, options) => {
        if (!raced && String(target).includes(".junban-tmp-")) {
          raced = true;
          fs.rmSync(file);
          fs.symlinkSync(external, file);
        }
        return originalLstat(target, options as never);
      });

      expect(() => writePrivateFileSync(file, "replacement")).toThrow(/changed/i);
      expect(fs.readFileSync(external, "utf8")).toBe("external");
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(fs.readdirSync(root).filter((name) => name.includes(".junban-tmp-"))).toEqual([]);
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
