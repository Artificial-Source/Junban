import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAllLocalEngineStatuses,
  getLocalEngineStatus,
  removeLocalEnginePackage,
} from "./engine-status.ts";
import { installMemoryOpfs } from "./opfs-mock.ts";

describe("local engine status/remove", () => {
  beforeEach(() => {
    installMemoryOpfs();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports not installed when OPFS is empty", async () => {
    const status = await getLocalEngineStatus("whisper");
    expect(status.engine).toBe("whisper");
    expect(status.installed).toBe(false);
    expect(status.verified).toBe(false);
    expect(status.files.every((f) => !f.present)).toBe(true);
    expect(status.repo).toContain("whisper");
    expect(status.totalBytes).toBeGreaterThan(0);
    expect(status.license.length).toBeGreaterThan(0);
    expect(status.revision.length).toBeGreaterThan(0);

    const all = await getAllLocalEngineStatuses();
    expect(all.map((s) => s.engine).sort()).toEqual(["kokoro", "whisper"]);
  });
});
