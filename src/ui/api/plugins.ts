import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { getServices } from "./direct-services.js";
import type { SettingDefinition } from "../../plugins/types.js";
import {
  LOCAL_PLUGIN_CONFIRMATION,
  hasSettingsPermission,
  settingsPermissionError,
} from "../../plugins/route-policy.js";
import { DIRECT_PLUGIN_POLICIES } from "../../plugins/builtin/registry.js";

export { DIRECT_PLUGIN_POLICIES };

function getDirectPluginPolicy(pluginId: string): {
  permissions: string[];
  settings: SettingDefinition[];
} {
  const policy = DIRECT_PLUGIN_POLICIES[pluginId];
  if (!policy) {
    throw new Error("Plugin not found");
  }
  return policy;
}

function requireDirectPluginSettingsPolicy(pluginId: string): {
  permissions: string[];
  settings: SettingDefinition[];
} {
  const policy = getDirectPluginPolicy(pluginId);
  if (!hasSettingsPermission(policy.permissions)) {
    throw new Error(settingsPermissionError(pluginId));
  }
  return policy;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  enabled: boolean;
  permissions: string[];
  settings: SettingDefinitionInfo[];
  builtin: boolean;
  icon?: string;
}

export interface SettingDefinitionInfo {
  id: string;
  name: string;
  type: "text" | "number" | "boolean" | "select";
  default: unknown;
  description?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  options?: string[];
}

export interface PluginCommandInfo {
  id: string;
  name: string;
  hotkey?: string;
}

export interface StatusBarItemInfo {
  id: string;
  text: string;
  icon: string;
  onClick?: () => void;
}

export interface PanelInfo {
  id: string;
  pluginId: string;
  title: string;
  icon: string;
  content: string;
  contentType?: "text" | "react";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component?: (props: any) => any;
}

export interface ViewInfo {
  id: string;
  name: string;
  icon: string;
  slot: "navigation" | "tools" | "workspace";
  contentType: "text" | "structured" | "react";
  pluginId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component?: (props: any) => any;
}

export interface StorePluginInfo {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  repository: string;
  downloadUrl?: string;
  sha256?: string;
  tags: string[];
  minJunbanVersion: string;
  icon?: string;
  downloads?: number;
  longDescription?: string;
  permissions?: string[];
}

export async function listPlugins(): Promise<PluginInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.builtinPlugins.map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      author: plugin.author,
      description: plugin.description,
      enabled: plugin.enabled,
      permissions: [...plugin.permissions],
      settings: [...plugin.settings],
      builtin: true,
      icon: plugin.icon,
    }));
  }
  const res = await apiFetch(`${BASE}/plugins`);
  return handleResponse<PluginInfo[]>(res);
}

export async function getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
  if (useDirectServices()) {
    const svc = await getServices();
    const policy = requireDirectPluginSettingsPolicy(pluginId);

    const stored = svc.settingsManager.getAll(pluginId);
    const values: Record<string, unknown> = {};
    for (const def of policy.settings) {
      values[def.id] = def.id in stored ? stored[def.id] : def.default;
    }
    return values;
  }
  const res = await apiFetch(`${BASE}/plugins/${pluginId}/settings`);
  return handleResponse<Record<string, unknown>>(res);
}

export async function updatePluginSetting(
  pluginId: string,
  key: string,
  value: unknown,
): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    const policy = requireDirectPluginSettingsPolicy(pluginId);
    await svc.settingsManager.setSetting(pluginId, key, value, policy.settings);
    svc.save();
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/${pluginId}/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value }),
    }),
  );
}

export async function listPluginCommands(): Promise<PluginCommandInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.commandRegistry.getAll().map((c) => ({
      id: c.id,
      name: c.name,
      hotkey: c.hotkey,
    }));
  }
  const res = await apiFetch(`${BASE}/plugins/commands`);
  return handleResponse<PluginCommandInfo[]>(res);
}

export async function executePluginCommand(id: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    svc.commandRegistry.execute(id);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/commands/${encodeURIComponent(id)}`, {
      method: "POST",
    }),
  );
}

export async function getStatusBarItems(): Promise<StatusBarItemInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.uiRegistry.getStatusBarItems().map((item) => ({
      id: item.id,
      text: item.text,
      icon: item.icon,
      onClick: item.onClick,
    }));
  }
  const res = await apiFetch(`${BASE}/plugins/ui/status-bar`);
  return handleResponse<StatusBarItemInfo[]>(res);
}

export async function getPluginPanels(): Promise<PanelInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.uiRegistry.getPanels().map((panel) => ({
      id: panel.id,
      pluginId: panel.pluginId,
      title: panel.title,
      icon: panel.icon,
      content: svc.uiRegistry.getPanelContent(panel.id) ?? "",
      contentType: panel.contentType,
      component: panel.component,
    }));
  }
  const res = await apiFetch(`${BASE}/plugins/ui/panels`);
  return handleResponse<PanelInfo[]>(res);
}

export async function getPluginViews(): Promise<ViewInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.uiRegistry.getViews().map((view) => ({
      id: view.id,
      name: view.name,
      icon: view.icon,
      slot: view.slot,
      contentType: view.contentType,
      pluginId: view.pluginId,
      component: view.component,
    }));
  }
  const res = await apiFetch(`${BASE}/plugins/ui/views`);
  return handleResponse<ViewInfo[]>(res);
}

export async function getPluginViewContent(viewId: string): Promise<string> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.uiRegistry.getViewContent(viewId) ?? "";
  }
  const res = await apiFetch(`${BASE}/plugins/ui/views/${encodeURIComponent(viewId)}/content`);
  const data = await handleResponse<{ content: string }>(res);
  return data.content;
}

export async function getPluginPermissions(pluginId: string): Promise<string[] | null> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.storage.getPluginPermissions(pluginId);
  }
  const res = await apiFetch(`${BASE}/plugins/${pluginId}/permissions`);
  const data = await handleResponse<{ permissions: string[] | null }>(res);
  return data.permissions;
}

export async function approvePluginPermissions(
  pluginId: string,
  permissions: string[],
): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    if (typeof svc.approveBuiltinPlugin !== "function") {
      throw new Error(
        `Plugin permission approval is not available in direct-services mode (${pluginId})`,
      );
    }
    await svc.approveBuiltinPlugin(pluginId, permissions);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/${pluginId}/permissions/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permissions, localConfirmation: LOCAL_PLUGIN_CONFIRMATION }),
    }),
  );
}

export async function revokePluginPermissions(pluginId: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    if (typeof svc.revokeBuiltinPlugin !== "function") {
      throw new Error(
        `Plugin permission revocation is not available in direct-services mode (${pluginId})`,
      );
    }
    await svc.revokeBuiltinPlugin(pluginId);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/${pluginId}/permissions/revoke`, {
      method: "POST",
    }),
  );
}

export async function getPluginStore(): Promise<{ plugins: StorePluginInfo[] }> {
  if (useDirectServices()) {
    // Plugin store not available in Tauri mode (deferred)
    return { plugins: [] };
  }
  const res = await apiFetch(`${BASE}/plugins/store`);
  return handleResponse<{ plugins: StorePluginInfo[] }>(res);
}

export async function setCommunityPluginsEnabled(enabled: boolean): Promise<void> {
  if (useDirectServices()) {
    throw new Error("Community plugin mode is not available in direct-services mode");
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/community-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled,
        ...(enabled ? { localConfirmation: LOCAL_PLUGIN_CONFIRMATION } : {}),
      }),
    }),
  );
}

export async function installPlugin(
  pluginId: string,
  downloadUrl: string,
  sha256: string,
): Promise<void> {
  if (useDirectServices()) {
    throw new Error("Plugin install not available in desktop mode");
  }
  const res = await apiFetch(`${BASE}/plugins/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pluginId,
      downloadUrl,
      sha256,
      localConfirmation: LOCAL_PLUGIN_CONFIRMATION,
    }),
  });
  const data = await handleResponse<{ success: boolean; error?: string }>(res);
  if (!data.success) {
    throw new Error(data.error ?? "Install failed");
  }
}

export async function uninstallPlugin(pluginId: string): Promise<void> {
  if (useDirectServices()) {
    throw new Error("Plugin uninstall not available in desktop mode");
  }
  const res = await apiFetch(`${BASE}/plugins/${pluginId}/uninstall`, {
    method: "POST",
  });
  const data = await handleResponse<{ success: boolean; error?: string }>(res);
  if (!data.success) {
    throw new Error(data.error ?? "Uninstall failed");
  }
}

export async function togglePlugin(pluginId: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    if (typeof svc.toggleBuiltinPlugin !== "function") {
      throw new Error(`Plugin toggle is not available in direct-services mode (${pluginId})`);
    }
    await svc.toggleBuiltinPlugin(pluginId);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/plugins/${pluginId}/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localConfirmation: LOCAL_PLUGIN_CONFIRMATION }),
    }),
  );
}
