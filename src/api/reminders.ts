import { Hono, type Context } from "hono";
import type { AppServices } from "../bootstrap.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
  operationIdFromUrl,
  type ApplicationMutationOptions,
} from "../application/operations.js";
import { operationJsonBody, operationResponse } from "./operation-response.js";

function mutationOptions(c: Context): ApplicationMutationOptions | undefined {
  return applicationMutationOptionsFromIdempotencyKey(c.req.header("Idempotency-Key"));
}

export function reminderRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services, {
    mutationGateway: createApplicationMutationReplayGateway(),
  });

  app.post("/owner/acquire", (c) =>
    operationResponse(c, async () =>
      operations.reminders.acquireOwner(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/owner/renew", (c) =>
    operationResponse(c, async () =>
      operations.reminders.renewOwner(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/owner/release", (c) =>
    operationResponse(c, async () =>
      operations.reminders.releaseOwner(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/claim", (c) =>
    operationResponse(c, async () =>
      operations.reminders.claimDue(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/:id/delivered", (c) =>
    operationResponse(c, async () =>
      operations.reminders.delivered(
        operationIdFromUrl(c.req.url, 1),
        await operationJsonBody(c),
        mutationOptions(c),
      ),
    ),
  );
  app.post("/:id/failed", (c) =>
    operationResponse(c, async () =>
      operations.reminders.failed(
        operationIdFromUrl(c.req.url, 1),
        await operationJsonBody(c),
        mutationOptions(c),
      ),
    ),
  );

  return app;
}
