import type { RouteRegistrar } from "./types.js";
import { createApplicationOperations } from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";

export const registerStatsRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (
      req.method !== "GET" ||
      (url.pathname !== "/api/stats/daily" && url.pathname !== "/api/stats/today")
    ) {
      return next();
    }

    const operations = createApplicationOperations(await getServices());
    if (url.pathname === "/api/stats/daily") {
      await operationResponse(res, () =>
        operations.stats.daily({
          startDate: url.searchParams.get("startDate") ?? undefined,
          endDate: url.searchParams.get("endDate") ?? undefined,
        }),
      );
      return;
    }
    if (url.pathname === "/api/stats/today") {
      await operationResponse(res, () => operations.stats.today());
      return;
    }
    next();
  });
};
