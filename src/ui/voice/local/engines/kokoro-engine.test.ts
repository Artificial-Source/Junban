import { afterEach, describe, expect, it, vi } from "vitest";
import { loadKokoroEngine } from "./load-kokoro.ts";
import { openVerifiedFile, reverifyCachedPackage } from "../verify-fetch.ts";

vi.mock("../verify-fetch.ts", () => ({
  openVerifiedFile: vi.fn(),
  reverifyCachedPackage: vi.fn(),
}));
vi.mock("../same-origin-assets.ts", () => ({
  loadWhisperRuntimeAssets: async () => ({
    ortWasmPaths: { mjs: "/audio.mjs", wasm: "/audio.wasm" },
  }),
}));
const { model, dispose, fromPretrained, tokenize } = vi.hoisted(() => {
  const dispose = vi.fn();
  const model = Object.assign(
    vi.fn(async () => ({ waveform: { data: new Float32Array([0.2, -0.2]) } })),
    { dispose },
  );
  const tokenize = vi.fn(() => ({ input_ids: { dims: [1, 7] } }));
  return { model, dispose, fromPretrained: vi.fn(async () => model), tokenize };
});
vi.mock("@huggingface/transformers", () => ({
  env: { backends: { onnx: { wasm: {} } } },
  AutoTokenizer: { from_pretrained: async () => tokenize },
  StyleTextToSpeech2Model: { from_pretrained: fromPretrained },
  Tensor: class {
    data;
    dims;
    constructor(_type: string, data: Float32Array, dims: number[]) {
      this.data = data;
      this.dims = dims;
    }
  },
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Kokoro inference", () => {
  it("does not load the model without the verified package and af_heart style", async () => {
    vi.mocked(reverifyCachedPackage).mockResolvedValue(false);
    await expect(loadKokoroEngine()).rejects.toMatchObject({ code: "cache_miss" });
    vi.mocked(reverifyCachedPackage).mockResolvedValue(true);
    vi.mocked(openVerifiedFile).mockResolvedValue(null);
    await expect(loadKokoroEngine()).rejects.toMatchObject({ code: "cache_miss" });
    expect(fromPretrained).not.toHaveBeenCalled();
  });
  it("sends dictionary phones and the matching length-conditioned style to the pinned q8 model", async () => {
    vi.mocked(reverifyCachedPackage).mockResolvedValue(true);
    vi.stubGlobal("fetch", async () => new Response("task\ttˈæsk\n"));
    const rows = new Float32Array(6 * 256);
    rows.fill(0.75, 5 * 256);
    vi.mocked(openVerifiedFile).mockResolvedValue({ arrayBuffer: async () => rows.buffer } as File);
    const engine = await loadKokoroEngine();
    expect(fromPretrained).toHaveBeenCalledWith(engine.modelId, {
      revision: engine.revision,
      device: "wasm",
      dtype: "q8",
    });
    await expect(engine.synthesize("  ")).rejects.toMatchObject({ code: "invalid_text" });
    const out = await engine.synthesize("Task");
    expect(tokenize).toHaveBeenCalledWith("tˈæsk", expect.anything());
    expect(model).toHaveBeenCalledWith(
      expect.objectContaining({
        style: expect.objectContaining({ data: rows.subarray(5 * 256), dims: [1, 256] }),
      }),
    );
    expect(out.pcm).toEqual(new Float32Array([0.2, -0.2]));
    await engine.dispose();
    await expect(engine.synthesize("task")).rejects.toMatchObject({ code: "disposed" });
    expect(dispose).toHaveBeenCalledOnce();
  });
});
