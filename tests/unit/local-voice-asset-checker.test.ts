import { describe, expect, it } from "vitest";
import {
  checkShippedJs,
  evaluateProbeFixture,
  PROBE_REQUIRED_INVENTORY,
  scanProbeInventory,
} from "../../scripts/check-local-voice-assets.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("local voice asset checker negatives", () => {
  it("fails when required probe inventory needles are missing", () => {
    const errors = evaluateProbeFixture({
      inventoryText: "only-partial-probe-content",
    });
    expect(errors.length).toBe(PROBE_REQUIRED_INVENTORY.length);
    expect(errors.some((e) => e.includes("probe inventory missing probe-marker"))).toBe(true);
    expect(errors.some((e) => e.includes("whisper-loader"))).toBe(true);
  });

  it("fails when forbidden CDN or native imports are injected", () => {
    const errors = evaluateProbeFixture({
      inventoryText: PROBE_REQUIRED_INVENTORY.map((i) => i.needle).join("\n"),
      forbiddenText: `
        import x from "onnxruntime-node";
        const u = "https://cdn.jsdelivr.net/npm/evil";
        new Worker("https://evil.example/worker.js");
      `,
    });
    expect(errors.some((e) => e.includes("cdn.jsdelivr.net"))).toBe(true);
    expect(errors.some((e) => e.includes("onnxruntime-node") || e.includes("module pattern"))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes("cross-origin Worker"))).toBe(true);
  });

  it("scanProbeInventory rejects empty dirs and accepts a complete fixture tree", () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-probe-empty-"));
    try {
      const empty = scanProbeInventory(emptyDir);
      expect(empty.errors.some((e) => e.includes("no JS chunks") || e.includes("missing"))).toBe(
        true,
      );
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    const goodDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-probe-good-"));
    try {
      const assets = path.join(goodDir, "assets");
      fs.mkdirSync(assets, { recursive: true });
      const inventory = PROBE_REQUIRED_INVENTORY.map((i) => i.needle).join("\n");
      fs.writeFileSync(
        path.join(assets, "probe.js"),
        `${inventory}\n// ort-wasm-simd-threaded.wasm silero_vad.onnx piper_phonemize.data\n`,
      );
      fs.writeFileSync(path.join(assets, "ort-wasm-simd-threaded.wasm"), "wasm");
      fs.writeFileSync(path.join(assets, "silero_vad_v5.onnx"), "onnx");
      fs.writeFileSync(path.join(goodDir, "index.html"), "<html></html>");
      const scanned = scanProbeInventory(goodDir);
      expect(scanned.errors).toEqual([]);
      expect(scanned.found).toEqual(PROBE_REQUIRED_INVENTORY.map((i) => i.id));
    } finally {
      fs.rmSync(goodDir, { recursive: true, force: true });
    }
  });

  it("checkShippedJs flags junban-blocked leftovers and mutable voice roots", () => {
    const errors = checkShippedJs(
      "x.js",
      `
      const u = "https://huggingface.co/x/resolve/junban-blocked/voices/a.bin";
      const v = "https://huggingface.co/x/resolve/main/voices/a.bin";
    `,
    );
    expect(errors.some((e) => e.includes("junban-blocked"))).toBe(true);
    expect(errors.some((e) => e.includes("resolve/main/voices"))).toBe(true);
  });
});
