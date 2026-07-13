import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { ValidationError } from "../core/errors.js";

export function commentRoutes(services: AppServices): Hono {
  const app = new Hono();

  // PATCH /comments/:id
  app.patch("/:id", async (c) => {
    const commentId = decodeURIComponent(c.req.param("id"));
    try {
      services.taskCommentService.update(commentId, await c.req.json());
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });

  // DELETE /comments/:id
  app.delete("/:id", async (c) => {
    const commentId = decodeURIComponent(c.req.param("id"));
    services.taskCommentService.delete(commentId);
    return c.body(null, 204);
  });

  return app;
}
