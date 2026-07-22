import type { ServerResponse } from "node:http";
import {
  assertCompleteBackupJsonContentType,
  COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS,
} from "../src/application/complete-backup.js";
import { COMPLETE_BACKUP_MAX_UTF8_BYTES } from "../src/storage/complete-backup.js";
import type { RouteRegistrar } from "./types.js";
import { readBoundedBodyBytes, requestPathname } from "./types.js";
import {
  operationResponse,
  sendCanonicalError,
  useCanonicalAsyncRoutes,
} from "./operation-response.js";

const COMPLETE_BACKUP_PATH = "/api/backup/complete";
const COMPLETE_BACKUP_DOWNLOAD_NAME = "junban-complete-backup.json";

function setSensitiveHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS)) {
    res.setHeader(name, value);
  }
}

export const registerCompleteBackupRoutes: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);

  use(async (req, res, next) => {
    const pathname = requestPathname(req);
    if (pathname !== COMPLETE_BACKUP_PATH && pathname !== `${COMPLETE_BACKUP_PATH}/`) return next();
    setSensitiveHeaders(res);

    if (req.method === "GET") {
      try {
        const artifact = await (await getServices()).completeBackupService.exportArtifact();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${COMPLETE_BACKUP_DOWNLOAD_NAME}"`,
        );
        res.end(artifact);
      } catch (error) {
        sendCanonicalError(res, error);
      }
      return;
    }

    if (req.method === "POST") {
      const artifact = await readBoundedBodyBytes(req, COMPLETE_BACKUP_MAX_UTF8_BYTES);
      assertCompleteBackupJsonContentType(req.headers["content-type"]);
      await operationResponse(res, async () =>
        (await getServices()).completeBackupService.restoreArtifact(
          artifact,
          req.headers["idempotency-key"],
        ),
      );
      return;
    }

    next();
  });
};
