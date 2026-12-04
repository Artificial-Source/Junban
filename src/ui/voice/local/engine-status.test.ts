import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAllLocalEngineStatuses,
  getLocalEngineStatus,
  removeLocalEnginePackage,
} from "./engine-status.ts";
import {
  appendPartialChunk,
  beginPartialWrite,
  commitPartialWrite,
  openVerifiedFile,
} from "./opfs-store.ts";
import { sha256Hex } from "./verify-fetch.ts";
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
  it("reclaims only the chosen model's files", async () => {
    const bytes = new TextEncoder().encode("stored model configuration");
    for (const id of ["whisper-tiny.en-q4", "kokoro-82m-v1-q8"]) {
      const write = await beginPartialWrite(
        id,
        "config.json",
        bytes.length,
        await sha256Hex(bytes),
      );
      await appendPartialChunk(write, bytes);
      await commitPartialWrite(write);
    }
    await removeLocalEnginePackage("kokoro-82m-v1-q8");
    expect(await openVerifiedFile("kokoro-82m-v1-q8", "config.json")).toBeNull();
    expect((await openVerifiedFile("whisper-tiny.en-q4", "config.json"))?.size).toBe(bytes.length);
  });
});
