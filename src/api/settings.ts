import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import {
  PostCommitDurabilityError,
  ValidationError,
  postCommitDurabilityErrorBody,
} from "../core/errors.js";

export function settingsRoutes(services: AppServices): Hono {
  const app = new Hono();

  // GET /settings — return all settings as a key-value object (sensitive keys excluded)
  app.get("/", async (c) => c.json(services.appSettingsService.listForClient()));

  // GET /settings/storage — storage mode info
  app.get("/storage", async (c) => {
    const { env } = services;
    return c.json({
      mode: env.STORAGE_MODE,
      path: env.STORAGE_MODE === "markdown" ? env.MARKDOWN_PATH : env.DB_PATH,
    });
  });

  // GET /settings/:key
  app.get("/:key", async (c) => {
    const key = decodeURIComponent(c.req.param("key"));
    return c.json({ value: services.appSettingsService.getForClient(key) });
  });

  // PUT /settings/:key
  app.put("/:key", async (c) => {
    const key = decodeURIComponent(c.req.param("key"));
    const body = await c.req.json();
    try {
      await services.appSettingsService.setForClient(key, body);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
      if (err instanceof PostCommitDurabilityError) {
        return c.json(postCommitDurabilityErrorBody(err), 503);
      }
      throw err;
    }
  });

  return app;
}
