import { useCallback } from "react";
import { isTauri } from "../../utils/tauri.js";
import type { WebviewWindow } from "@tauri-apps/api/webviewWindow";

let quickCaptureWindowPromise: Promise<WebviewWindow | null> | null = null;

async function getQuickCaptureWindow(): Promise<WebviewWindow | null> {
  if (quickCaptureWindowPromise) return quickCaptureWindowPromise;

  quickCaptureWindowPromise = (async () => {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel("quick-capture");
    if (existing) return existing;

    const win = new WebviewWindow("quick-capture", {
      url: "/quick-capture",
      title: "Quick Capture",
      width: 680,
      height: 140,
      visible: false,
      decorations: false,
      alwaysOnTop: true,
      center: true,
      skipTaskbar: true,
      resizable: false,
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => settle(resolve), 1000);
      const settle = (callback: () => void) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        callback();
      };

      void win.once("tauri://created", () => settle(resolve));
      void win.once("tauri://error", (event) =>
        settle(() => reject(new Error(String(event.payload)))),
      );
    });

    return win;
  })().finally(() => {
    quickCaptureWindowPromise = null;
  });

  return quickCaptureWindowPromise;
}

/**
 * Provides show/hide/focus helpers for the quick-capture Tauri window.
 * All operations are no-ops when running outside Tauri.
 */
export function useQuickCaptureWindow() {
  const showWindow = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const win = await getQuickCaptureWindow();
      if (!win) return;
      await win.center();
      await win.show();
      await win.setFocus();
    } catch {
      // Window may not exist — degrade gracefully
    }
  }, []);

  const hideWindow = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const win = await WebviewWindow.getByLabel("quick-capture");
      if (!win) return;
      await win.hide();
    } catch {
      // Degrade gracefully
    }
  }, []);

  return { showWindow, hideWindow };
}
