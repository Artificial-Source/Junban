import { serve } from "@hono/node-server";
import path from "node:path";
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
  createRecoveryCompleteMessage,
  desktopServerOperation,
  DesktopServerProtocolError,
  isDesktopSidecarEnvironment,
  serializeDesktopServerMessage,
  validateDesktopServerContract,
  type DesktopServerContract,
} from "./desktop-server/protocol.js";
import {
  acquireDesktopOwnerLock,
  acquireDesktopOwnerLockAtPath,
  type DesktopOwnerLock,
} from "./desktop-server/owner-lock.js";
import {
  desktopExplicitRecoveryOptionsFromEnvironment,
  resolvePendingDesktopExplicitRecovery,
  restoreDesktopPreCutoverBackup,
} from "./desktop-server/explicit-recovery.js";
import { serializeDesktopServerStartupDiagnostic } from "./desktop-server/startup-diagnostic.js";
import {
  ensureDesktopStorageNamespace,
  prepareDesktopStorageAuthority,
  prepareDesktopStorageAuthorityFromEnvironment,
} from "./desktop-server/storage-authority.js";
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

function sharedDesktopStoragePaths(): {
  legacyDirectory: string;
  serverDirectory: string;
  databasePath: string;
  ownerLockPath: string;
} | null {
  if (process.env.JUNBAN_SHARED_DESKTOP_AUTHORITY !== "true") return null;
  const configured = process.env.DB_PATH;
  if (!configured || !path.isAbsolute(configured) || configured.includes("\0")) {
    throw new Error("Shared desktop storage requires an absolute DB_PATH");
  }
  const databasePath = path.resolve(configured);
  const serverDirectory = path.dirname(databasePath);
  const legacyDirectory = path.dirname(serverDirectory);
  if (
    path.basename(databasePath) !== "junban.db" ||
    path.basename(serverDirectory) !== "server" ||
    path.basename(legacyDirectory) !== "ASF Junban" ||
    (process.env.STORAGE_MODE !== undefined && process.env.STORAGE_MODE !== "sqlite")
  ) {
    throw new Error("Shared desktop storage path contract is invalid");
  }
  return {
    legacyDirectory,
    serverDirectory,
    databasePath,
    ownerLockPath: path.join(serverDirectory, "owner.lock"),
  };
}

async function startServer(): Promise<void> {
  // The opt-in sidecar contract is validated before environment, storage, or plugins.
  const desktopContract: DesktopServerContract | null = validateDesktopServerContract(
    process.env,
    desktopServerBuildVersion,
  );

  const operation = desktopContract ? desktopServerOperation(process.env) : "serve";
  const recoveryOptions =
    desktopContract && operation === "recover-pre-cutover"
      ? desktopExplicitRecoveryOptionsFromEnvironment(process.env, desktopContract.buildVersion)
      : null;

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

  const sharedDesktopStorage = desktopContract ? null : sharedDesktopStoragePaths();
  let desktopOwnerLock: DesktopOwnerLock | null = null;
  if (desktopContract) {
    try {
      desktopOwnerLock = await acquireDesktopOwnerLock(process.env, desktopContract.buildVersion);
    } catch (error) {
      if (error instanceof Error && error.message === "DESKTOP_OWNER_ACTIVE") {
        throw new DesktopServerProtocolError("OWNER_ACTIVE");
      }
      throw new DesktopServerProtocolError("STARTUP_FAILED");
    }
    if (recoveryOptions) {
      const recoveryOwnerLock = desktopOwnerLock;
      if (!recoveryOwnerLock) throw new DesktopServerProtocolError("STARTUP_FAILED");
      try {
        recoveryOptions.shouldAbort = () => desktopControl?.shutdownRequested === true;
        const result = await restoreDesktopPreCutoverBackup(recoveryOptions);
        if (result === "rolled-back") {
          throw new DesktopServerProtocolError("RECOVERY_ROLLED_BACK");
        }
        desktopControl?.close();
        await recoveryOwnerLock.release();
        desktopOwnerLock = null;
        writeDesktopMessage(createRecoveryCompleteMessage(desktopContract.buildVersion));
        return;
      } catch (error) {
        await recoveryOwnerLock.release();
        desktopOwnerLock = null;
        if (error instanceof DesktopServerProtocolError) throw error;
        throw new DesktopServerProtocolError("RECOVERY_FAILED");
      }
    }
    try {
      const legacyDirectory = process.env.JUNBAN_DESKTOP_LEGACY_DB_DIR;
      const serverDirectory = process.env.JUNBAN_DESKTOP_SERVER_DB_DIR;
      if (legacyDirectory !== undefined || serverDirectory !== undefined) {
        if (!legacyDirectory || !serverDirectory || !desktopOwnerLock) {
          throw new DesktopServerProtocolError("STORAGE_AUTHORITY_FAILED");
        }
        const recovery = await resolvePendingDesktopExplicitRecovery({
          legacyDirectory,
          serverDirectory,
          buildVersion: desktopContract.buildVersion,
          shouldAbort: () => desktopControl?.shutdownRequested === true,
        });
        if (recovery === "rolled-back") {
          throw new DesktopServerProtocolError("RECOVERY_ROLLED_BACK");
        }
      }
      await prepareDesktopStorageAuthorityFromEnvironment(
        process.env,
        desktopContract.buildVersion,
      );
    } catch (error) {
      if (error instanceof DesktopServerProtocolError) throw error;
      throw new DesktopServerProtocolError("STORAGE_AUTHORITY_FAILED");
    }
  } else if (sharedDesktopStorage) {
    await ensureDesktopStorageNamespace(
      sharedDesktopStorage.legacyDirectory,
      sharedDesktopStorage.serverDirectory,
    );
    desktopOwnerLock = await acquireDesktopOwnerLockAtPath(
      sharedDesktopStorage.ownerLockPath,
      desktopServerBuildVersion,
    );
    const recovery = await resolvePendingDesktopExplicitRecovery({
      legacyDirectory: sharedDesktopStorage.legacyDirectory,
      serverDirectory: sharedDesktopStorage.serverDirectory,
      buildVersion: desktopServerBuildVersion,
    });
    if (recovery === "rolled-back") throw new Error("DESKTOP_RECOVERY_ROLLED_BACK");
    await prepareDesktopStorageAuthority({
      legacyDirectory: sharedDesktopStorage.legacyDirectory,
      serverDirectory: sharedDesktopStorage.serverDirectory,
      buildVersion: desktopServerBuildVersion,
    });
  }

  const env = loadEnv();
  if (sharedDesktopStorage && path.resolve(env.DB_PATH) !== sharedDesktopStorage.databasePath) {
    throw new Error("Shared desktop storage DB_PATH changed during startup");
  }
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
    await desktopOwnerLock?.release();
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
      await desktopOwnerLock?.release();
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
    process.stderr.write(serializeDesktopServerStartupDiagnostic(code, error), () => {
      process.stdout.write(line, () => process.exit(1));
    });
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
