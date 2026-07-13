import type { ViteDevServer } from "vite";
import type { GetServices } from "./types.js";
import { getBodyParseErrorStatus, parseBody, requestPathname } from "./types.js";
import { ValidationError } from "../src/core/errors.js";
import { executePluginCommand } from "../src/api/plugins.js";
import { validateOutboundNetworkUrl } from "../src/plugins/network-policy.js";
import { normalizeSha256Digest } from "../src/plugins/package-integrity.js";
import {
  PLUGIN_INSTALL_FAILURE_CODES,
  pluginInstallFailure,
  pluginInstallFailureStatus,
} from "../src/plugins/install-result.js";
import {
  PluginRegistry,
  PLUGIN_REGISTRY_ERROR_STATUS,
  toPluginRegistryErrorResponse,
} from "../src/plugins/registry.js";
import {
  areCommunityPluginsEnabled,
  COMMUNITY_PLUGINS_DISABLED_ERROR,
  hasSettingsPermission,
  settingsPermissionError,
  validateApprovalPermissions,
  validateLocalPluginConfirmation,
} from "../src/plugins/route-policy.js";
import { executeTimeblockingRpc } from "../src/plugins/timeblocking-rpc.js";
import { operationResponse, useCanonicalAsyncRoutes } from "./operation-response.js";

function statusFromError(message: string, err: unknown): number {
  const bodyStatus = getBodyParseErrorStatus(err);
  if (bodyStatus) return bodyStatus;
  if (message.includes("Invalid JSON") || err instanceof ValidationError) {
    return 400;
  }
  return 500;
}

export function createEnsurePlugins(server: ViteDevServer, getServices: GetServices) {
  // Initialization belongs to this registered Vite server/runtime. Sharing this
  // promise at module scope would let one server skip another server's loader.
  let pluginInitPromise: Promise<void> | null = null;

  return async function ensurePlugins() {
    if (!pluginInitPromise) {
      pluginInitPromise = (async () => {
        const svc = await getServices();
        // Use Vite's SSR module loader so .ts plugin files resolve correctly
        svc.pluginLoader.setModuleLoader((modulePath: string) => server.ssrLoadModule(modulePath));
        await svc.pluginLoader.loadAll();
      })().catch((err) => {
        pluginInitPromise = null;
        throw err;
      });
    }
    await pluginInitPromise;
  };
}

export function registerPluginRoutes(server: ViteDevServer, getServices: GetServices) {
  const ensurePlugins = createEnsurePlugins(server, getServices);
  const use = useCanonicalAsyncRoutes(server);

  // GET /api/plugins — list all discovered plugins
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins" || req.method !== "GET") return next();

    try {
      const svc = await getServices();
      await ensurePlugins();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const plugins = svc.pluginLoader.getAll().map((p: any) => ({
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
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(plugins));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // Plugin permissions: GET, approve, revoke
  server.middlewares.use(async (req, res, next) => {
    try {
      const pathname = requestPathname(req);
      const approveMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/permissions\/approve$/);
      if (approveMatch && req.method === "POST") {
        const pluginId = approveMatch[1];
        const svc = await getServices();
        await ensurePlugins();

        // Block approving community plugins when restricted mode is on
        const plugin = svc.pluginLoader.get(pluginId);
        if (plugin && !plugin.builtin && !areCommunityPluginsEnabled(svc.storage)) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: COMMUNITY_PLUGINS_DISABLED_ERROR }));
          return;
        }

        const body = await parseBody(req);
        const { permissions, localConfirmation } = body as {
          permissions: string[];
          localConfirmation?: unknown;
        };
        if (plugin && !plugin.builtin) {
          const confirmation = validateLocalPluginConfirmation(localConfirmation);
          if (!confirmation.ok) {
            res.statusCode = 403;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ error: confirmation.error }));
            return;
          }
        }
        const validation = validateApprovalPermissions(permissions);
        if (!validation.ok) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: validation.error }));
          return;
        }

        await svc.pluginLoader.approveAndLoad(pluginId, validation.permissions);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      const revokeMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/permissions\/revoke$/);
      if (revokeMatch && req.method === "POST") {
        const pluginId = revokeMatch[1];
        const svc = await getServices();
        await ensurePlugins();
        await svc.pluginLoader.revokePermissions(pluginId);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      const permMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/permissions$/);
      if (permMatch && req.method === "GET") {
        const pluginId = permMatch[1];
        const svc = await getServices();
        const permissions = svc.storage.getPluginPermissions(pluginId);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ permissions }));
        return;
      }

      next();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // GET/PUT /api/plugins/:id/settings
  server.middlewares.use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/plugins\/([^/]+)\/settings$/);
    if (!match) return next();

    try {
      const pluginId = match[1];
      const svc = await getServices();
      await ensurePlugins();

      if (req.method === "GET") {
        const plugin = svc.pluginLoader.get(pluginId);
        if (!plugin) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Plugin not found" }));
          return;
        }
        if (!hasSettingsPermission(plugin.manifest.permissions)) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: settingsPermissionError(pluginId) }));
          return;
        }
        const stored = svc.settingsManager.getAll(pluginId);
        const definitions = plugin.manifest.settings ?? [];
        const values: Record<string, unknown> = {};
        for (const def of definitions) {
          values[def.id] = def.id in stored ? stored[def.id] : def.default;
        }
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(values));
        return;
      }

      if (req.method === "PUT") {
        const plugin = svc.pluginLoader.get(pluginId);
        if (!plugin) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Plugin not found" }));
          return;
        }
        if (!hasSettingsPermission(plugin.manifest.permissions)) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: settingsPermissionError(pluginId) }));
          return;
        }

        const body = await parseBody(req);
        const { key, value } = body as { key: string; value: unknown };
        const definitions = plugin.manifest.settings ?? [];
        await svc.settingsManager.setSetting(pluginId, key, value, definitions);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      next();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = statusFromError(message, err);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // GET /api/plugins/commands — list all registered commands
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/commands" || req.method !== "GET") return next();

    try {
      const svc = await getServices();
      await ensurePlugins();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const commands = svc.commandRegistry.getAll().map((c: any) => ({
        id: c.id,
        name: c.name,
        hotkey: c.hotkey,
      }));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(commands));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/commands/:id — execute a command
  use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/plugins\/commands\/([^/]+)$/);
    if (!match || req.method !== "POST") return next();

    await operationResponse(res, async () => {
      const svc = await getServices();
      await ensurePlugins();
      await executePluginCommand(svc.commandRegistry, req.url ?? requestPathname(req));
      return { ok: true };
    });
  });

  // GET /api/plugins/ui/status-bar
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/ui/status-bar" || req.method !== "GET")
      return next();

    try {
      const svc = await getServices();
      await ensurePlugins();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const items = svc.uiRegistry.getStatusBarItems().map((item: any) => ({
        id: item.id,
        text: item.text,
        icon: item.icon,
      }));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(items));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/ui/status-bar/:id/click
  server.middlewares.use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/plugins\/ui\/status-bar\/([^/]+)\/click$/);
    if (!match || req.method !== "POST") return next();

    try {
      const svc = await getServices();
      await ensurePlugins();

      const id = decodeURIComponent(match[1]);
      const item = svc.uiRegistry.getStatusBarItems().find((entry) => entry.id === id);
      if (!item) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Status bar item not found" }));
        return;
      }

      if (item.onClick) {
        item.onClick();
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = statusFromError(message, err);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // GET /api/plugins/ui/panels
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/ui/panels" || req.method !== "GET") return next();

    try {
      const svc = await getServices();
      await ensurePlugins();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const panels = svc.uiRegistry.getPanels().map((panel: any) => ({
        id: panel.id,
        pluginId: panel.pluginId,
        title: panel.title,
        icon: panel.icon,
        content: svc.uiRegistry.getPanelContent(panel.id) ?? "",
      }));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(panels));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // GET /api/plugins/ui/views and GET /api/plugins/ui/views/:id/content
  server.middlewares.use(async (req, res, next) => {
    const pathname = requestPathname(req);
    const contentMatch = pathname.match(/^\/api\/plugins\/ui\/views\/([^/]+)\/content$/);
    if (!contentMatch && (pathname !== "/api/plugins/ui/views" || req.method !== "GET")) {
      return next();
    }

    try {
      if (contentMatch && req.method === "GET") {
        const svc = await getServices();
        await ensurePlugins();
        const content = svc.uiRegistry.getViewContent(decodeURIComponent(contentMatch[1])) ?? "";
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ content }));
        return;
      }

      const svc = await getServices();
      await ensurePlugins();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const views = svc.uiRegistry.getViews().map((view: any) => ({
        id: view.id,
        name: view.name,
        icon: view.icon,
        slot: view.slot,
        contentType: view.contentType,
        pluginId: view.pluginId,
      }));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(views));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/timeblocking/rpc — RPC bridge for timeblocking plugin store
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/timeblocking/rpc" || req.method !== "POST") {
      return next();
    }

    try {
      const svc = await getServices();
      await ensurePlugins();
      const rpcResult = await executeTimeblockingRpc(svc, await parseBody(req));
      res.statusCode = rpcResult.ok ? 200 : rpcResult.status;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(rpcResult.ok ? { result: rpcResult.result } : { error: rpcResult.error }),
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = statusFromError(message, err);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // GET /api/plugins/store — validate sources.json before exposing install metadata
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/store" || req.method !== "GET") return next();

    try {
      const svc = await getServices();
      const plugins = await new PluginRegistry(svc.pluginConfig.registrySource).load();
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ plugins }));
    } catch (error) {
      res.statusCode = PLUGIN_REGISTRY_ERROR_STATUS;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(toPluginRegistryErrorResponse(error)));
    }
  });

  // POST /api/plugins/community-mode — enable/disable trusted community plugin mode
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/community-mode" || req.method !== "POST") {
      return next();
    }

    try {
      const svc = await getServices();
      const body = await parseBody(req);
      if (
        !body ||
        typeof body !== "object" ||
        typeof (body as { enabled?: unknown }).enabled !== "boolean"
      ) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "enabled must be a boolean" }));
        return;
      }
      const enabled = (body as { enabled: boolean }).enabled;
      if (enabled) {
        const confirmation = validateLocalPluginConfirmation(
          (body as { localConfirmation?: unknown }).localConfirmation,
        );
        if (!confirmation.ok) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: confirmation.error }));
          return;
        }
      }
      svc.appSettingsService.setRaw("community_plugins_enabled", enabled ? "true" : "false");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, enabled }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = statusFromError(message, err);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/install — install a plugin from URL
  server.middlewares.use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/plugins/install" || req.method !== "POST") return next();

    try {
      const svc = await getServices();
      await ensurePlugins();
      const body = await parseBody(req);
      const { pluginId, downloadUrl, sha256, localConfirmation } = body as {
        pluginId: string;
        downloadUrl: string;
        sha256: unknown;
        localConfirmation?: unknown;
      };
      const confirmation = validateLocalPluginConfirmation(localConfirmation);
      if (!confirmation.ok) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: false, error: confirmation.error }));
        return;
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
        res.statusCode = pluginInstallFailureStatus(failure);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(failure));
        return;
      }

      const { PluginInstaller } = await import("../src/plugins/installer.js");
      const installer = new PluginInstaller(svc.pluginConfig.directory, undefined, {
        maxCompressedBytes: svc.pluginConfig.maxArchiveBytes,
      });

      const result = await installer.install(pluginId, downloadUrl, normalizedSha256);
      if (!result.success) {
        res.statusCode = pluginInstallFailureStatus(result);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(result));
        return;
      }

      const discovered = await svc.pluginLoader.discoverOne(pluginId);
      if (!discovered) {
        await installer.uninstall(pluginId);
        const failure = pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
          `Plugin "${pluginId}" was installed but rejected during discovery (duplicate or invalid plugin ID)`,
        );
        res.statusCode = pluginInstallFailureStatus(failure);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(failure));
        return;
      }

      try {
        await svc.pluginLoader.load(pluginId);
      } catch {
        // Plugin may need permission approval — that's fine
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/:id/uninstall — uninstall a plugin
  server.middlewares.use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/plugins\/([^/]+)\/uninstall$/);
    if (!match || req.method !== "POST") return next();

    try {
      const pluginId = match[1];
      const svc = await getServices();
      await ensurePlugins();

      // Reject uninstall for built-in plugins
      const plugin = svc.pluginLoader.get(pluginId);
      if (plugin?.builtin) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: false, error: "Cannot uninstall built-in extensions" }));
        return;
      }

      const { PluginInstaller } = await import("../src/plugins/installer.js");
      const installer = new PluginInstaller(svc.pluginConfig.directory, undefined, {
        maxCompressedBytes: svc.pluginConfig.maxArchiveBytes,
      });

      const result = await svc.pluginLoader.uninstall(pluginId, () =>
        installer.uninstall(pluginId),
      );

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/plugins/:id/toggle — activate/deactivate a built-in extension
  server.middlewares.use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/plugins\/([^/]+)\/toggle$/);
    if (!match || req.method !== "POST") return next();

    try {
      const pluginId = match[1];
      const svc = await getServices();
      await ensurePlugins();

      const plugin = svc.pluginLoader.get(pluginId);
      if (!plugin) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Plugin not found" }));
        return;
      }

      const body = !plugin.enabled && !plugin.builtin ? await parseBody(req) : {};

      // Block enabling community plugins when restricted mode is on
      if (!plugin.enabled && !plugin.builtin && !areCommunityPluginsEnabled(svc.storage)) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: COMMUNITY_PLUGINS_DISABLED_ERROR }));
        return;
      }
      if (!plugin.enabled && !plugin.builtin) {
        const confirmation = validateLocalPluginConfirmation(
          (body as { localConfirmation?: unknown }).localConfirmation,
        );
        if (!confirmation.ok) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: confirmation.error }));
          return;
        }
      }

      if (plugin.enabled) {
        // Deactivate through the guarded permission transition path.
        await svc.pluginLoader.revokePermissions(pluginId);
      } else {
        // Activate: approve all permissions and load
        const permissions = (plugin.manifest.permissions ?? []) as string[];
        await svc.pluginLoader.approveAndLoad(pluginId, permissions);
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, enabled: plugin.enabled }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });
}
