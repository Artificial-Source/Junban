// Installed only in desktop main/capture on Linux and Windows. Never register
// an OS-global shortcut: Ctrl+Q belongs to the application receiving input.
window.addEventListener(
  "keydown",
  (event) => {
    if (
      !event.isTrusted ||
      event.repeat ||
      event.isComposing ||
      !event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "q"
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void window.__TAURI_INTERNALS__.invoke("desktop_quit");
  },
  true,
);
