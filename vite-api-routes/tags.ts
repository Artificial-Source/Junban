import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { operationIdFromUrl } from "../src/application/operations.js";
import { applicationOperationResponse } from "./operation-response.js";

export const registerTagRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/tags" && !/^\/api\/tags\/[^/]+$/.test(url.pathname)) return next();
    if (url.pathname === "/api/tags") {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
          operations.tags.list(),
        );
        return;
      }
      if (req.method === "POST") {
        await applicationOperationResponse(
          res,
          getServices,
          async (operations) => operations.tags.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (req.method === "DELETE") {
      await applicationOperationResponse(
        res,
        getServices,
        (operations) => operations.tags.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
