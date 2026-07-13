import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { operationIdFromUrl } from "../src/application/operations.js";
import { applicationOperationResponse } from "./operation-response.js";

export const registerSectionRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/sections" && !url.pathname.startsWith("/api/sections/")) {
      return next();
    }
    if (url.pathname === "/api/sections/reorder" && req.method === "POST") {
      await applicationOperationResponse(res, getServices, async (operations) => {
        await operations.sections.reorder(await parseBody(req, { allowEmpty: false }));
        return { ok: true };
      });
      return;
    }

    if (url.pathname === "/api/sections") {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
          operations.sections.list({ projectId: url.searchParams.get("projectId") ?? undefined }),
        );
        return;
      }
      if (req.method === "POST") {
        await applicationOperationResponse(
          res,
          getServices,
          async (operations) =>
            operations.sections.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (!/^\/api\/sections\/[^/]+$/.test(url.pathname)) return next();
    if (req.method === "PATCH") {
      await applicationOperationResponse(res, getServices, async (operations) =>
        operations.sections.update(
          operationIdFromUrl(req.url!),
          await parseBody(req, { allowEmpty: false }),
        ),
      );
      return;
    }
    if (req.method === "DELETE") {
      await applicationOperationResponse(
        res,
        getServices,
        (operations) => operations.sections.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
