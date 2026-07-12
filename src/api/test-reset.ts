import { Hono, type Context } from "hono";
import type { AppServices } from "../bootstrap.js";
import { parseBooleanEnv } from "../config/env.js";
import { WRITABLE_SETTING_KEYS } from "../core/settings-policy.js";

const PLUGIN_PERMISSION_PREFIX = "plugin_permissions:";
const E2E_DEDICATED_SETTING_KEYS = new Set(["community_plugins_enabled"]);

export function isTestResetAllowed(): boolean {
  return (
    process.env.NODE_ENV === "test" || parseBooleanEnv(process.env.E2E_MODE, "E2E_MODE", false)
  );
}

/**
 * Restore the server-owned state used by browser E2E tests to product defaults.
 * Authentication, loopback restrictions, and route registration are enforced by
 * the transport adapters around this shared operation.
 */
export async function resetE2EState(services: AppServices): Promise<void> {
  // Stop plugin hooks before deleting data or their persisted activation state.
  await services.pluginLoader.unloadAll();

  const tasks = await services.taskService.list();
  if (tasks.length > 0) {
    await services.taskService.deleteMany(tasks.map((task) => task.id));
  }

  const projects = await services.projectService.list();
  for (const project of projects) {
    await services.projectService.delete(project.id);
  }

  const tags = await services.tagService.list();
  for (const tag of tags) {
    await services.tagService.delete(tag.id);
  }

  for (const setting of services.storage.listAllAppSettings()) {
    if (
      WRITABLE_SETTING_KEYS.has(setting.key) ||
      E2E_DEDICATED_SETTING_KEYS.has(setting.key) ||
      setting.key.startsWith(PLUGIN_PERMISSION_PREFIX)
    ) {
      services.storage.deleteAppSetting(setting.key);
    }
  }

  // A reset can run before the app has made its first plugin API request. Ensure
  // built-ins/community plugins are known so every plugin-owned settings bucket
  // can be reset without activating any plugin.
  await services.pluginLoader.discoverBuiltin();
  await services.pluginLoader.discover();
  for (const plugin of services.pluginLoader.getAll()) {
    services.settingsManager.reset(plugin.manifest.id);
  }
}

export function testResetRoutes(
  services: AppServices,
  isLoopbackClient: (context: Context) => boolean,
): Hono {
  const app = new Hono();

  app.post("/", async (context) => {
    if (!isLoopbackClient(context)) {
      return context.json({ error: "Test reset is only available to loopback clients" }, 403);
    }

    await resetE2EState(services);
    return context.json({ ok: true });
  });

  return app;
}
