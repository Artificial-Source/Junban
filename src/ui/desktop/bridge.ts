// Keep native commands separate from workspace data, which travels over HTTP even on desktop.

import type { CaptureShortcutDto } from "../api/types";

export type DesktopStatus = {
  database_path: string;
  port: number;
  platform: "linux" | "windows" | "macos";
  autostart: boolean | null;
  autostart_error: string | null;
  shortcut_available: boolean;
  shortcut_registered: boolean;
  shortcut_reason: string | null;
  plugin_warning: string | null;
  update_configured: boolean;
};

export type DesktopUpdate = { version: string; notes: string | null };

type DesktopWindowAction =
  | "state"
  | "minimize"
  | "toggleMaximize"
  | "close"
  | "quit"
  | "drag"
  | "resizeNorth"
  | "resizeNorthEast"
  | "resizeEast"
  | "resizeSouthEast"
  | "resizeSouth"
  | "resizeSouthWest"
  | "resizeWest"
  | "resizeNorthWest";

// The webview injects this marker. It is a renderer switch, not authorization;
// every command is admitted separately by Rust for the owned top-level document.
export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// The injected IPC that `@tauri-apps/api/core` wraps. Calling it directly saves
// fetching that module before the first command, which is on the startup path.
declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke<T>(command: string, args: Record<string, unknown>): Promise<T>;
    };
  }
}

async function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const internals = isDesktop() ? window.__TAURI_INTERNALS__ : undefined;
  if (!internals) throw new Error("This action is only available in Junban desktop.");
  try {
    return await internals.invoke<T>(command, args);
  } catch (error) {
    throw typeof error === "string" ? new Error(error) : error;
  }
}

async function listenOnMain<T>(event: string, callback: (payload: T) => void) {
  if (!isDesktop()) throw new Error("This action is only available in Junban desktop.");
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, ({ payload }) => callback(payload));
}

export const desktop = {
  bootstrap: () => invoke<string>("desktop_bootstrap"),
  status: () => invoke<DesktopStatus>("desktop_status"),
  setAutostart: (enabled: boolean) => invoke<boolean>("desktop_set_autostart", { enabled }),
  setShortcut: (shortcut: CaptureShortcutDto) =>
    invoke<CaptureShortcutDto>("desktop_set_shortcut", shortcut),
  copyToken: () => invoke<void>("desktop_copy_token"),
  rotateToken: () => invoke<void>("desktop_rotate_token"),
  openCapture: () => invoke<void>("desktop_open_capture"),
  hideCapture: () => invoke<void>("desktop_hide_capture"),
  readRecoveredCaptureDraft: () => invoke<string | null>("desktop_recovered_capture_draft"),
  clearRecoveredCaptureDraft: () => invoke<void>("desktop_clear_recovered_capture_draft"),
  voiceSession: (active: boolean) => invoke<void>("desktop_voice_session", { active }),
  restart: () => invoke<void>("desktop_restart"),
  checkUpdate: () => invoke<DesktopUpdate | null>("desktop_check_update"),
  installUpdate: () => invoke<void>("desktop_install_update"),
  prepareDownload: (filename: string) => invoke<void>("desktop_prepare_download", { filename }),
  bindDownload: (filename: string, url: string) =>
    invoke<boolean>("desktop_bind_download", { filename, url }),
  finishDownload: (url: string) => invoke<string>("desktop_finish_download", { url }),
  windowAction: (action: DesktopWindowAction) =>
    invoke<boolean>("desktop_window_action", { action }),
  onWindowState: (callback: (maximized: boolean) => void) =>
    listenOnMain("desktop:window-state", callback),
  onPluginWarning: (callback: () => void) => listenOnMain("desktop:plugin-warning", callback),
};
