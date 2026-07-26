import fs from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  directoryFsyncSupported,
  fileFsyncOpenFlag,
  fileFsyncOpenFlags,
} from "../../src/utils/fsync-policy.js";

function functionBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`(?:async )?function ${name}\\([^)]*\\)[^{]*\\{([\\s\\S]*?)\\n\\}`),
  );
  if (!match) throw new Error(`Could not find ${name}`);
  return match[1];
}

describe("Node fsync platform policy", () => {
  it("supports directory fsync only outside Windows", () => {
    expect(directoryFsyncSupported("win32")).toBe(false);
    expect(directoryFsyncSupported("linux")).toBe(true);
    expect(directoryFsyncSupported("darwin")).toBe(true);
  });

  it("uses writable Windows file handles without changing POSIX read-only handles", () => {
    expect(fileFsyncOpenFlag("win32")).toBe("r+");
    expect(fileFsyncOpenFlag("linux")).toBe("r");
    expect(fileFsyncOpenFlag("darwin")).toBe("r");
  });

  it("uses safe numeric sync flags without truncate or create semantics", () => {
    const windowsFlags = fileFsyncOpenFlags("win32");
    const posixFlags = fileFsyncOpenFlags("linux");

    expect(windowsFlags).toBe(fs.constants.O_RDWR);
    expect(windowsFlags & fs.constants.O_CREAT).toBe(0);
    expect(windowsFlags & fs.constants.O_TRUNC).toBe(0);
    expect(posixFlags).toBe(fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    expect(posixFlags & fs.constants.O_RDWR).toBe(0);
    expect(fileFsyncOpenFlags("darwin")).toBe(posixFlags);
  });

  it("keeps every affected durability caller on the shared policy", async () => {
    const root = process.cwd();
    const migration = await readFile(path.join(root, "src/db/migration-backup.ts"), "utf8");
    const recovery = await readFile(
      path.join(root, "src/desktop-server/explicit-recovery.ts"),
      "utf8",
    );
    const authority = await readFile(
      path.join(root, "src/desktop-server/storage-authority.ts"),
      "utf8",
    );
    const markdownMigration = await readFile(
      path.join(root, "src/storage/markdown-to-sqlite-migration.ts"),
      "utf8",
    );
    const markdownRecovery = await readFile(
      path.join(root, "src/storage/markdown/recovery.ts"),
      "utf8",
    );

    expect(migration).toContain(
      'import { directoryFsyncSupported } from "../utils/fsync-policy.js";',
    );
    expect(functionBody(migration, "syncLiveConnectionLeaseDirectory")).toContain(
      "if (!directoryFsyncSupported()) return;",
    );
    expect(functionBody(migration, "syncRestoreDirectory")).toContain(
      "if (!directoryFsyncSupported()) return;",
    );
    expect(functionBody(migration, "isUnsupportedDirectorySync")).not.toContain("EPERM");

    for (const source of [recovery, authority]) {
      expect(source).toMatch(
        /import \{ directoryFsyncSupported, fileFsyncOpenFlag \} from "\.\.\/utils\/fsync-policy\.js";/,
      );
      const directorySync = functionBody(source, "syncDirectory");
      const fileSync = functionBody(source, "syncFile");
      expect(directorySync).toContain("if (!directoryFsyncSupported()) return;");
      expect(directorySync).not.toContain("process.platform");
      expect(fileSync).toContain("open(filePath, fileFsyncOpenFlag())");
      expect(fileSync).not.toContain("process.platform");
      expect(fileSync).not.toContain('open(filePath, "r")');
    }

    expect(markdownMigration).toContain(
      'import { fileFsyncOpenFlags } from "../utils/fsync-policy.js";',
    );
    const databaseSync = functionBody(markdownMigration, "fsyncPrivateDatabase");
    expect(databaseSync).toContain("fs.openSync(databasePath, fileFsyncOpenFlags())");
    expect(databaseSync).not.toContain("fs.constants.O_RDONLY");

    expect(markdownRecovery).toContain(
      'import { fileFsyncOpenFlags } from "../../utils/fsync-policy.js";',
    );
    const regularFileSync = functionBody(markdownRecovery, "syncRegularFile");
    expect(regularFileSync).toContain("fs.openSync(targetPath, fileFsyncOpenFlags())");
    expect(regularFileSync).not.toContain("fs.constants.O_RDONLY");
  });
});
