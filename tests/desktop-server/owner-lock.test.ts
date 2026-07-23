import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  acquireDesktopOwnerLock,
  DESKTOP_OWNER_LOCK_ENV,
} from "../../src/desktop-server/owner-lock.js";

async function fixture(): Promise<{ root: string; lockPath: string }> {
  const root = await mkdtemp(path.join(homedir(), ".junban-owner-lock-test-"));
  return { root, lockPath: path.join(root, "desktop-owner.lock") };
}

function source(lockPath: string): NodeJS.ProcessEnv {
  return { [DESKTOP_OWNER_LOCK_ENV]: lockPath };
}

describe("desktop sidecar owner lock", () => {
  it("allows one guard owner and releases durably for a later owner", async () => {
    const { root, lockPath } = await fixture();
    try {
      const first = await acquireDesktopOwnerLock(source(lockPath), "1.0.19");
      expect(first).not.toBeNull();
      await expect(acquireDesktopOwnerLock(source(lockPath), "1.0.19")).rejects.toThrow(
        "DESKTOP_OWNER_ACTIVE",
      );
      expect(await readFile(lockPath, "utf8")).not.toContain("token");
      await first?.release();
      const second = await acquireDesktopOwnerLock(source(lockPath), "1.0.19");
      await second?.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reclaims a stale marker containing a reused live PID after acquiring the SQLite guard", async () => {
    const { root, lockPath } = await fixture();
    try {
      await writeFile(
        lockPath,
        `${JSON.stringify({
          format: "junban-desktop-owner",
          version: 1,
          pid: process.pid,
          buildVersion: "1.0.18",
        })}\n`,
        { mode: 0o600 },
      );
      const owner = await acquireDesktopOwnerLock(source(lockPath), "1.0.19");
      expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({
        pid: process.pid,
        buildVersion: "1.0.19",
      });
      await owner?.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["", "{partial"])(
    "reclaims bounded empty or partial diagnostic marker bytes (%j)",
    async (contents) => {
      const { root, lockPath } = await fixture();
      try {
        await writeFile(lockPath, contents, { mode: 0o600 });
        const owner = await acquireDesktopOwnerLock(source(lockPath), "1.0.19");
        expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({
          format: "junban-desktop-owner",
          version: 1,
          buildVersion: "1.0.19",
        });
        await owner?.release();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("reclaims bounded atomic-publication crash residue before publishing one marker", async () => {
    const { root, lockPath } = await fixture();
    try {
      await writeFile(`${lockPath}.tmp`, "{incomplete", { mode: 0o600 });
      const owner = await acquireDesktopOwnerLock(source(lockPath), "1.0.19");
      expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({
        format: "junban-desktop-owner",
      });
      await expect(readFile(`${lockPath}.tmp`)).rejects.toMatchObject({ code: "ENOENT" });
      await owner?.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["directory", "oversized", "symlink", "temporary-directory"])(
    "fails closed for an unsafe stale diagnostic %s",
    async (kind) => {
      const { root, lockPath } = await fixture();
      try {
        if (kind === "directory") await mkdir(lockPath);
        else if (kind === "oversized") await writeFile(lockPath, "x".repeat(1_025));
        else if (kind === "temporary-directory") await mkdir(`${lockPath}.tmp`);
        else await symlink(path.join(root, "missing-target"), lockPath);
        await expect(acquireDesktopOwnerLock(source(lockPath), "1.0.19")).rejects.toThrow(
          "DESKTOP_OWNER_LOCK_INVALID",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
