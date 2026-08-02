/**
 * Build-only entry for the deferred local-voice probe.
 * Not linked from product index.html.
 */
import {
  DEFERRED_VOICE_PROBE_MARKER,
  importDeferredVoiceGraph,
} from "../../src/ui/voice/local/deferred-voice-probe.ts";

// Embed the inventory marker as a real runtime string (prevents DCE).
const markerEl = document.createElement("meta");
markerEl.name = "junban-deferred-voice-probe";
markerEl.content = DEFERRED_VOICE_PROBE_MARKER;
document.head.appendChild(markerEl);

// Keep worker URL patterns in the static graph alongside worker-host factories.
void new URL("../../src/ui/voice/local/workers/whisper.worker.ts", import.meta.url);
void new URL("../../src/ui/voice/local/workers/kokoro.worker.ts", import.meta.url);
void new URL("../../src/ui/voice/local/workers/piper.worker.ts", import.meta.url);

void importDeferredVoiceGraph().then((graph) => {
  (globalThis as { __junbanDeferredVoiceProbe?: unknown }).__junbanDeferredVoiceProbe = {
    marker: DEFERRED_VOICE_PROBE_MARKER,
    graph,
  };
});
