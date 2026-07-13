import type { IncomingMessage } from "node:http";
import type { AppServices } from "../src/bootstrap.js";
import type {
  ApplicationMutationGateway,
  ApplicationMutationOptions,
  ApplicationOperations,
} from "../src/application/operations.js";
import {
  createApplicationMutationReplayGateway,
  createApplicationOperations,
  operationIdFromUrl,
} from "../src/application/operations.js";
import type { RouteRegistrar } from "./types.js";
import { parseBody, requestUrl } from "./types.js";
import { operationResponse } from "./operation-response.js";

function mutationOptions(req: IncomingMessage): ApplicationMutationOptions | undefined {
  const raw = req.headers["idempotency-key"];
  const idempotencyKey = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return idempotencyKey ? { idempotencyKey } : undefined;
}

export const registerReminderRoutes: RouteRegistrar = (server, getServices) => {
  const gateways = new WeakMap<AppServices, ApplicationMutationGateway>();
  const getOperations = async (): Promise<ApplicationOperations> => {
    const services = await getServices();
    let gateway = gateways.get(services);
    if (!gateway) {
      gateway = createApplicationMutationReplayGateway();
      gateways.set(services, gateway);
    }
    return createApplicationOperations(services, { mutationGateway: gateway });
  };

  server.middlewares.use(async (req, res, next) => {
    const url = requestUrl(req);
    if (url.pathname !== "/api/reminders" && !url.pathname.startsWith("/api/reminders/")) {
      return next();
    }
    if (req.method !== "POST") return next();
    const body = () => parseBody(req, { allowEmpty: false });
    const mutation = mutationOptions(req);

    if (url.pathname === "/api/reminders/owner/acquire") {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.acquireOwner(await body(), mutation),
      );
      return;
    }
    if (url.pathname === "/api/reminders/owner/renew") {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.renewOwner(await body(), mutation),
      );
      return;
    }
    if (url.pathname === "/api/reminders/owner/release") {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.releaseOwner(await body(), mutation),
      );
      return;
    }
    if (url.pathname === "/api/reminders/claim") {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.claimDue(await body(), mutation),
      );
      return;
    }
    if (/^\/api\/reminders\/[^/]+\/delivered$/.test(url.pathname)) {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.delivered(
          operationIdFromUrl(req.url!, 1),
          await body(),
          mutation,
        ),
      );
      return;
    }
    if (/^\/api\/reminders\/[^/]+\/failed$/.test(url.pathname)) {
      await operationResponse(res, async () =>
        (await getOperations()).reminders.failed(
          operationIdFromUrl(req.url!, 1),
          await body(),
          mutation,
        ),
      );
      return;
    }

    next();
  });
};
