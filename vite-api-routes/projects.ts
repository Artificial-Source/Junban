import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { createApplicationOperations, operationIdFromUrl } from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";

export const registerProjectRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/projects" && !/^\/api\/projects\/[^/]+$/.test(url.pathname)) {
      return next();
    }

    const operations = createApplicationOperations(await getServices());
    if (url.pathname === "/api/projects") {
      if (req.method === "GET") {
        await operationResponse(res, () => operations.projects.list());
        return;
      }
      if (req.method === "POST") {
        await operationResponse(
          res,
          async () => operations.projects.create(await parseBody(req, { allowEmpty: false })),
          201,
        );
        return;
      }
      return next();
    }

    if (req.method === "PATCH") {
      await operationResponse(res, async () =>
        operations.projects.update(
          operationIdFromUrl(req.url!),
          await parseBody(req, { allowEmpty: false }),
        ),
      );
      return;
    }
    if (req.method === "DELETE") {
      await operationResponse(
        res,
        () => operations.projects.delete(operationIdFromUrl(req.url!)),
        204,
      );
      return;
    }
    next();
  });
};
