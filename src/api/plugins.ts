import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { ApplicationOperationError, operationIdFromUrl } from "../application/operations.js";
import {
  PluginRegistry,
  PLUGIN_REGISTRY_ERROR_STATUS,
  toPluginRegistryErrorResponse,
} from "../plugins/registry.js";
import { validateOutboundNetworkUrl } from "../plugins/network-policy.js";
import { normalizeSha256Digest } from "../plugins/package-integrity.js";
import {
  PLUGIN_INSTALL_FAILURE_CODES,
  pluginInstallFailure,
  pluginInstallFailureStatus,
} from "../plugins/install-result.js";
import {
  areCommunityPluginsEnabled,
  COMMUNITY_PLUGINS_DISABLED_ERROR,
  hasSettingsPermission,
  settingsPermissionError,
  validateApprovalPermissions,
  validateLocalPluginConfirmation,
} from "../plugins/route-policy.js";
import { executeTimeblockingRpc } from "../plugins/timeblocking-rpc.js";
import { operationResponse } from "./operation-response.js";

/** Execute a raw-URL command ID under the canonical transport error contract. */
export async function executePluginCommand(
  commandRegistry: AppServices["commandRegistry"],
  requestUrl: string,
): Promise<void> {
  const commandId = operationIdFromUrl(requestUrl);
  if (!commandRegistry.get(commandId)) {
    throw new ApplicationOperationError("NOT_FOUND", `Command "${commandId}" not found`);
  }
  await commandRegistry.execute(commandId);
}

export function pluginRoutes(services: AppServices): Hono {
  const app = new Hono();

  // Promise lock to prevent double plugin init
  let pluginInitPromise: Promise<void> | null = null;
  async function ensurePlugins() {
    if (!pluginInitPromise) {
      pluginInitPromise = services.pluginLoader.loadAll().catch((err) => {
        pluginInitPromise = null;
        throw err;
      });
    }
    await pluginInitPromise;
  }

  // GET /plugins/commands — list all registered commands
  app.get("/commands", async (c) => {
    await ensurePlugins();
    const commands = services.commandRegistry.getAll().map((cmd) => ({
      id: cmd.id,
      name: cmd.name,
      hotkey: cmd.hotkey,
    }));
    return c.json(commands);
  });

  // POST /plugins/commands/:id — execute a command
  app.post("/commands/:id", (c) =>
    operationResponse(c, async () => {
      await ensurePlugins();
      await executePluginCommand(services.commandRegistry, c.req.url);
      return { ok: true };
    }),
  );

  // GET /plugins/ui/status-bar
  app.get("/ui/status-bar", async (c) => {
    await ensurePlugins();
    const items = services.uiRegistry.getStatusBarItems().map((item) => ({
      id: item.id,
      text: item.text,
      icon: item.icon,
    }));
    return c.json(items);
  });

  // POST /plugins/ui/status-bar/:id/click
  app.post("/ui/status-bar/:id/click", async (c) => {
    await ensurePlugins();
    const id = decodeURIComponent(c.req.param("id"));
    const items = services.uiRegistry.getStatusBarItems();
    const item = items.find((i) => i.id === id);
    if (!item) {
      return c.json({ error: "Status bar item not found" }, 404);
    }
    if (item.onClick) {
      item.onClick();
    }
    return c.json({ ok: true });
  });

  // GET /plugins/ui/panels
  app.get("/ui/panels", async (c) => {
    await ensurePlugins();
    const panels = services.uiRegistry.getPanels().map((panel) => ({
      id: panel.id,
      pluginId: panel.pluginId,
      title: panel.title,
      icon: panel.icon,
      content: services.uiRegistry.getPanelContent(panel.id) ?? "",
    }));
    return c.json(panels);
  });

  // GET /plugins/ui/views/:id/content
  app.get("/ui/views/:id/content", async (c) => {
    await ensurePlugins();
    const viewId = decodeURIComponent(c.req.param("id"));
    const content = services.uiRegistry.getViewContent(viewId) ?? "";
    return c.json({ content });
  });

  // GET /plugins/ui/views
  app.get("/ui/views", async (c) => {
    await ensurePlugins();
    const views = services.uiRegistry.getViews().map((view) => ({
      id: view.id,
      name: view.name,
      icon: view.icon,
      slot: view.slot,
      contentType: view.contentType,
      pluginId: view.pluginId,
    }));
    return c.json(views);
  });

  // GET /plugins/store — validate sources.json before exposing install metadata
  app.get("/store", async (c) => {
    try {
      const plugins = await new PluginRegistry(services.pluginConfig.registrySource).load();
      return c.json({ plugins });
    } catch (error) {
      return c.json(toPluginRegistryErrorResponse(error), PLUGIN_REGISTRY_ERROR_STATUS);
    }
  });

  // POST /plugins/community-mode — enable/disable trusted community plugin mode.
  app.post("/community-mode", async (c) => {
    const body = await c.req.json();
    if (
      !body ||
      typeof body !== "object" ||
      typeof (body as { enabled?: unknown }).enabled !== "boolean"
    ) {
      return c.json({ error: "enabled must be a boolean" }, 400);
    }
    const enabled = (body as { enabled: boolean }).enabled;
    if (enabled) {
      const confirmation = validateLocalPluginConfirmation(
        (body as { localConfirmation?: unknown }).localConfirmation,
      );
      if (!confirmation.ok) {
        return c.json({ error: confirmation.error }, 403);
      }
    }
    services.appSettingsService.setRaw("community_plugins_enabled", enabled ? "true" : "false");
    return c.json({ ok: true, enabled });
  });

  // POST /plugins/install
  app.post("/install", async (c) => {
    await ensurePlugins();
    const body = await c.req.json();
    const { pluginId, downloadUrl, sha256, localConfirmation } = body as {
      pluginId: string;
      downloadUrl: string;
      sha256: unknown;
      localConfirmation?: unknown;
    };
    const confirmation = validateLocalPluginConfirmation(localConfirmation);
    if (!confirmation.ok) {
      return c.json({ success: false, error: confirmation.error }, 403);
    }

    let normalizedSha256: string;
    try {
      normalizedSha256 = normalizeSha256Digest(sha256);
      validateOutboundNetworkUrl(downloadUrl, {
        context: "plugin install download",
        requireHttps: true,
      });
    } catch (err) {
      const failure = pluginInstallFailure(
        PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST,
        err instanceof Error ? err.message : "Invalid plugin package metadata",
      );
      return c.json(failure, pluginInstallFailureStatus(failure));
    }

    const { PluginInstaller } = await import("../plugins/installer.js");
    const installer = new PluginInstaller(services.pluginConfig.directory, undefined, {
      maxCompressedBytes: services.pluginConfig.maxArchiveBytes,
    });

    const result = await installer.install(pluginId, downloadUrl, normalizedSha256);
    if (!result.success) {
      return c.json(result, pluginInstallFailureStatus(result));
    }

    const discovered = await services.pluginLoader.discoverOne(pluginId);
    if (!discovered) {
      await installer.uninstall(pluginId);
      const failure = pluginInstallFailure(
        PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
        `Plugin "${pluginId}" was installed but rejected during discovery (duplicate or invalid plugin ID)`,
      );
      return c.json(failure, pluginInstallFailureStatus(failure));
    }

    try {
      await services.pluginLoader.load(pluginId);
    } catch {
      // Plugin may need permission approval
    }
    return c.json(result);
  });

  // POST /plugins/timeblocking/rpc — RPC bridge for timeblocking plugin store
  app.post("/timeblocking/rpc", async (c) => {
    await ensurePlugins();
    const rpcResult = await executeTimeblockingRpc(services, await c.req.json());
    if (!rpcResult.ok) {
      return c.json({ error: rpcResult.error }, rpcResult.status as 400 | 403 | 404 | 500);
    }
    return c.json({ result: rpcResult.result });
  });

  // GET /plugins — list all discovered plugins
  app.get("/", async (c) => {
    await ensurePlugins();
    const plugins = services.pluginLoader.getAll().map((p) => ({
      id: p.manifest.id,
      name: p.manifest.name,
      version: p.manifest.version,
      author: p.manifest.author,
      description: p.manifest.description,
      enabled: p.enabled,
      permissions: p.manifest.permissions,
      settings: p.manifest.settings,
      builtin: p.builtin ?? false,
      icon: p.manifest.icon,
    }));
    return c.json(plugins);
  });

  // POST /plugins/:id/permissions/approve
  app.post("/:id/permissions/approve", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");

    // Block approving community plugins when restricted mode is on
    const plugin = services.pluginLoader.get(pluginId);
    if (plugin && !plugin.builtin && !areCommunityPluginsEnabled(services.storage)) {
      return c.json({ error: COMMUNITY_PLUGINS_DISABLED_ERROR }, 403);
    }

    const body = await c.req.json();
    const { permissions, localConfirmation } = body as {
      permissions: string[];
      localConfirmation?: unknown;
    };
    if (plugin && !plugin.builtin) {
      const confirmation = validateLocalPluginConfirmation(localConfirmation);
      if (!confirmation.ok) {
        return c.json({ error: confirmation.error }, 403);
      }
    }
    const validation = validateApprovalPermissions(permissions);
    if (!validation.ok) {
      return c.json({ error: validation.error }, 400);
    }
    await services.pluginLoader.approveAndLoad(pluginId, validation.permissions);
    return c.json({ ok: true });
  });

  // POST /plugins/:id/permissions/revoke
  app.post("/:id/permissions/revoke", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");
    await services.pluginLoader.revokePermissions(pluginId);
    return c.json({ ok: true });
  });

  // GET /plugins/:id/permissions
  app.get("/:id/permissions", async (c) => {
    const pluginId = c.req.param("id");
    const permissions = services.storage.getPluginPermissions(pluginId);
    return c.json({ permissions });
  });

  // GET /plugins/:id/settings
  app.get("/:id/settings", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");
    const plugin = services.pluginLoader.get(pluginId);
    if (!plugin) {
      return c.json({ error: "Plugin not found" }, 404);
    }
    if (!hasSettingsPermission(plugin.manifest.permissions)) {
      return c.json({ error: settingsPermissionError(pluginId) }, 403);
    }
    const stored = services.settingsManager.getAll(pluginId);
    const definitions = plugin.manifest.settings ?? [];
    const values: Record<string, unknown> = {};
    for (const def of definitions) {
      values[def.id] = def.id in stored ? stored[def.id] : def.default;
    }
    return c.json(values);
  });

  // PUT /plugins/:id/settings
  app.put("/:id/settings", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");
    const plugin = services.pluginLoader.get(pluginId);
    if (!plugin) {
      return c.json({ error: "Plugin not found" }, 404);
    }
    if (!hasSettingsPermission(plugin.manifest.permissions)) {
      return c.json({ error: settingsPermissionError(pluginId) }, 403);
    }
    const body = await c.req.json();
    const { key, value } = body as { key: string; value: unknown };
    const definitions = plugin.manifest.settings ?? [];
    await services.settingsManager.setSetting(pluginId, key, value, definitions);
    return c.json({ ok: true });
  });

  // POST /plugins/:id/uninstall
  app.post("/:id/uninstall", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");

    const plugin = services.pluginLoader.get(pluginId);
    if (plugin?.builtin) {
      return c.json({ success: false, error: "Cannot uninstall built-in extensions" }, 400);
    }

    const { PluginInstaller } = await import("../plugins/installer.js");
    const installer = new PluginInstaller(services.pluginConfig.directory, undefined, {
      maxCompressedBytes: services.pluginConfig.maxArchiveBytes,
    });

    const result = await services.pluginLoader.uninstall(pluginId, () =>
      installer.uninstall(pluginId),
    );
    return c.json(result);
  });

  // POST /plugins/:id/toggle
  app.post("/:id/toggle", async (c) => {
    await ensurePlugins();
    const pluginId = c.req.param("id");
    const plugin = services.pluginLoader.get(pluginId);
    if (!plugin) {
      return c.json({ error: "Plugin not found" }, 404);
    }

    let body: Record<string, unknown> = {};
    if (!plugin.enabled && !plugin.builtin) {
      const text = await c.req.text();
      body = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
    }

    // Block enabling community plugins when restricted mode is on
    if (!plugin.enabled && !plugin.builtin && !areCommunityPluginsEnabled(services.storage)) {
      return c.json({ error: COMMUNITY_PLUGINS_DISABLED_ERROR }, 403);
    }
    if (!plugin.enabled && !plugin.builtin) {
      const confirmation = validateLocalPluginConfirmation(
        (body as { localConfirmation?: unknown }).localConfirmation,
      );
      if (!confirmation.ok) {
        return c.json({ error: confirmation.error }, 403);
      }
    }

    if (plugin.enabled) {
      await services.pluginLoader.revokePermissions(pluginId);
    } else {
      const permissions = (plugin.manifest.permissions ?? []) as string[];
      await services.pluginLoader.approveAndLoad(pluginId, permissions);
    }

    return c.json({ ok: true, enabled: plugin.enabled });
  });

  return app;
}
