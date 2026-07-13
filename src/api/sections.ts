import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { createApplicationOperations, operationIdFromUrl } from "../application/operations.js";
import { operationResponse } from "./operation-response.js";

export function sectionRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services);

  app.post("/reorder", (c) =>
    operationResponse(c, async () => {
      await operations.sections.reorder(await c.req.json());
      return { ok: true };
    }),
  );
  app.get("/", (c) =>
    operationResponse(c, () => operations.sections.list({ projectId: c.req.query("projectId") })),
  );
  app.post("/", (c) =>
    operationResponse(c, async () => operations.sections.create(await c.req.json()), 201),
  );
  app.patch("/:id", (c) =>
    operationResponse(c, async () =>
      operations.sections.update(operationIdFromUrl(c.req.url), await c.req.json()),
    ),
  );
  app.delete("/:id", (c) =>
    operationResponse(c, () => operations.sections.delete(operationIdFromUrl(c.req.url)), 204),
  );

  return app;
}
