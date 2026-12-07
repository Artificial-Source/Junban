/** Browser-only Kokoro inference; model, tokenizer and style come only from verified OPFS. */
import { getLocalVoicePackage } from "../manifest.ts";
import { LocalVoiceClientError, validatePcmAudioOut, validateSynthesisText } from "../protocol.ts";
import { loadWhisperRuntimeAssets } from "../same-origin-assets.ts";
import { reverifyCachedPackage, openVerifiedFile } from "../verify-fetch.ts";
import { configureVerifiedTransformers } from "./configure-transformers.ts";
import { dictionaryLookup, speakEnglish } from "./english.ts";
import dictionaryUrl from "./cmudict-en-us.txt?url";

export const KOKORO_PACKAGE_ID = "kokoro-82m-v1-q8";
export const KOKORO_VOICE_ID = "af_heart";
const SAMPLE_RATE = 24_000;
const STYLE_WIDTH = 256;

export async function loadKokoroEngine({ signal }: { signal?: AbortSignal } = {}) {
  if (signal?.aborted) throw new LocalVoiceClientError("aborted");
  const pkg = getLocalVoicePackage(KOKORO_PACKAGE_ID);
  if (!(await reverifyCachedPackage(pkg.id))) throw new LocalVoiceClientError("cache_miss");
  const seed = await openVerifiedFile(pkg.id, "voices/af_heart.bin");
  if (!seed) throw new LocalVoiceClientError("cache_miss");
  const [styles, assets, runtime, dictionary] = await Promise.all([
    seed.arrayBuffer().then((buffer) => new Float32Array(buffer)),
    loadWhisperRuntimeAssets(),
    import("@huggingface/transformers"),
    fetch(dictionaryUrl, { mode: "same-origin", redirect: "error", signal }).then((response) => {
      if (!response.ok) throw new LocalVoiceClientError("load_failed");
      return response.text();
    }),
  ]);
  if (signal?.aborted) throw new LocalVoiceClientError("aborted");
  configureVerifiedTransformers(runtime.env, pkg.id, assets.ortWasmPaths);
  const { StyleTextToSpeech2Model, AutoTokenizer, Tensor } = runtime;
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(pkg.repo, { revision: pkg.revision }),
    StyleTextToSpeech2Model.from_pretrained(pkg.repo, {
      revision: pkg.revision,
      dtype: "q8",
      device: "wasm",
    }),
  ]).catch(() => {
    throw new LocalVoiceClientError("load_failed");
  });
  const speed = new Tensor("float32", [1], [1]);
  const lookup = (word: string) => dictionaryLookup(dictionary, word);
  let disposed = false;
  return {
    packageId: pkg.id,
    modelId: pkg.repo,
    revision: pkg.revision,
    voiceId: KOKORO_VOICE_ID,
    async synthesize(text: string) {
      if (disposed) throw new LocalVoiceClientError("disposed");
      const validated = validateSynthesisText(text);
      if (!validated.ok) throw new LocalVoiceClientError(validated.code);
      const phones = speakEnglish(validated.text, lookup);
      if (!phones) throw new LocalVoiceClientError("invalid_text");
      const { input_ids } = tokenizer(phones, { truncation: true, max_length: 512 });
      // Model contract: one 256-float style row per length, excluding both boundary tokens.
      const row = Math.min(input_ids.dims[1] - 2, styles.length / STYLE_WIDTH - 1);
      const style = new Tensor(
        "float32",
        styles.subarray(row * STYLE_WIDTH, (row + 1) * STYLE_WIDTH),
        [1, STYLE_WIDTH],
      );
      const { waveform } = await model({ input_ids, style, speed }).catch(() => {
        throw new LocalVoiceClientError("infer_failed");
      });
      const out = validatePcmAudioOut(waveform.data, SAMPLE_RATE, 1);
      if (!out.ok) throw new LocalVoiceClientError(out.code);
      return {
        pcm: new Float32Array(out.buffer),
        sampleRate: SAMPLE_RATE,
        channels: 1,
        transferable: out.buffer,
      };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await model.dispose();
    },
  };
}
