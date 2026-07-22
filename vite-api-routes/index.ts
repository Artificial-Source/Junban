import type { ViteDevServer } from "vite";
import { ApplicationOperationError } from "../src/application/operations.js";
import type { GetServices } from "./types.js";
import { requestPathname } from "./types.js";
import { sendCanonicalError } from "./operation-response.js";
import { registerMiscRoutes } from "./misc.js";
import { registerTaskRoutes } from "./tasks.js";
import { registerReminderRoutes } from "./reminders.js";
import { registerTemplateRoutes } from "./templates.js";
import { registerTagRoutes } from "./tags.js";
import { registerProjectRoutes } from "./projects.js";
import { registerSectionRoutes } from "./sections.js";
import { registerCommentRoutes } from "./comments.js";
import { registerPluginRoutes } from "./plugins.js";
import { registerSettingsRoutes } from "./settings.js";
import { registerStatsRoutes } from "./stats.js";
import { registerAIRoutes } from "./ai.js";
import { registerVoiceRoutes } from "./voice.js";
import { registerCompleteBackupBarrier } from "./complete-backup-barrier.js";
import { registerCompleteBackupRoutes } from "./complete-backup.js";

/**
 * Register all API routes on the Vite dev server.
 * Order matters — more specific routes must be registered before generic ones.
 */
export function registerRoutes(server: ViteDevServer, getServices: GetServices): void {
  registerCompleteBackupBarrier(server, getServices);
  registerMiscRoutes(server, getServices);
  registerCompleteBackupRoutes(server, getServices);
  registerTaskRoutes(server, getServices);
  registerReminderRoutes(server, getServices);
  registerTemplateRoutes(server, getServices);
  registerTagRoutes(server, getServices);
  registerProjectRoutes(server, getServices);
  registerSectionRoutes(server, getServices);
  registerCommentRoutes(server, getServices);
  registerPluginRoutes(server, getServices);
  registerSettingsRoutes(server, getServices);
  registerStatsRoutes(server, getServices);
  registerAIRoutes(server, getServices);
  registerVoiceRoutes(server, getServices);

  // Reserve the complete API namespace so unknown requests never reach Vite's SPA fallback.
  server.middlewares.use((req, res, next) => {
    const pathname = requestPathname(req);
    if (pathname !== "/api" && !pathname.startsWith("/api/")) return next();
    sendCanonicalError(res, new ApplicationOperationError("NOT_FOUND", "Not found"));
  });
}
