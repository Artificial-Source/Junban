import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { createApplicationOperations, operationIdFromUrl } from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";

export const registerTemplateRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/templates" && !url.pathname.startsWith("/api/templates/")) {
      return next();
    }

    const operations = createApplicationOperations(await getServices());
    if (url.pathname === "/api/templates") {
      if (req.method === "GET") {
        await operationResponse(res, () => operations.templates.list());
        return;
      }
      if (req.method === "POST") {
        await operationResponse(
          res,
          async () => operations.templates.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (/^\/api\/templates\/[^/]+\/instantiate$/.test(url.pathname) && req.method === "POST") {
      await operationResponse(
        res,
        async () =>
          operations.templates.instantiate(
            operationIdFromUrl(req.url!, 1),
            await parseBody(req, { allowEmpty: false }),
          ),
        201,
      );
      return;
    }

    if (!/^\/api\/templates\/[^/]+$/.test(url.pathname)) return next();
    if (req.method === "PATCH") {
      await operationResponse(res, async () =>
        operations.templates.update(
          operationIdFromUrl(req.url!),
          await parseBody(req, { allowEmpty: false }),
        ),
      );
      return;
    }
    if (req.method === "DELETE") {
      await operationResponse(
        res,
        () => operations.templates.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
