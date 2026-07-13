import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { createApplicationOperations } from "../application/operations.js";
import { operationResponse } from "./operation-response.js";

export function statsRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services);

  app.get("/daily", (c) =>
    operationResponse(c, () =>
      operations.stats.daily({
        startDate: c.req.query("startDate"),
        endDate: c.req.query("endDate"),
      }),
    ),
  );
  app.get("/today", (c) => operationResponse(c, () => operations.stats.today()));

  return app;
}
