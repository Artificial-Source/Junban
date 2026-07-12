import { serve } from "@hono/node-server";
import { bootstrap } from "./bootstrap.js";
import { validateApiExposure } from "./config/api-exposure.js";
import { loadEnv } from "./config/env.js";
import { createServerApplication } from "./server-app.js";
import { createServerProcessLifecycle } from "./server-lifecycle.js";
import { createServerRuntime } from "./server-runtime.js";
import { createLogger, setDefaultLogLevel } from "./utils/logger.js";

async function startServer(): Promise<void> {
  const env = loadEnv();
  setDefaultLogLevel(env.LOG_LEVEL);
  const logger = createLogger("server");

  // Reject unsafe exposure before storage or plugins are initialized.
  validateApiExposure(env);

  logger.info("Bootstrapping services...");
  const runtime = createServerRuntime(bootstrap(env));
  const { services } = runtime;

  // Plugin failures degrade startup rather than taking down the API.
  try {
    await services.pluginLoader.loadAll();
    const loaded = services.pluginLoader.getAll().filter((plugin) => plugin.enabled);
    logger.info(`Plugins loaded: ${loaded.length}`);
  } catch (error) {
    logger.error(`Plugin loading failed: ${error instanceof Error ? error.message : error}`);
  }

  // The application borrows services; only this bootstrap-owned runtime disposes them.
  const application = createServerApplication({ env, services, logger });
  if (env.API_SERVE_FRONTEND) {
    logger.info("Serving frontend build", { path: env.FRONTEND_DIST_PATH });
  }

  const server = serve(
    {
      fetch: application.app.fetch,
      hostname: env.API_HOST,
      port: env.API_PORT,
    },
    (info) => {
      logger.info(`API server listening on ${env.API_HOST}:${info.port}`);
    },
  );

  const lifecycle = createServerProcessLifecycle({
    server,
    disposeRuntime: async () => {
      // App-local state is released independently from the service graph.
      await application.dispose();
      await runtime.dispose();
    },
    logger,
  });
  lifecycle.install();
}

void startServer().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      level: "error",
      time: new Date().toISOString(),
      module: "server",
      msg: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
