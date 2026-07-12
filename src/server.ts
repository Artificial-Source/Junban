import { serve } from "@hono/node-server";
import { bootstrap } from "./bootstrap.js";
import { validateApiExposure } from "./config/api-exposure.js";
import { loadEnv } from "./config/env.js";
import { createServerApplication } from "./server-app.js";
import { createLogger, setDefaultLogLevel } from "./utils/logger.js";

const SHUTDOWN_TIMEOUT_MS = 5_000;

type CloseableServer = {
  close: (callback: (error?: Error) => void) => void;
};

function closeServer(server: CloseableServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function startServer(): Promise<void> {
  const env = loadEnv();
  setDefaultLogLevel(env.LOG_LEVEL);
  const logger = createLogger("server");

  // Reject unsafe exposure before storage or plugins are initialized.
  validateApiExposure(env);

  logger.info("Bootstrapping services...");
  const services = bootstrap(env);

  // Plugin failures degrade startup rather than taking down the API.
  try {
    await services.pluginLoader.loadAll();
    const loaded = services.pluginLoader.getAll().filter((plugin) => plugin.enabled);
    logger.info(`Plugins loaded: ${loaded.length}`);
  } catch (error) {
    logger.error(`Plugin loading failed: ${error instanceof Error ? error.message : error}`);
  }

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

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (signal: string): Promise<void> => {
    shutdownPromise ??= (async () => {
      logger.info(`${signal} received, shutting down...`);
      const forceExit = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
      forceExit.unref();

      try {
        // Stop accepting work and let active requests finish before disposing
        // plugin hooks and other application-owned runtime resources.
        const shutdownErrors: unknown[] = [];
        try {
          await closeServer(server);
        } catch (error) {
          shutdownErrors.push(error);
        }
        try {
          await application.dispose();
        } catch (error) {
          shutdownErrors.push(error);
        }
        if (shutdownErrors.length === 1) throw shutdownErrors[0];
        if (shutdownErrors.length > 1) {
          throw new AggregateError(shutdownErrors, "Server shutdown did not complete cleanly");
        }

        clearTimeout(forceExit);
        logger.info("Server closed");
        process.exit(0);
      } catch (error) {
        clearTimeout(forceExit);
        logger.error(`Server shutdown failed: ${error instanceof Error ? error.message : error}`);
        process.exit(1);
      }
    })();
    return shutdownPromise;
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  process.on("uncaughtException", (error) => {
    logger.error(`Uncaught exception: ${error.message}`);
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    logger.error(`Unhandled rejection: ${reason}`);
    process.exit(1);
  });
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
