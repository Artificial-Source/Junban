import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import { CreateTagInput } from "../core/types.js";

const INVALID_TAG_ID_ENCODING_MESSAGE = "Invalid URL encoding";

function decodeLastPathSegment(url: string): string | null {
  const rawId = new URL(url, "http://localhost").pathname.split("/").at(-1);
  if (!rawId) return null;

  try {
    return decodeURIComponent(rawId);
  } catch {
    return null;
  }
}

export function tagRoutes(services: AppServices): Hono {
  const app = new Hono();

  // GET /tags
  app.get("/", async (c) => {
    const tags = await services.tagService.list();
    return c.json(tags);
  });

  // POST /tags — create a tag
  app.post("/", async (c) => {
    const body = await c.req.json();
    const parsed = CreateTagInput.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
    }
    const tag = await services.tagService.create(parsed.data.name, parsed.data.color);
    return c.json(tag, 201);
  });

  // DELETE /tags/:id
  app.delete("/:id", async (c) => {
    const id = decodeLastPathSegment(c.req.url);
    if (id === null) {
      return c.json({ error: INVALID_TAG_ID_ENCODING_MESSAGE }, 400);
    }

    await services.tagService.delete(id);
    return c.body(null, 204);
  });

  return app;
}
