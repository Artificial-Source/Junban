import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { createApplicationOperations, operationIdFromUrl } from "../application/operations.js";
import { operationJsonBody, operationResponse } from "./operation-response.js";

export function projectRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services);

  app.get("/", (c) => operationResponse(c, () => operations.projects.list()));
  app.post("/", (c) =>
    operationResponse(c, async () => operations.projects.create(await operationJsonBody(c)), 201),
  );
  app.patch("/:id", (c) =>
    operationResponse(c, async () =>
      operations.projects.update(operationIdFromUrl(c.req.url), await operationJsonBody(c)),
    ),
  );
  app.delete("/:id", (c) =>
    operationResponse(c, () => operations.projects.delete(operationIdFromUrl(c.req.url)), 204),
  );

  return app;
}
