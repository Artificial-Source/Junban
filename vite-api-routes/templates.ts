import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { operationIdFromUrl } from "../src/application/operations.js";
import { applicationOperationResponse } from "./operation-response.js";

export const registerTemplateRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/templates" && !url.pathname.startsWith("/api/templates/")) {
      return next();
    }
    if (url.pathname === "/api/templates") {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
          operations.templates.list(),
        );
        return;
      }
      if (req.method === "POST") {
        await applicationOperationResponse(
          res,
          getServices,
          async (operations) =>
            operations.templates.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (/^\/api\/templates\/[^/]+\/instantiate$/.test(url.pathname) && req.method === "POST") {
      await applicationOperationResponse(
        res,
        getServices,
        async (operations) =>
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
      await applicationOperationResponse(res, getServices, async (operations) =>
        operations.templates.update(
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
        (operations) => operations.templates.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
