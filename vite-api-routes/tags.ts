import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { createApplicationOperations, operationIdFromUrl } from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";

export const registerTagRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/tags" && !/^\/api\/tags\/[^/]+$/.test(url.pathname)) return next();

    const operations = createApplicationOperations(await getServices());
    if (url.pathname === "/api/tags") {
      if (req.method === "GET") {
        await operationResponse(res, () => operations.tags.list());
        return;
      }
      if (req.method === "POST") {
        await operationResponse(
          res,
          async () => operations.tags.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (req.method === "DELETE") {
      await operationResponse(res, () => operations.tags.delete(operationIdFromUrl(req.url!)), 204);
      return;
    }
    next();
  });
};
