import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { createApplicationOperations, operationIdFromUrl } from "../application/operations.js";
import { operationResponse } from "./operation-response.js";

export function templateRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services);

  app.get("/", (c) => operationResponse(c, () => operations.templates.list()));
  app.post("/", (c) =>
    operationResponse(c, async () => operations.templates.create(await c.req.json()), 201),
  );
  app.post("/:id/instantiate", (c) =>
    operationResponse(
      c,
      async () =>
        operations.templates.instantiate(operationIdFromUrl(c.req.url, 1), await c.req.json()),
      201,
    ),
  );
  app.patch("/:id", (c) =>
    operationResponse(c, async () =>
      operations.templates.update(operationIdFromUrl(c.req.url), await c.req.json()),
    ),
  );
  app.delete("/:id", (c) =>
    operationResponse(c, () => operations.templates.delete(operationIdFromUrl(c.req.url)), 204),
  );

  return app;
}
