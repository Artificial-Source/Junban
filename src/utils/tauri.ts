/**
 * Detect whether the app is running inside a Tauri WebView.
 */
export function isTauri(): boolean {
  if (typeof window === "undefined") return false;

  const runtime = globalThis as typeof globalThis & {
    isTauri?: unknown;
    __TAURI__?: unknown;
    __TAURI_INTERNALS__?: unknown;
  };

  return Boolean(runtime.isTauri) || "__TAURI__" in runtime || "__TAURI_INTERNALS__" in runtime;
}
