import { VALID_PERMISSIONS } from "./types.js";

const validPermissions = new Set<string>(VALID_PERMISSIONS);

export const COMMUNITY_PLUGINS_DISABLED_ERROR =
  "Community plugins are disabled. Enable trusted-only mode in Settings > Plugins.";

export const LOCAL_PLUGIN_CONFIRMATION = "trusted-local-plugin";
export const LOCAL_PLUGIN_CONFIRMATION_ERROR =
  "Plugin install and permission approval require local confirmation that the plugin is trusted local code.";

type AppSettingReader = {
  getAppSetting(key: string): { value: string } | undefined;
};

export function areCommunityPluginsEnabled(storage: AppSettingReader): boolean {
  return storage.getAppSetting("community_plugins_enabled")?.value === "true";
}

export function hasSettingsPermission(permissions: string[] | undefined): boolean {
  return (permissions ?? []).includes("settings");
}

export function settingsPermissionError(pluginId: string): string {
  return `Plugin "${pluginId}" does not have the "settings" permission.`;
}

export type ValidateLocalPluginConfirmationResult =
  | { ok: true }
  | { ok: false; error: string };

export function validateLocalPluginConfirmation(
  confirmation: unknown,
): ValidateLocalPluginConfirmationResult {
  if (confirmation !== LOCAL_PLUGIN_CONFIRMATION) {
    return { ok: false, error: LOCAL_PLUGIN_CONFIRMATION_ERROR };
  }
  return { ok: true };
}

export type ValidateApprovalPermissionsResult =
  | { ok: true; permissions: string[] }
  | { ok: false; error: string };

export function validateApprovalPermissions(permissions: unknown): ValidateApprovalPermissionsResult {
  if (!Array.isArray(permissions)) {
    return { ok: false, error: "permissions must be an array" };
  }

  const invalid = permissions.filter((p) => typeof p !== "string" || !validPermissions.has(p));
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `Invalid permissions: ${invalid.map((p) => String(p)).join(", ")}`,
    };
  }

  return { ok: true, permissions: permissions as string[] };
}
