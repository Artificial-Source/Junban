import type { RouteRegistrar } from "./types.js";
import { getBodyParseErrorStatus, parseBody } from "./types.js";
import { isLoopbackAddress } from "../src/config/api-exposure.js";
import { importTasksWithRollback } from "../src/core/import-execution.js";
import { isTestResetAllowed, resetE2EState } from "../src/api/test-reset.js";

export { isTestResetAllowed };

export const registerMiscRoutes: RouteRegistrar = (server, getServices) => {
  // GET /api/health — public liveness only; diagnostics stay behind authenticated UI/API paths.
  server.middlewares.use((req, res, next) => {
    if (req.url !== "/api/health" || req.method !== "GET") return next();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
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
      const services = await getServices();
      await resetE2EState(services);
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
