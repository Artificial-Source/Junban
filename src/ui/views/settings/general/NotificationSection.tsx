import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { recordDiagnostic } from "../../../../utils/diagnostics.js";
import { isTauri } from "../../../../utils/tauri.js";
import { useGeneralSettings } from "../../../context/SettingsContext.js";
import {
  getNativeNotificationStatus,
  requestNativeNotificationPermission,
  type NativeNotificationPermission,
} from "../../../native-reminders.js";
import { Toggle } from "../components.js";

const VALID_OFFSETS = new Set(["0", "5", "15", "30", "60"] as const);
type NotificationStatus = NotificationPermission | NativeNotificationPermission | "unsupported";

function webPermission(): NotificationStatus {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

export function NotificationSection() {
  const native = isTauri();
  const { settings, loaded, updateSetting } = useGeneralSettings();
  const browserEnabled = settings.notif_browser === "true";
  const toastEnabled = settings.notif_toast === "true";
  const [permissionStatus, setPermissionStatus] = useState<NotificationStatus>(() =>
    native ? "prompt" : webPermission(),
  );
  const [statusMessage, setStatusMessage] = useState("");
  const [windowsInstalledAppRequired, setWindowsInstalledAppRequired] = useState(false);

  useEffect(() => {
    let active = true;
    if (!native) {
      setPermissionStatus(webPermission());
      return () => {
        active = false;
      };
    }

    void getNativeNotificationStatus()
      .then((status) => {
        if (!active) return;
        setPermissionStatus(status.available ? status.permission : "unsupported");
        setWindowsInstalledAppRequired(status.windowsInstalledAppRequired);
      })
      .catch(() => {
        if (!active) return;
        setPermissionStatus("unsupported");
        setStatusMessage(
          "Desktop notification status is unavailable. Enabled toast and sound fallbacks still work.",
        );
        recordDiagnostic(
          "reminders",
          "Native notification status query failed",
          { runtime: "tauri" },
          "warn",
        );
      });

    return () => {
      active = false;
    };
  }, [native]);

  const handleSystemToggle = async () => {
    setStatusMessage("");
    if (browserEnabled) {
      updateSetting("notif_browser", "false");
      return;
    }

    let permission = permissionStatus;
    try {
      if (native) {
        const status =
          permission === "granted"
            ? await getNativeNotificationStatus()
            : await requestNativeNotificationPermission();
        permission = status.available ? status.permission : "unsupported";
        setWindowsInstalledAppRequired(status.windowsInstalledAppRequired);
      } else if (permission !== "granted" && permission !== "unsupported") {
        permission = await Notification.requestPermission();
      }
    } catch {
      permission = "unsupported";
    }
    setPermissionStatus(permission);

    if (permission !== "granted") {
      const blocked = permission === "denied";
      setStatusMessage(
        blocked
          ? `${native ? "Desktop" : "Browser"} notifications are blocked. Change the operating system or browser permission to enable them.`
          : `${native ? "Desktop" : "Browser"} notifications are unavailable. Enabled toast and sound fallbacks still work.`,
      );
      return;
    }
    updateSetting("notif_browser", "true");
  };

  const handleOffsetChange = (value: string) => {
    if (!VALID_OFFSETS.has(value as "0" | "5" | "15" | "30" | "60")) return;
    updateSetting("notif_default_offset", value as "0" | "5" | "15" | "30" | "60");
  };

  if (!loaded) return null;

  const systemName = native ? "Desktop system notifications" : "Browser system notifications";
  const unavailable = permissionStatus === "unsupported";

  return (
    <section>
      <h2 className="text-lg font-semibold mb-3 text-on-surface flex items-center gap-2">
        <Bell className="w-5 h-5" />
        Notifications
      </h2>
      <div className="space-y-4 max-w-md">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-on-surface">{systemName}</p>
            <p className="text-xs text-on-surface-muted">
              Ask the {native ? "desktop notification service" : "browser"} to show a system banner
              when a reminder is due
            </p>
          </div>
          <Toggle
            enabled={browserEnabled}
            onToggle={() => void handleSystemToggle()}
            disabled={!browserEnabled && unavailable}
            label={`${browserEnabled ? "Disable" : "Enable"} ${systemName.toLowerCase()}`}
          />
        </div>
        <p className="text-xs text-on-surface-muted">
          Permission status:{" "}
          {permissionStatus === "prompt-with-rationale" ? "prompt" : permissionStatus}.
          {native &&
            " Junban cannot detect Focus, Do Not Disturb, or other external OS suppression."}
        </p>
        {(statusMessage || permissionStatus === "denied") && (
          <p role="status" aria-live="polite" className="text-xs text-warning">
            {statusMessage ||
              `${native ? "Desktop" : "Browser"} notifications are blocked. Enabled toast and sound fallbacks still work.`}
          </p>
        )}
        {windowsInstalledAppRequired && (
          <p className="text-xs text-on-surface-muted">
            On Windows, install Junban before relying on desktop notifications; development and
            portable executables may not have the required app identity.
          </p>
        )}

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-on-surface">In-app toast notifications</p>
            <p className="text-xs text-on-surface-muted">
              Show an accessible reminder alert with a View task action while Junban is running
            </p>
          </div>
          <Toggle
            enabled={toastEnabled}
            onToggle={() => updateSetting("notif_toast", toastEnabled ? "false" : "true")}
            label={`${toastEnabled ? "Disable" : "Enable"} in-app toast notifications`}
          />
        </div>

        <div>
          <label
            htmlFor="notification-default-offset"
            className="block text-sm text-on-surface mb-1"
          >
            Default reminder offset
          </label>
          <select
            id="notification-default-offset"
            value={settings.notif_default_offset}
            onChange={(event) => handleOffsetChange(event.target.value)}
            className="px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface"
          >
            <option value="0">At time of event</option>
            <option value="5">5 minutes before</option>
            <option value="15">15 minutes before</option>
            <option value="30">30 minutes before</option>
            <option value="60">1 hour before</option>
          </select>
          <p className="text-xs text-on-surface-muted mt-1">
            When setting a reminder from a due date, offset it by this amount.
          </p>
        </div>

        <p className="text-xs text-on-surface-muted">
          {native
            ? "Closing the window to the tray keeps Junban running and a native 30-second heartbeat checks reminders even while hidden. Sleep is caught up on the next tick. A full Quit stops delivery until Junban starts again."
            : "Web reminders require this Junban page to remain open. Background timers may be delayed; returning online or making the page visible catches up. Closing the page stops delivery until it is opened again."}
          {
            " Enabled toast and sound channels are used when system notifications are denied or unavailable."
          }
        </p>
      </div>
    </section>
  );
}
