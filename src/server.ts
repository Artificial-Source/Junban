import { serve } from "@hono/node-server";
import { bootstrap } from "./bootstrap.js";
import { validateApiExposure } from "./config/api-exposure.js";
import { loadEnv } from "./config/env.js";
import { getDesktopServerBuildVersion } from "./desktop-server/build-version.js";
import {
  createDeferredDesktopShutdown,
  createDesktopServerControlChannel,
} from "./desktop-server/control-channel.js";
import {
  createErrorMessage,
  createReadyMessage,
  DesktopServerProtocolError,
  isDesktopSidecarEnvironment,
  serializeDesktopServerMessage,
  validateDesktopServerContract,
  type DesktopServerContract,
} from "./desktop-server/protocol.js";
import { acquireDesktopOwnerLock } from "./desktop-server/owner-lock.js";
import { prepareDesktopStorageAuthorityFromEnvironment } from "./desktop-server/storage-authority.js";
import { createServerApplication } from "./server-app.js";
import { createServerProcessLifecycle } from "./server-lifecycle.js";
import { createServerRuntime } from "./server-runtime.js";
import { createLogger, setDefaultLogLevel } from "./utils/logger.js";

const desktopServerBuildVersion = getDesktopServerBuildVersion();

function writeDesktopMessage(message: Parameters<typeof serializeDesktopServerMessage>[0]): void {
  process.stdout.write(serializeDesktopServerMessage(message));
}

function desktopShutdownExitCode(reason: string | undefined): 0 | 1 {
  return reason === "PARENT_SHUTDOWN" || reason === "PARENT_EOF" ? 0 : 1;
}

async function yieldForParentControl(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function startServer(): Promise<void> {
  // The opt-in sidecar contract is validated before environment, storage, or plugins.
  const desktopContract: DesktopServerContract | null = validateDesktopServerContract(
    process.env,
    desktopServerBuildVersion,
  );

  const desktopShutdown = createDeferredDesktopShutdown();
  const desktopControl = desktopContract
    ? createDesktopServerControlChannel({
        input: process.stdin,
        onShutdown: desktopShutdown.request,
        onProtocolError: (code) => {
          writeDesktopMessage(createErrorMessage(desktopContract.buildVersion, code));
        },
      })
    : null;

  if (desktopControl) {
    // Give an already-closed parent pipe a turn before any storage bootstrap.
    await yieldForParentControl();
    if (desktopControl.shutdownRequested) {
      process.exitCode = desktopShutdownExitCode(desktopControl.shutdownReason);
      return;
    }
  }

  if (desktopContract) {
    try {
      await acquireDesktopOwnerLock(process.env, desktopContract.buildVersion);
    } catch (error) {
      if (error instanceof Error && error.message === "DESKTOP_OWNER_ACTIVE") {
        throw new DesktopServerProtocolError("OWNER_ACTIVE");
      }
      throw new DesktopServerProtocolError("STARTUP_FAILED");
    }
    try {
      await prepareDesktopStorageAuthorityFromEnvironment(
        process.env,
        desktopContract.buildVersion,
      );
    } catch {
      throw new DesktopServerProtocolError("STORAGE_AUTHORITY_FAILED");
    }
  }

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

  if (desktopControl?.shutdownRequested) {
    await runtime.dispose();
    process.exitCode = desktopShutdownExitCode(desktopControl.shutdownReason);
    return;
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
      if (desktopContract && !desktopControl?.shutdownRequested) {
        writeDesktopMessage(createReadyMessage(desktopContract.buildVersion, info.port));
      }
    },
  );

  if (desktopContract) {
    server.once("error", () => {
      if (!desktopControl?.shutdownRequested) {
        writeDesktopMessage(createErrorMessage(desktopContract.buildVersion, "STARTUP_FAILED"));
      }
      desktopShutdown.request("STARTUP_FAILED");
    });
  }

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
  if (desktopContract) {
    desktopShutdown.bind(
      (reason) => void lifecycle.shutdown(reason, desktopShutdownExitCode(reason)),
    );
  }
}

void startServer().catch((error: unknown) => {
  if (isDesktopSidecarEnvironment(process.env)) {
    const code =
      error instanceof DesktopServerProtocolError ? error.code : ("STARTUP_FAILED" as const);
    const line = serializeDesktopServerMessage(createErrorMessage(desktopServerBuildVersion, code));
    process.stdout.write(line, () => process.exit(1));
    return;
  }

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
