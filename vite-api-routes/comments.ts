import type { RouteRegistrar } from "./types.js";
import { parseBody, requestPathname } from "./types.js";
import { sendCanonicalError, useCanonicalAsyncRoutes } from "./operation-response.js";

export const registerCommentRoutes: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);

  // GET/POST /api/tasks/:id/comments, GET /api/tasks/:id/activity, PATCH/DELETE /api/comments/:id
  use(async (req, res, next) => {
    const pathname = requestPathname(req);
    const commentMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/comments$/);
    if (commentMatch) {
      try {
        const taskId = decodeURIComponent(commentMatch[1]);
        const svc = await getServices();

        if (req.method === "GET") {
          const comments = svc.taskCommentService.list(taskId);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(comments));
          return;
        }

        if (req.method === "POST") {
          const comment = await svc.taskCommentService.create(taskId, await parseBody(req));
          res.setHeader("Content-Type", "application/json");
          res.statusCode = 201;
          res.end(JSON.stringify(comment));
          return;
        }

        return next();
      } catch (error) {
        sendCanonicalError(res, error);
        return;
      }
    }

    // GET /api/tasks/:id/activity
    const activityMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/activity$/);
    if (activityMatch && req.method === "GET") {
      try {
        const taskId = decodeURIComponent(activityMatch[1]);
        const svc = await getServices();
        const activity = svc.storage.listTaskActivity(taskId);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(activity));
      } catch (error) {
        sendCanonicalError(res, error);
      }
      return;
    }

    // PATCH/DELETE /api/comments/:id
    const singleCommentMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
    if (singleCommentMatch) {
      try {
        const commentId = decodeURIComponent(singleCommentMatch[1]);
        const svc = await getServices();

        if (req.method === "PATCH") {
          await svc.taskCommentService.update(commentId, await parseBody(req));
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (req.method === "DELETE") {
          await svc.taskCommentService.delete(commentId);
          res.statusCode = 204;
          res.end();
          return;
        }

        return next();
      } catch (error) {
        sendCanonicalError(res, error);
        return;
      }
    }

    next();
  });
};
