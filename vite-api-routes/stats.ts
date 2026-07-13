import type { RouteRegistrar } from "./types.js";
import { applicationOperationResponse } from "./operation-response.js";

export const registerStatsRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (
      req.method !== "GET" ||
      (url.pathname !== "/api/stats/daily" && url.pathname !== "/api/stats/today")
    ) {
      return next();
    }
    if (url.pathname === "/api/stats/daily") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.stats.daily({
          startDate: url.searchParams.get("startDate") ?? undefined,
          endDate: url.searchParams.get("endDate") ?? undefined,
        }),
      );
      return;
    }
    if (url.pathname === "/api/stats/today") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.stats.today(),
      );
      return;
    }
    next();
  });
};
