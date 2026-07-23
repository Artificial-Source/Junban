import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

describe("desktop sidecar owner lock", () => {
  it("allows one owner and releases durably for a later owner", async () => {
    const { root, lockPath } = await fixture();
    try {
      const source = { [DESKTOP_OWNER_LOCK_ENV]: lockPath };
      const first = await acquireDesktopOwnerLock(source, "1.0.19");
      expect(first).not.toBeNull();
      await expect(acquireDesktopOwnerLock(source, "1.0.19")).rejects.toThrow(
        "DESKTOP_OWNER_ACTIVE",
      );
      expect(await readFile(lockPath, "utf8")).not.toContain("token");
      await first?.release();
      const second = await acquireDesktopOwnerLock(source, "1.0.19");
      await second?.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed for a malformed stale marker", async () => {
    const { root, lockPath } = await fixture();
    try {
      await writeFile(lockPath, "{bad json", { mode: 0o600 });
      await expect(
        acquireDesktopOwnerLock({ [DESKTOP_OWNER_LOCK_ENV]: lockPath }, "1.0.19"),
      ).rejects.toThrow("DESKTOP_OWNER_LOCK_INVALID");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
