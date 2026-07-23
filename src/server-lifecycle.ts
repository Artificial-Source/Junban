import { PLUGIN_UNLOAD_TIMEOUT_MS } from "./config/defaults.js";
import type { Logger } from "./utils/logger.js";

export const REQUEST_DRAIN_TIMEOUT_MS = 5_000;
export const RUNTIME_DISPOSAL_TIMEOUT_MS = PLUGIN_UNLOAD_TIMEOUT_MS + 1_000;
export const FINAL_SHUTDOWN_TIMEOUT_MS =
  REQUEST_DRAIN_TIMEOUT_MS + RUNTIME_DISPOSAL_TIMEOUT_MS + 1_000;

export interface ShutdownBudgets {
  requestDrainMs: number;
  runtimeDisposalMs: number;
  finalDeadlineMs: number;
}

export const DEFAULT_SHUTDOWN_BUDGETS: Readonly<ShutdownBudgets> = Object.freeze({
  requestDrainMs: REQUEST_DRAIN_TIMEOUT_MS,
  runtimeDisposalMs: RUNTIME_DISPOSAL_TIMEOUT_MS,
  finalDeadlineMs: FINAL_SHUTDOWN_TIMEOUT_MS,
});

export interface CloseableServer {
  close: (callback: (error?: Error) => void) => void;
}

export interface ProcessLifecycleTarget {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  off: (event: string, listener: (...args: unknown[]) => void) => void;
  exit: (code: number) => unknown;
}

export interface ServerProcessLifecycleOptions {
  server: CloseableServer;
  disposeRuntime: () => Promise<void>;
  logger: Logger;
  processTarget?: ProcessLifecycleTarget;
  budgets?: Partial<ShutdownBudgets>;
}

export interface ServerProcessLifecycle {
  install: () => void;
  disposeHandlers: () => void;
  shutdown: (signal: string, requestedExitCode?: 0 | 1) => Promise<void>;
}

class ShutdownPhaseTimeoutError extends Error {
  constructor(
    readonly phase: string,
    readonly timeoutMs: number,
  ) {
    super(`${phase} timed out after ${timeoutMs}ms`);
    this.name = "ShutdownPhaseTimeoutError";
  }
}

const defaultProcessTarget: ProcessLifecycleTarget = {
  on: (event, listener) => {
    process.on(event, listener);
  },
  off: (event, listener) => {
    process.off(event, listener);
  },
  exit: (code) => process.exit(code),
};

function closeServer(server: CloseableServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createTimeout(timeoutMs: number, callback: () => void): ReturnType<typeof setTimeout> {
  const timeout = setTimeout(callback, timeoutMs);
  timeout.unref?.();
  return timeout;
}

async function withTimeout(
  operation: Promise<void>,
  phase: string,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = createTimeout(timeoutMs, () =>
      reject(new ShutdownPhaseTimeoutError(phase, timeoutMs)),
    );
  });

  try {
    await Promise.race([operation, deadline]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function validateBudgets(budgets: ShutdownBudgets): void {
  for (const [name, value] of Object.entries(budgets)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Shutdown budget ${name} must be a positive finite number`);
    }
  }
  if (budgets.runtimeDisposalMs <= PLUGIN_UNLOAD_TIMEOUT_MS) {
    throw new Error(
      `Runtime disposal budget must exceed plugin unload timeout (${PLUGIN_UNLOAD_TIMEOUT_MS}ms)`,
    );
  }
  if (budgets.finalDeadlineMs <= budgets.requestDrainMs + budgets.runtimeDisposalMs) {
    throw new Error("Final shutdown deadline must exceed the combined phase budgets");
  }
}

/** Owns only this executable's process handlers; application factories install none. */
export function createServerProcessLifecycle({
  server,
  disposeRuntime,
  logger,
  processTarget = defaultProcessTarget,
  budgets: budgetOverrides = {},
}: ServerProcessLifecycleOptions): ServerProcessLifecycle {
  const budgets = { ...DEFAULT_SHUTDOWN_BUDGETS, ...budgetOverrides };
  validateBudgets(budgets);

  let installed = false;
  let shutdownPromise: Promise<void> | undefined;
  let exitRequested = false;

  const requestExit = (code: number): void => {
    if (exitRequested) return;
    exitRequested = true;
    processTarget.exit(code);
  };

  const shutdown = (signal: string, requestedExitCode: 0 | 1 = 0): Promise<void> => {
    if (shutdownPromise) {
      logger.info(`${signal} received; joining shutdown already in progress`);
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info(`${signal} received, shutting down...`, {
        requestDrainTimeoutMs: budgets.requestDrainMs,
        runtimeDisposalTimeoutMs: budgets.runtimeDisposalMs,
        finalDeadlineMs: budgets.finalDeadlineMs,
      });

      const finalDeadline = createTimeout(budgets.finalDeadlineMs, () => {
        logger.error(`Final shutdown deadline exceeded after ${budgets.finalDeadlineMs}ms`, {
          phase: "final-deadline",
        });
        requestExit(1);
      });
      const errors: unknown[] = [];

      const runPhase = async (
        phase: "request-drain" | "runtime-disposal",
        timeoutMs: number,
        operation: () => Promise<void>,
      ): Promise<boolean> => {
        logger.info(`Server shutdown ${phase} started`, { timeoutMs });
        try {
          await withTimeout(operation(), phase, timeoutMs);
          logger.info(`Server shutdown ${phase} completed`);
          return true;
        } catch (error) {
          errors.push(error);
          logger.error(`Server shutdown ${phase} failed: ${describeError(error)}`, {
            phase,
            timeoutMs,
          });
          return false;
        }
      };

      try {
        const requestsDrained = await runPhase("request-drain", budgets.requestDrainMs, () =>
          closeServer(server),
        );
        if (requestsDrained) {
          await runPhase("runtime-disposal", budgets.runtimeDisposalMs, disposeRuntime);
        } else {
          logger.error(
            "Request drain was not confirmed; forcing termination without disposing the shared runtime",
            { phase: "request-drain" },
          );
        }
      } finally {
        clearTimeout(finalDeadline);
      }

      if (errors.length > 0) {
        logger.error("Server shutdown completed with errors", { errorCount: errors.length });
        requestExit(1);
        return;
      }

      logger.info("Server closed");
      requestExit(requestedExitCode);
    })();

    return shutdownPromise;
  };

  const handlers: Record<string, (...args: unknown[]) => void> = {
    SIGTERM: () => void shutdown("SIGTERM"),
    SIGINT: () => void shutdown("SIGINT"),
    uncaughtException: (error) => {
      logger.error(`Uncaught exception: ${describeError(error)}`);
      requestExit(1);
    },
    unhandledRejection: (reason) => {
      logger.error(`Unhandled rejection: ${describeError(reason)}`);
      requestExit(1);
    },
  };

  return {
    install: () => {
      if (installed) return;
      for (const [event, handler] of Object.entries(handlers)) {
        processTarget.on(event, handler);
      }
      installed = true;
    },
    disposeHandlers: () => {
      if (!installed) return;
      for (const [event, handler] of Object.entries(handlers)) {
        processTarget.off(event, handler);
      }
      installed = false;
    },
    shutdown,
  };
}
