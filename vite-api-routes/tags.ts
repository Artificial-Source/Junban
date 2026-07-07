import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";
import { CreateTagInput } from "../src/core/types.js";

function requestPath(url: string | undefined): string {
  return url?.split("?", 1)[0] ?? "";
}

export const registerTagRoutes: RouteRegistrar = (server, getServices) => {
  // GET/POST /api/tags
  server.middlewares.use(async (req, res, next) => {
    if (requestPath(req.url) !== "/api/tags") return next();

    try {
      const svc = await getServices();

      if (req.method === "GET") {
        const tags = await svc.tagService.list();
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(tags));
        return;
      }

      if (req.method === "POST") {
        const parsed = CreateTagInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Validation failed", details: parsed.error.flatten() }));
          return;
        }
        const tag = await svc.tagService.create(parsed.data.name, parsed.data.color);
        res.statusCode = 201;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(tag));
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

  // DELETE /api/tags/:id
  server.middlewares.use(async (req, res, next) => {
    const match = requestPath(req.url).match(/^\/api\/tags\/([^/]+)$/);
    if (!match || req.method !== "DELETE") return next();

    try {
      const svc = await getServices();
      await svc.tagService.delete(decodeURIComponent(match[1]));
      res.statusCode = 204;
      res.end();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });
};
