import { useGeneralSettings } from "../../../context/SettingsContext.js";
import { isTauri } from "../../../../utils/tauri.js";
import { SettingRow, Toggle } from "../components.js";

export function DesktopSection() {
  const { settings, updateSetting } = useGeneralSettings();

  if (!isTauri()) return null;

  return (
    <section>
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Desktop App</h2>
      <div className="space-y-4 max-w-md">
        <SettingRow
          label="Close to tray"
          description="Keep Junban running in the system tray when the main window is closed"
        >
          <Toggle
            enabled={settings.close_to_tray === "true"}
            onToggle={() =>
              updateSetting("close_to_tray", settings.close_to_tray === "true" ? "false" : "true")
            }
          />
        </SettingRow>
      </div>
    </section>
  );
}
