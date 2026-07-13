import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import {
  PostCommitDurabilityError,
  ValidationError,
  postCommitDurabilityErrorBody,
} from "../core/errors.js";

export function commentRoutes(services: AppServices): Hono {
  const app = new Hono();

  // PATCH /comments/:id
  app.patch("/:id", async (c) => {
    const commentId = decodeURIComponent(c.req.param("id"));
    try {
      await services.taskCommentService.update(commentId, await c.req.json());
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
      if (err instanceof PostCommitDurabilityError) {
        return c.json(postCommitDurabilityErrorBody(err), 503);
      }
      throw err;
    }
  });

  // DELETE /comments/:id
  app.delete("/:id", async (c) => {
    const commentId = decodeURIComponent(c.req.param("id"));
    try {
      await services.taskCommentService.delete(commentId);
      return c.body(null, 204);
    } catch (err) {
      if (err instanceof PostCommitDurabilityError) {
        return c.json(postCommitDurabilityErrorBody(err), 503);
      }
      throw err;
    }
  });

  return app;
}
