import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../utils/tauri.js";

export async function setDesktopCloseToTray(enabled: boolean): Promise<void> {
  if (!isTauri()) {
    return;
  }

  await invoke("set_close_to_tray_enabled", { enabled });
}
