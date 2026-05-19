import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "../../utils/tauri.js";
import {
  checkForDesktopUpdate,
  getDesktopUpdateErrorMessage,
  installDesktopUpdate,
  type DesktopUpdate,
  type DesktopUpdateDownloadEvent,
} from "../api/desktop-updater.js";

export type DesktopUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "installing"
  | "error";

export interface DesktopUpdateProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

interface UseDesktopUpdateOptions {
  autoCheck?: boolean;
  autoCheckDelayMs?: number;
}

export function useDesktopUpdate({
  autoCheck = false,
  autoCheckDelayMs = 1500,
}: UseDesktopUpdateOptions = {}) {
  const [status, setStatus] = useState<DesktopUpdateStatus>("idle");
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const installingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (installingRef.current) return null;

    if (!isTauri()) {
      if (mountedRef.current) {
        setStatus("up-to-date");
        setUpdate(null);
      }
      return null;
    }

    setStatus("checking");
    setErrorMessage(null);
    setProgress(null);

    try {
      const nextUpdate = await checkForDesktopUpdate();
      if (!mountedRef.current) return nextUpdate;

      setUpdate(nextUpdate);
      setStatus(nextUpdate ? "available" : "up-to-date");
      return nextUpdate;
    } catch (error) {
      if (!mountedRef.current) return null;

      setErrorMessage(getDesktopUpdateErrorMessage(error));
      setStatus("error");
      return null;
    }
  }, []);

  const installUpdate = useCallback(async () => {
    if (!update || installingRef.current) return;

    installingRef.current = true;
    setStatus("installing");
    setErrorMessage(null);
    setProgress({ downloadedBytes: 0, totalBytes: null, percent: null });

    try {
      await installDesktopUpdate(update, (event) => {
        if (!mountedRef.current) return;

        setProgress((current) => reduceDownloadProgress(current, event));
      });
    } catch (error) {
      if (!mountedRef.current) return;

      setErrorMessage(getDesktopUpdateErrorMessage(error));
      setStatus("error");
    } finally {
      installingRef.current = false;
    }
  }, [update]);

  const dismissUpdate = useCallback(() => {
    if (installingRef.current) return;

    setUpdate(null);
    setErrorMessage(null);
    setProgress(null);
    setStatus("idle");
  }, []);

  useEffect(() => {
    if (!autoCheck || !isTauri()) return;

    const timeout = globalThis.setTimeout(() => {
      void checkForUpdate();
    }, autoCheckDelayMs);

    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [autoCheck, autoCheckDelayMs, checkForUpdate]);

  return {
    status,
    update,
    errorMessage,
    progress,
    checkForUpdate,
    installUpdate,
    dismissUpdate,
  };
}

function reduceDownloadProgress(
  current: DesktopUpdateProgress | null,
  event: DesktopUpdateDownloadEvent,
): DesktopUpdateProgress {
  if (event.event === "Started") {
    const totalBytes = event.data.contentLength ?? null;
    return { downloadedBytes: 0, totalBytes, percent: null };
  }

  if (event.event === "Progress") {
    const downloadedBytes = (current?.downloadedBytes ?? 0) + event.data.chunkLength;
    const totalBytes = current?.totalBytes ?? null;
    return {
      downloadedBytes,
      totalBytes,
      percent: totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null,
    };
  }

  return {
    downloadedBytes: current?.totalBytes ?? current?.downloadedBytes ?? 0,
    totalBytes: current?.totalBytes ?? null,
    percent: current?.totalBytes ? 100 : (current?.percent ?? null),
  };
}
