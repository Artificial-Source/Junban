import type { RouteRegistrar } from "./types.js";
import { parseBody, requestPathname } from "./types.js";
import { sendCanonicalError, useCanonicalAsyncRoutes } from "./operation-response.js";

export const registerSettingsRoutes: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);

  // GET /api/settings — return all settings as a key-value object (sensitive keys excluded)
  use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/settings" || req.method !== "GET") return next();

    const svc = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.appSettingsService.listForClient()));
  });

  // GET /api/settings/storage — storage mode info
  use(async (req, res, next) => {
    if (requestPathname(req) !== "/api/settings/storage" || req.method !== "GET") return next();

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
  use(async (req, res, next) => {
    const match = requestPathname(req).match(/^\/api\/settings\/([^/]+)$/);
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
    } catch (error) {
      sendCanonicalError(res, error);
    }
  });
};
