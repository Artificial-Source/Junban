import {
  NotFoundError,
  PostCommitDurabilityError,
  ValidationError,
  postCommitDurabilityErrorBody,
} from "../src/core/errors.js";
import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";

export const registerCommentRoutes: RouteRegistrar = (server, getServices) => {
  // GET/POST /api/tasks/:id/comments, GET /api/tasks/:id/activity, PATCH/DELETE /api/comments/:id
  server.middlewares.use(async (req, res, next) => {
    const commentMatch = req.url?.match(/^\/api\/tasks\/([^/]+)\/comments$/);
    if (commentMatch) {
      const taskId = decodeURIComponent(commentMatch[1]);
      const svc = await getServices();

      if (req.method === "GET") {
        try {
          const comments = svc.taskCommentService.list(taskId);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(comments));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal server error";
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: message }));
        }
        return;
      }

      if (req.method === "POST") {
        try {
          const comment = await svc.taskCommentService.create(taskId, await parseBody(req));
          res.setHeader("Content-Type", "application/json");
          res.statusCode = 201;
          res.end(JSON.stringify(comment));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal server error";
          res.statusCode =
            err instanceof NotFoundError
              ? 404
              : err instanceof ValidationError
                ? 400
                : err instanceof PostCommitDurabilityError
                  ? 503
                  : (getBodyParseErrorStatus(err) ?? 500);
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify(
              err instanceof PostCommitDurabilityError
                ? postCommitDurabilityErrorBody(err)
                : { error: message },
            ),
          );
        }
        return;
      }

      return next();
    }

    // GET /api/tasks/:id/activity
    const activityMatch = req.url?.match(/^\/api\/tasks\/([^/]+)\/activity$/);
    if (activityMatch && req.method === "GET") {
      const taskId = decodeURIComponent(activityMatch[1]);
      const svc = await getServices();
      try {
        const activity = svc.storage.listTaskActivity(taskId);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(activity));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = getBodyParseErrorStatus(err) ?? 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // PATCH/DELETE /api/comments/:id
    const singleCommentMatch = req.url?.match(/^\/api\/comments\/([^/]+)$/);
    if (singleCommentMatch) {
      const commentId = decodeURIComponent(singleCommentMatch[1]);
      const svc = await getServices();

      if (req.method === "PATCH") {
        try {
          await svc.taskCommentService.update(commentId, await parseBody(req));
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ ok: true }));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal server error";
          res.statusCode =
            err instanceof ValidationError
              ? 400
              : err instanceof PostCommitDurabilityError
                ? 503
                : (getBodyParseErrorStatus(err) ?? 500);
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify(
              err instanceof PostCommitDurabilityError
                ? postCommitDurabilityErrorBody(err)
                : { error: message },
            ),
          );
        }
        return;
      }

      if (req.method === "DELETE") {
        try {
          await svc.taskCommentService.delete(commentId);
          res.statusCode = 204;
          res.end();
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal server error";
          res.statusCode = err instanceof PostCommitDurabilityError ? 503 : 500;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify(
              err instanceof PostCommitDurabilityError
                ? postCommitDurabilityErrorBody(err)
                : { error: message },
            ),
          );
        }
        return;
      }

      return next();
    }

    next();
  });
};
