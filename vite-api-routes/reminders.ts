import type { IncomingMessage } from "node:http";
import type { AppServices } from "../src/bootstrap.js";
import type {
  ApplicationMutationGateway,
  ApplicationMutationOptions,
  ApplicationOperations,
} from "../src/application/operations.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
  operationIdFromUrl,
} from "../src/application/operations.js";
import type { RouteRegistrar } from "./types.js";
import { parseBody, requestUrl } from "./types.js";
import { operationResponse } from "./operation-response.js";

function mutationOptions(req: IncomingMessage): ApplicationMutationOptions | undefined {
  return applicationMutationOptionsFromIdempotencyKey(req.headers["idempotency-key"]);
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
    const bodyAndMutation = async () => {
      const body = await parseBody(req, { allowEmpty: false });
      return { body, mutation: mutationOptions(req) };
    };

    if (url.pathname === "/api/reminders/owner/acquire") {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.acquireOwner(body, mutation);
      });
      return;
    }
    if (url.pathname === "/api/reminders/owner/renew") {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.renewOwner(body, mutation);
      });
      return;
    }
    if (url.pathname === "/api/reminders/owner/release") {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.releaseOwner(body, mutation);
      });
      return;
    }
    if (url.pathname === "/api/reminders/claim") {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.claimDue(body, mutation);
      });
      return;
    }
    if (/^\/api\/reminders\/[^/]+\/delivered$/.test(url.pathname)) {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.delivered(
          operationIdFromUrl(req.url!, 1),
          body,
          mutation,
        );
      });
      return;
    }
    if (/^\/api\/reminders\/[^/]+\/failed$/.test(url.pathname)) {
      await operationResponse(res, async () => {
        const { body, mutation } = await bodyAndMutation();
        return (await getOperations()).reminders.failed(
          operationIdFromUrl(req.url!, 1),
          body,
          mutation,
        );
      });
      return;
    }

    next();
  });
};
