import { Hono } from "hono";
import type { AppServices } from "../bootstrap.js";
import {
  assertCompleteBackupJsonContentType,
  COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS,
} from "../application/complete-backup.js";
import { operationResponse } from "./operation-response.js";

const COMPLETE_BACKUP_DOWNLOAD_NAME = "junban-complete-backup.json";

export function completeBackupRoutes(services: AppServices): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    for (const [name, value] of Object.entries(COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS)) {
      c.header(name, value);
    }
    await next();
  });

  app.get("/", async (c) => {
    const artifact = await services.completeBackupService.exportArtifact();
    return c.body(artifact, 200, {
      ...COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${COMPLETE_BACKUP_DOWNLOAD_NAME}"`,
    });
  });

  app.post("/", async (c) => {
    // The server-level bounded stream middleware runs first. Reading bytes here
    // preserves fatal UTF-8 validation in the browser-neutral service.
    const artifact = new Uint8Array(await c.req.arrayBuffer());
    assertCompleteBackupJsonContentType(c.req.header("Content-Type"));
    return operationResponse(c, () =>
      services.completeBackupService.restoreArtifact(artifact, c.req.header("Idempotency-Key")),
    );
  });

  return app;
}
