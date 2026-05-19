import { isTauri } from "../../utils/tauri.js";

export type DesktopUpdateDownloadEvent =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export interface DesktopUpdate {
  version: string;
  body?: string | null;
  downloadAndInstall(onEvent?: (event: DesktopUpdateDownloadEvent) => void): Promise<void>;
}

export async function checkForDesktopUpdate(): Promise<DesktopUpdate | null> {
  if (!isTauri()) return null;

  const { check } = await import("@tauri-apps/plugin-updater");
  const update = (await check()) as DesktopUpdate | null;

  if (update && typeof update.downloadAndInstall !== "function") {
    throw new Error("Unexpected updater response shape.");
  }

  return update;
}

export async function installDesktopUpdate(
  update: DesktopUpdate,
  onEvent?: (event: DesktopUpdateDownloadEvent) => void,
): Promise<void> {
  await update.downloadAndInstall(onEvent);

  const { relaunch } = await import("@tauri-apps/plugin-process");
  try {
    await relaunch();
  } catch (error) {
    const detail = getRawUpdateErrorMessage(error);
    throw new Error(
      `Update installed, but Junban could not restart automatically. Restart Junban manually to finish the update.${detail ? ` ${detail}` : ""}`,
    );
  }
}

export function getDesktopUpdateErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Update failed. Please try again or install the latest release manually.";
}

function getRawUpdateErrorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return null;
}
