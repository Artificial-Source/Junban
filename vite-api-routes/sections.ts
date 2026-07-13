import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { createApplicationOperations, operationIdFromUrl } from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";

export const registerSectionRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/sections" && !url.pathname.startsWith("/api/sections/")) {
      return next();
    }

    const operations = createApplicationOperations(await getServices());
    if (url.pathname === "/api/sections/reorder" && req.method === "POST") {
      await operationResponse(res, async () => {
        await operations.sections.reorder(await parseBody(req, { allowEmpty: false }));
        return { ok: true };
      });
      return;
    }

    if (url.pathname === "/api/sections") {
      if (req.method === "GET") {
        await operationResponse(res, () =>
          operations.sections.list({ projectId: url.searchParams.get("projectId") ?? undefined }),
        );
        return;
      }
      if (req.method === "POST") {
        await operationResponse(
          res,
          async () => operations.sections.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (!/^\/api\/sections\/[^/]+$/.test(url.pathname)) return next();
    if (req.method === "PATCH") {
      await operationResponse(res, async () =>
        operations.sections.update(
          operationIdFromUrl(req.url!),
          await parseBody(req, { allowEmpty: false }),
        ),
      );
      return;
    }
    if (req.method === "DELETE") {
      await operationResponse(
        res,
        () => operations.sections.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
