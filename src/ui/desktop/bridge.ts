import type { CaptureShortcutDto } from "../api/types";

export type DesktopStatus = {
  database_path: string;
  port: number;
  autostart: boolean;
  shortcut_available: boolean;
  shortcut_reason: string | null;
  plugin_warning: string | null;
  update_configured: boolean;
};

export type DesktopUpdate = { version: string; notes: string | null };

// The webview injects this marker. It is a renderer switch, not authorization;
// every command is admitted separately by Rust for the owned top-level document.
export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) throw new Error("This action is only available in Junban desktop.");
  // The native runtime module should not load on hosted browsers.
  const core = await import("@tauri-apps/api/core");
  try {
    return await core.invoke<T>(command, args);
  } catch (error) {
    throw typeof error === "string" ? new Error(error) : error;
  }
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
  voiceSession: (active: boolean) => invoke<void>("desktop_voice_session", { active }),
  restart: () => invoke<void>("desktop_restart"),
  checkUpdate: () => invoke<DesktopUpdate | null>("desktop_check_update"),
  installUpdate: () => invoke<void>("desktop_install_update"),
  prepareDownload: (filename: string) => invoke<void>("desktop_prepare_download", { filename }),
  bindDownload: (filename: string, url: string) =>
    invoke<boolean>("desktop_bind_download", { filename, url }),
  finishDownload: (url: string) => invoke<string>("desktop_finish_download", { url }),
  async onPluginWarning(callback: () => void): Promise<() => void> {
    // Only the main webview subscribes to native events.
    if (!isDesktop()) throw new Error("This action is only available in Junban desktop.");
    const { listen } = await import("@tauri-apps/api/event");
    return listen("desktop:plugin-warning", callback);
  },
};
