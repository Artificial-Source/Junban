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
  });
  it("reclaims retired voice data once without touching current models or unrelated files", async () => {
    const root = await navigator.storage.getDirectory();
    const models = await root.getDirectoryHandle("junban-local-voice", { create: true });
    const piper = await root.getDirectoryHandle("piper", { create: true });
    const retiredId = "piper-en_US-ljspeech-medium";
    await models.getDirectoryHandle(retiredId, { create: true });
    const kokoro = await models.getDirectoryHandle("kokoro-82m-v1-q8", { create: true });
    await kokoro.getFileHandle("voices__af_heart.bin", { create: true });
    const seeds = ["en_US-ljspeech-medium.onnx", "en_US-ljspeech-medium.onnx.json", "MODEL_CARD"];
    for (const name of [...seeds, "other-voice.onnx"]) {
      await piper.getFileHandle(name, { create: true });
    }
    const caches = new Set(["kokoro-voices", "other-cache"]);
    const removeCache = vi.fn(async (key: string) => caches.delete(key));
    vi.stubGlobal("caches", { delete: removeCache });

    const statuses = await getAllLocalEngineStatuses();
    expect(statuses.map((s) => s.engine).sort()).toEqual(["kokoro", "whisper"]);
    await expect(models.getDirectoryHandle(retiredId)).rejects.toThrow();
    for (const name of seeds) await expect(piper.getFileHandle(name)).rejects.toThrow();
    expect(caches).toEqual(new Set(["other-cache"]));
    await getAllLocalEngineStatuses();
    expect(removeCache).toHaveBeenCalledExactlyOnceWith("kokoro-voices");
    const current = await models.getDirectoryHandle("kokoro-82m-v1-q8");
    expect((await current.getFileHandle("voices__af_heart.bin")).kind).toBe("file");
    const remaining = await root.getDirectoryHandle("piper");
    expect((await remaining.getFileHandle("other-voice.onnx")).kind).toBe("file");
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
