import {
  PostCommitDurabilityError,
  ValidationError,
  postCommitDurabilityErrorBody,
} from "../src/core/errors.js";
import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";

export const registerSettingsRoutes: RouteRegistrar = (server, getServices) => {
  // GET /api/settings — return all settings as a key-value object (sensitive keys excluded)
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/settings" || req.method !== "GET") return next();

    const svc = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.appSettingsService.listForClient()));
  });

  // GET /api/settings/storage — storage mode info
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/settings/storage" || req.method !== "GET") return next();

    const { env } = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        mode: env.STORAGE_MODE,
        path: env.STORAGE_MODE === "markdown" ? env.MARKDOWN_PATH : env.DB_PATH,
      }),
    );
  });

  // GET/PUT /api/settings/:key — generic app settings
  server.middlewares.use(async (req, res, next) => {
    const match = req.url?.match(/^\/api\/settings\/([^/]+)$/);
    if (!match) return next();

    try {
      const key = decodeURIComponent(match[1]);
      const svc = await getServices();

      if (req.method === "GET") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ value: svc.appSettingsService.getForClient(key) }));
        return;
      }

      if (req.method === "PUT") {
        const body = await parseBody(req);
        await svc.appSettingsService.setForClient(key, body);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      next();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode =
        err instanceof ValidationError
          ? 400
          : err instanceof PostCommitDurabilityError
            ? 503
            : (getBodyParseErrorStatus(err) ?? 500);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          err instanceof PostCommitDurabilityError
            ? postCommitDurabilityErrorBody(err)
            : { error: message },
        ),
      );
    }
  });
};
