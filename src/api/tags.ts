import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { createApplicationOperations, operationIdFromUrl } from "../application/operations.js";
import { operationJsonBody, operationResponse } from "./operation-response.js";

export function tagRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services);

  app.get("/", (c) => operationResponse(c, () => operations.tags.list()));
  app.post("/", (c) =>
    operationResponse(c, async () => operations.tags.create(await operationJsonBody(c)), 201),
  );
  app.delete("/:id", (c) =>
    operationResponse(c, () => operations.tags.delete(operationIdFromUrl(c.req.url)), 204),
  );

  return app;
}
