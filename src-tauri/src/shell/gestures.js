// Installed at document start in the main frame only. Webview callbacks do
// not identify the requesting frame or whether a download followed a click.
(() => {
  if (window !== window.top || location.origin !== __ORIGIN__ || location.pathname !== "/") return;
  const send = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
  const report = (action, link = null) =>
    send("desktop_trusted_gesture", { proof: __PROOF__, action, link }).catch(() => {});
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      for (const action of ["download", "voice", "copy-token", "rotate-token", "install-update"]) {
        if (event.target.closest(`[data-desktop-${action}]`)) {
          void report(action);
          return;
        }
      }
      const a = event.target.closest("a[href]");
      // This read-only local document opens in the browser, not the privileged webview.
      if (
        a &&
        !a.hasAttribute("download") &&
        (a.origin !== location.origin || a.href === `${location.origin}/licenses/THIRD-PARTY.txt`)
      ) {
        event.preventDefault();
        void report("link", a.href);
      }
    },
    true,
  );
  // Some engines remember a microphone grant without re-invoking the native
  // permission callback. Gate each stream on the same live Rust voice session.
  const media = navigator.mediaDevices;
  if (!media) return;
  const proto = Object.getPrototypeOf(media);
  const request = proto.getUserMedia;
  if (!request) return;
  const tracks = new Set();
  let session = 0;
  const stop = () => {
    session++;
    for (const track of tracks) track.stop();
    tracks.clear();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
  });
  window.addEventListener("pagehide", stop);
  window.addEventListener("junban:voice-stopped", stop);
  Object.defineProperty(proto, "getUserMedia", {
    value: async function (constraints) {
      if (document.hidden || !constraints?.audio || constraints.video)
        throw new DOMException("Voice input is unavailable", "NotAllowedError");
      const started = session;
      await send("desktop_admit_microphone");
      const stream = await request.call(this, constraints);
      try {
        await send("desktop_admit_microphone");
        if (started !== session)
          throw new DOMException("Voice input has stopped", "NotAllowedError");
      } catch (error) {
        for (const track of stream.getTracks()) track.stop();
        throw error;
      }
      for (const track of stream.getTracks()) {
        tracks.add(track);
        track.addEventListener("ended", () => tracks.delete(track), { once: true });
      }
      return stream;
    },
    configurable: false,
    writable: false,
  });
})();
