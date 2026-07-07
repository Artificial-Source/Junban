import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";
import { isLoopbackAddress } from "../src/config/api-exposure.js";
import { importTasksWithRollback } from "../src/core/import-execution.js";
import { getDiagnosticsSnapshot } from "../src/utils/diagnostics.js";

export function isTestResetAllowed(): boolean {
  return process.env.NODE_ENV === "test" || process.env.E2E_MODE === "true";
}

export const registerMiscRoutes: RouteRegistrar = (server, getServices) => {
  // GET /api/health — local diagnostics/status surface
  server.middlewares.use((req, res, next) => {
    if (req.url !== "/api/health" || req.method !== "GET") return next();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, diagnostics: getDiagnosticsSnapshot() }));
  });

  // POST /api/test-reset — delete all data (for E2E tests only)
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/test-reset" || req.method !== "POST") return next();
    if (!isTestResetAllowed()) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Test reset is only available to loopback clients" }));
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = await getServices();
      // Delete all tasks (cascades to comments, activity, task_tags)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tasks = await svc.taskService.list();
      if (tasks.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await svc.taskService.deleteMany(tasks.map((t: any) => t.id));
      }
      // Delete all projects (cascades to sections)
      const projects = await svc.projectService.list();
      for (const p of projects) {
        await svc.projectService.delete(p.id);
      }
      // Delete all tags
      const tags = await svc.tagService.list();
      for (const t of tags) {
        await svc.tagService.delete(t.id);
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/tasks/import — import tasks from external formats
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/tasks/import" || req.method !== "POST") return next();
    try {
      const svc = await getServices();
      const body = await parseBody(req);
      if (!body || !Array.isArray(body.tasks)) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "tasks must be an array" }));
        return;
      }

      const result = await importTasksWithRollback(
        {
          taskService: svc.taskService,
          projectService: svc.projectService,
          tagService: svc.tagService,
        },
        body.tasks,
      );

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Internal server error";
      res.statusCode = getBodyParseErrorStatus(err) ?? 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });
};
