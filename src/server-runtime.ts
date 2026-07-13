import type { AppServices } from "./bootstrap.js";

export interface ServerRuntimeHandle {
  readonly services: AppServices;
  dispose: () => Promise<void>;
}

export type DisposeServerServices = (services: AppServices) => void | Promise<void>;

async function disposeServerServices(services: AppServices): Promise<void> {
  try {
    services.aiBackgroundWork?.quiesce();
    await services.aiBackgroundWork?.drain();
    await services.pluginLoader.prepareShutdown();
    await services.pluginLoader.dispose();
  } finally {
    try {
      services.eventBus.clear();
    } finally {
      services.closeStorage?.();
    }
  }
}

/**
 * Create the lifecycle handle for a service graph owned by the server bootstrap.
 * Applications that receive runtime.services borrow it and never dispose it.
 */
export function createServerRuntime(
  services: AppServices,
  disposeServices: DisposeServerServices = disposeServerServices,
): ServerRuntimeHandle {
  let disposal: Promise<void> | undefined;

  return {
    services,
    dispose: () => {
      disposal ??= (async () => disposeServices(services))();
      return disposal;
    },
  };
}
