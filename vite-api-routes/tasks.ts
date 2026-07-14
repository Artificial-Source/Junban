import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppServices } from "../src/bootstrap.js";
import type { RouteRegistrar } from "./types.js";
import { enforceBodyLimit, parseBody, requestUrl } from "./types.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
  operationIdFromUrl,
  type ApplicationMutationGateway,
  type ApplicationMutationOptions,
  type ApplicationOperations,
} from "../src/application/operations.js";
import { operationResponse } from "./operation-response.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../src/storage/operation-receipt-retention.js";

function mutationOptions(req: IncomingMessage): ApplicationMutationOptions | undefined {
  return applicationMutationOptionsFromIdempotencyKey(req.headers["idempotency-key"]);
}

export const registerTaskRoutes: RouteRegistrar = (server, getServices) => {
  const gateways = new WeakMap<AppServices, ApplicationMutationGateway>();
  const getOperations = async (): Promise<ApplicationOperations> => {
    const services = await getServices();
    let mutationGateway = gateways.get(services);
    if (!mutationGateway) {
      mutationGateway = createApplicationMutationReplayGateway();
      gateways.set(services, mutationGateway);
    }
    return createApplicationOperations(services, {
      mutationGateway,
      surfaceCommittedPersistencePending: true,
    });
  };
  const taskOperationResponse = <T>(
    res: ServerResponse,
    operation: (operations: ApplicationOperations) => Promise<T>,
    successStatus = 200,
  ): Promise<void> =>
    operationResponse(res, async () => operation(await getOperations()), successStatus, {
      includeCommittedValue: true,
    });

  server.middlewares.use(async (req, res, next) => {
    const url = requestUrl(req);
    if (url.pathname !== "/api/tasks" && !url.pathname.startsWith("/api/tasks/")) return next();
    let capturedMutation: ApplicationMutationOptions | undefined;
    let mutationCaptured = false;
    const body = async () => {
      // Exact undo deltas can be as large as the bounded durable result that
      // returned them; all other JSON mutations retain the ordinary 10 MiB cap.
      const undoPath = /^\/api\/tasks\/(?:completion|update|delete)\/undo$/.test(url.pathname);
      // Match Hono middleware precedence: body byte limits and JSON parsing run
      // before task-route idempotency metadata validation.
      const parsed = await parseBody(req, {
        allowEmpty: false,
        ...(undoPath ? { maxBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES } : {}),
      });
      capturedMutation = mutationOptions(req);
      mutationCaptured = true;
      return parsed;
    };
    const mutation = () => (mutationCaptured ? capturedMutation : mutationOptions(req));
    let bodyLimitChecked = false;
    const bodylessMutation = async (): Promise<ApplicationMutationOptions | undefined> => {
      if (!bodyLimitChecked) {
        await enforceBodyLimit(req);
        bodyLimitChecked = true;
      }
      return mutationOptions(req);
    };

    if (url.pathname === "/api/tasks") {
      if (req.method === "GET") {
        await taskOperationResponse(res, (operations) =>
          operations.tasks.list({
            ...(url.searchParams.get("search") ? { search: url.searchParams.get("search") } : {}),
            ...(url.searchParams.get("projectId")
              ? { projectId: url.searchParams.get("projectId") }
              : {}),
            ...(url.searchParams.get("status") ? { status: url.searchParams.get("status") } : {}),
          }),
        );
        return;
      }
      if (req.method === "POST") {
        await taskOperationResponse(
          res,
          async (operations) => operations.tasks.create(await body(), mutation()),
          201,
        );
        return;
      }
      return next();
    }

    if (url.pathname === "/api/tasks/relations" && req.method === "GET") {
      await taskOperationResponse(res, (operations) => operations.tasks.listRelations());
      return;
    }
    if (url.pathname === "/api/tasks/reminders/due" && req.method === "GET") {
      await taskOperationResponse(res, (operations) => operations.tasks.dueReminders());
      return;
    }
    if (url.pathname === "/api/tasks/tree" && req.method === "GET") {
      await taskOperationResponse(res, (operations) => operations.tasks.tree());
      return;
    }
    if (url.pathname === "/api/tasks/bulk/complete" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.bulkComplete(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/completion/undo" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.undoCompletion(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/update/undo" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.undoUpdate(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/delete/undo" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.undoDelete(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/bulk/delete" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.bulkDelete(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/bulk/update" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.bulkUpdate(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/reorder" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) => {
        await operations.tasks.reorder(await body(), mutation());
        return { ok: true };
      });
      return;
    }
    if (url.pathname === "/api/tasks/import" && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.import(await body(), mutation()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/restore" && req.method === "POST") {
      await taskOperationResponse(
        res,
        async (operations) => operations.tasks.restore(await body(), mutation()),
        201,
      );
      return;
    }

    if (/^\/api\/tasks\/[^/]+\/complete$/.test(url.pathname) && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.complete(operationIdFromUrl(req.url!, 1), await bodylessMutation()),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/uncomplete$/.test(url.pathname) && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.uncomplete(operationIdFromUrl(req.url!, 1), await bodylessMutation()),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/indent$/.test(url.pathname) && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.indent(operationIdFromUrl(req.url!, 1), await bodylessMutation()),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/outdent$/.test(url.pathname) && req.method === "POST") {
      await taskOperationResponse(res, async (operations) =>
        operations.tasks.outdent(operationIdFromUrl(req.url!, 1), await bodylessMutation()),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/children$/.test(url.pathname) && req.method === "GET") {
      await taskOperationResponse(res, (operations) =>
        operations.tasks.children(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/relations\/[^/]+$/.test(url.pathname) && req.method === "DELETE") {
      await taskOperationResponse(
        res,
        async (operations) =>
          operations.tasks.removeRelation(
            operationIdFromUrl(req.url!, 2),
            operationIdFromUrl(req.url!),
            await bodylessMutation(),
          ),
        204,
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/relations$/.test(url.pathname)) {
      if (req.method === "GET") {
        await taskOperationResponse(res, (operations) =>
          operations.tasks.getRelations(operationIdFromUrl(req.url!, 1)),
        );
        return;
      }
      if (req.method === "POST") {
        await taskOperationResponse(
          res,
          async (operations) => {
            await operations.tasks.addRelation(
              operationIdFromUrl(req.url!, 1),
              await body(),
              mutation(),
            );
            return { ok: true };
          },
          201,
        );
        return;
      }
    }

    if (/^\/api\/tasks\/[^/]+$/.test(url.pathname)) {
      if (req.method === "GET") {
        await taskOperationResponse(res, (operations) =>
          operations.tasks.get(operationIdFromUrl(req.url!)),
        );
        return;
      }
      if (req.method === "PATCH") {
        await taskOperationResponse(res, async (operations) =>
          operations.tasks.update(operationIdFromUrl(req.url!), await body(), mutation()),
        );
        return;
      }
      if (req.method === "DELETE") {
        await taskOperationResponse(res, async (operations) =>
          operations.tasks.delete(operationIdFromUrl(req.url!), await bodylessMutation()),
        );
        return;
      }
    }

    next();
  });
};
