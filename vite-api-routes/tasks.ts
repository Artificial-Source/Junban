import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { operationIdFromUrl } from "../src/application/operations.js";
import { applicationOperationResponse } from "./operation-response.js";

function requestUrl(url: string | undefined, host: string | string[] | undefined): URL {
  return new URL(url ?? "/", `http://${Array.isArray(host) ? host[0] : (host ?? "localhost")}`);
}

export const registerTaskRoutes: RouteRegistrar = (server, getServices) => {
  server.middlewares.use(async (req, res, next) => {
    const url = requestUrl(req.url, req.headers.host);
    if (url.pathname !== "/api/tasks" && !url.pathname.startsWith("/api/tasks/")) return next();
    const body = () => parseBody(req, { allowEmpty: false });

    if (url.pathname === "/api/tasks") {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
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
        await applicationOperationResponse(
          res,
          getServices,
          async (operations) => operations.tasks.create(await body()),
          201,
        );
        return;
      }
      return next();
    }

    if (url.pathname === "/api/tasks/relations" && req.method === "GET") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.listRelations(),
      );
      return;
    }
    if (url.pathname === "/api/tasks/reminders/due" && req.method === "GET") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.dueReminders(),
      );
      return;
    }
    if (url.pathname === "/api/tasks/tree" && req.method === "GET") {
      await applicationOperationResponse(res, getServices, (operations) => operations.tasks.tree());
      return;
    }
    if (url.pathname === "/api/tasks/bulk/complete" && req.method === "POST") {
      await applicationOperationResponse(res, getServices, async (operations) =>
        operations.tasks.bulkComplete(await body()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/bulk/delete" && req.method === "POST") {
      await applicationOperationResponse(res, getServices, async (operations) => {
        await operations.tasks.bulkDelete(await body());
        return { ok: true };
      });
      return;
    }
    if (url.pathname === "/api/tasks/bulk/update" && req.method === "POST") {
      await applicationOperationResponse(res, getServices, async (operations) =>
        operations.tasks.bulkUpdate(await body()),
      );
      return;
    }
    if (url.pathname === "/api/tasks/reorder" && req.method === "POST") {
      await applicationOperationResponse(res, getServices, async (operations) => {
        await operations.tasks.reorder(await body());
        return { ok: true };
      });
      return;
    }
    if (url.pathname === "/api/tasks/restore" && req.method === "POST") {
      await applicationOperationResponse(
        res,
        getServices,
        async (operations) => operations.tasks.restore(await body()),
        201,
      );
      return;
    }

    if (/^\/api\/tasks\/[^/]+\/complete$/.test(url.pathname) && req.method === "POST") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.complete(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/uncomplete$/.test(url.pathname) && req.method === "POST") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.uncomplete(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/indent$/.test(url.pathname) && req.method === "POST") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.indent(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/outdent$/.test(url.pathname) && req.method === "POST") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.outdent(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/children$/.test(url.pathname) && req.method === "GET") {
      await applicationOperationResponse(res, getServices, (operations) =>
        operations.tasks.children(operationIdFromUrl(req.url!, 1)),
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/relations\/[^/]+$/.test(url.pathname) && req.method === "DELETE") {
      await applicationOperationResponse(
        res,
        getServices,
        (operations) =>
          operations.tasks.removeRelation(
            operationIdFromUrl(req.url!, 2),
            operationIdFromUrl(req.url!),
          ),
        204,
      );
      return;
    }
    if (/^\/api\/tasks\/[^/]+\/relations$/.test(url.pathname)) {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
          operations.tasks.getRelations(operationIdFromUrl(req.url!, 1)),
        );
        return;
      }
      if (req.method === "POST") {
        await applicationOperationResponse(
          res,
          getServices,
          async (operations) => {
            await operations.tasks.addRelation(operationIdFromUrl(req.url!, 1), await body());
            return { ok: true };
          },
          201,
        );
        return;
      }
    }

    if (/^\/api\/tasks\/[^/]+$/.test(url.pathname)) {
      if (req.method === "GET") {
        await applicationOperationResponse(res, getServices, (operations) =>
          operations.tasks.get(operationIdFromUrl(req.url!)),
        );
        return;
      }
      if (req.method === "PATCH") {
        await applicationOperationResponse(res, getServices, async (operations) =>
          operations.tasks.update(operationIdFromUrl(req.url!), await body()),
        );
        return;
      }
      if (req.method === "DELETE") {
        await applicationOperationResponse(
          res,
          getServices,
          (operations) => operations.tasks.delete(operationIdFromUrl(req.url!)),
          204,
        );
        return;
      }
    }

    next();
  });
};
