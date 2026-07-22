import type { RouteRegistrar } from "./types.js";
import { requestPathname } from "./types.js";
import { useCanonicalAsyncRoutes } from "./operation-response.js";

const COMPLETE_BACKUP_PATH = "/api/backup/complete";

/** Reject every stale API surface after an in-process complete-backup cutover. */
export const registerCompleteBackupBarrier: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);
  use(async (req, _res, next) => {
    const pathname = requestPathname(req);
    if (
      pathname === "/api/health" ||
      (req.method === "POST" &&
        (pathname === COMPLETE_BACKUP_PATH || pathname === `${COMPLETE_BACKUP_PATH}/`)) ||
      (pathname !== "/api" && !pathname.startsWith("/api/"))
    ) {
      return next();
    }
    (await getServices()).completeBackupRuntime.assertRequestAvailable();
    next();
  });
};
