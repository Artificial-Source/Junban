import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";
import { CreateSectionInput, ReorderInput, UpdateSectionInput } from "../src/core/types.js";

export const registerSectionRoutes: RouteRegistrar = (server, getServices) => {
  // GET/POST /api/sections, POST /api/sections/reorder, PATCH/DELETE /api/sections/:id
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith("/api/sections")) return next();

    // POST /api/sections/reorder
    if (req.url === "/api/sections/reorder" && req.method === "POST") {
      try {
        const svc = await getServices();
        const parsed = ReorderInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Validation failed", details: parsed.error.flatten() }));
          return;
        }
        await svc.sectionService.reorder(parsed.data.orderedIds);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = getBodyParseErrorStatus(err) ?? 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // PATCH/DELETE /api/sections/:id
    const idMatch = req.url.match(/^\/api\/sections\/([^/?]+)$/);
    if (idMatch) {
      const id = decodeURIComponent(idMatch[1]);
      const svc = await getServices();

      if (req.method === "PATCH") {
        try {
          const parsed = UpdateSectionInput.safeParse(await parseBody(req));
          if (!parsed.success) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({ error: "Validation failed", details: parsed.error.flatten() }),
            );
            return;
          }
          const section = await svc.sectionService.update(id, parsed.data);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(section));
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (err: any) {
          res.statusCode =
            err.name === "NotFoundError" ? 404 : (getBodyParseErrorStatus(err) ?? 500);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (req.method === "DELETE") {
        try {
          await svc.sectionService.delete(id);
          res.statusCode = 204;
          res.end();
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal server error";
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: message }));
        }
        return;
      }

      return next();
    }

    // GET/POST /api/sections
    if (req.url === "/api/sections" || req.url.startsWith("/api/sections?")) {
      try {
        const svc = await getServices();

        if (req.method === "GET") {
          const url = new URL(req.url, `http://${req.headers.host}`);
          const projectId = url.searchParams.get("projectId");
          if (!projectId) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ error: "projectId is required" }));
            return;
          }
          const sections = await svc.sectionService.list(projectId);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(sections));
          return;
        }

        if (req.method === "POST") {
          const parsed = CreateSectionInput.safeParse(await parseBody(req));
          if (!parsed.success) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({ error: "Validation failed", details: parsed.error.flatten() }),
            );
            return;
          }
          const section = await svc.sectionService.create(parsed.data);
          res.setHeader("Content-Type", "application/json");
          res.statusCode = 201;
          res.end(JSON.stringify(section));
          return;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = getBodyParseErrorStatus(err) ?? 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    next();
  });
};
