/**
 * Build-only deferred local-voice graph probe.
 *
 * This module is intentionally not referenced by product `index.html` or any
 * ordinary startup path. The asset checker builds it as a dedicated Vite entry
 * so every loader, worker, engine package, and same-origin support artifact is
 * forced through the production bundler and scanned. Do not import it from the
 * shipped application shell.
 */

/**
 * Dynamically import every deferred local-voice boundary so Vite emits the
 * complete engine/worker/support inventory into the probe build.
 */
export async function importDeferredVoiceGraph(): Promise<{
  loaders: string[];
  packages: string[];
  workers: string[];
  support: string[];
}> {
  const [
    whisperLoader,
    kokoroLoader,
    piperLoader,
    vadLoader,
    workerHost,
    transformers,
    kokoroJs,
    vadWeb,
    piperTts,
    ortVad,
    ortTransformers,
    worklet,
    silero,
    piperWasm,
    piperData,
  ] = await Promise.all([
    import("./engines/load-whisper.ts"),
    import("./engines/load-kokoro.ts"),
    import("./engines/load-piper.ts"),
    import("./engines/load-vad.ts"),
    import("./worker-host.ts"),
    import("@huggingface/transformers"),
    import("kokoro-js"),
    import("@ricky0123/vad-web"),
    import("@mintplex-labs/piper-tts-web"),
    import("@junban/ort-vad-wasm?url"),
    import("@junban/ort-transformers-wasm?url"),
    import("@ricky0123/vad-web/dist/vad.worklet.bundle.min.js?url"),
    import("@ricky0123/vad-web/dist/silero_vad_v5.onnx?url"),
    import("@diffusionstudio/piper-wasm/build/piper_phonemize.wasm?url"),
    import("@diffusionstudio/piper-wasm/build/piper_phonemize.data?url"),
  ]);

  // Retain worker factory references so Vite keeps the `new Worker(new URL(...))`
  // emission pattern from worker-host.ts in the probe graph.
  const workerFactories = [
    workerHost.createWhisperWorker,
    workerHost.createKokoroWorker,
    workerHost.createPiperWorker,
  ];

  // Distinctive runtime strings the checker can inventory after bundling.
  const loaders = [
    whisperLoader.WHISPER_PACKAGE_ID,
    kokoroLoader.KOKORO_PACKAGE_ID,
    piperLoader.PIPER_PACKAGE_ID,
    "loadVadEngine",
  ];
  const packages = [
    transformers.env?.version ?? "transformers",
    "kokoro-js",
    "vad-web",
    "piper-tts-web",
  ];
  const workers = ["junban-whisper", "junban-kokoro", "junban-piper"];
  const support = [
    String(ortVad.default ?? ortVad),
    String(ortTransformers.default ?? ortTransformers),
    String(worklet.default ?? worklet),
    String(silero.default ?? silero),
    String(piperWasm.default ?? piperWasm),
    String(piperData.default ?? piperData),
    "ort-wasm-simd-threaded",
    "piper_phonemize",
    "silero_vad",
  ];

  // Touch package exports so they cannot be DCE'd out of the probe.
  void kokoroJs.KokoroTTS;
  void vadWeb.MicVAD;
  void piperTts.download;
  void workerFactories.length;
  void whisperLoader.loadWhisperEngine;
  void kokoroLoader.loadKokoroEngine;
  void piperLoader.loadPiperEngine;
  void vadLoader.loadVadEngine;

  return { loaders, packages, workers, support };
}

// Stable marker string embedded for the asset checker inventory.
export const DEFERRED_VOICE_PROBE_MARKER = "junban-deferred-voice-probe-v1";
