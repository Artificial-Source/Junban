import { runWebMigrations } from "./db/migrate-web.js";
import { TaskService } from "./core/tasks.js";
import { ProjectService } from "./core/projects.js";
import { TagService } from "./core/tags.js";
import { TemplateService } from "./core/templates.js";
import { SectionService } from "./core/sections.js";
import { StatsService } from "./core/stats.js";
import { EventBus } from "./core/event-bus.js";
import type { WebAIRuntime } from "./bootstrap-web-ai-runtime.js";
import { PluginSettingsManager } from "./plugins/settings.js";
import { CommandRegistry } from "./plugins/command-registry.js";
import { UIRegistry } from "./plugins/ui-registry.js";
import { createPluginAPI } from "./plugins/api.js";
import { Plugin } from "./plugins/lifecycle.js";
import type { Permission } from "./plugins/types.js";
import { ToolRegistry } from "./ai/tools/registry.js";
import { loadDbFile, saveDbFile } from "./db/persistence.js";
import { SQLiteBackend } from "./storage/sqlite-backend.js";
import type { IStorage } from "./storage/interface.js";
import { recordDiagnostic } from "./utils/diagnostics.js";
import { createLogger } from "./utils/logger.js";
import { isTauri } from "./utils/tauri.js";
import type { EventName, EventCallback } from "./core/event-bus.js";
import { BUILTIN_MANIFESTS, BUILTIN_PLUGIN_LOADERS } from "./plugins/builtin/registry.js";
import { measureAsync } from "./utils/perf.js";
import { PluginLifecycleCoordinator } from "./plugins/lifecycle-coordinator.js";
import { PLUGIN_LOAD_TIMEOUT_MS, PLUGIN_UNLOAD_TIMEOUT_MS } from "./config/defaults.js";

const logger = createLogger("bootstrap-web");

async function runPluginHookWithTimeout(
  pluginId: string,
  hook: () => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`Plugin "${pluginId}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([hook(), timeoutPromise]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

// Web/Tauri mode always uses SQLite (sql.js in browser has no filesystem access).
// Markdown storage requires Node.js for file I/O.

export interface WebAppServices {
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  templateService: TemplateService;
  sectionService: SectionService;
  statsService: StatsService;
  eventBus: EventBus;
  settingsManager: PluginSettingsManager;
  commandRegistry: CommandRegistry;
  uiRegistry: UIRegistry;
  storage: IStorage;
  builtinPlugins: Array<{
    id: string;
    name: string;
    version: string;
    author: string;
    description: string;
    enabled: boolean;
    permissions: Permission[];
    settings: import("./plugins/types.js").SettingDefinition[];
    builtin: true;
    icon?: string;
  }>;
  approveBuiltinPlugin: (pluginId: string, permissions: string[]) => Promise<void>;
  revokeBuiltinPlugin: (pluginId: string) => Promise<void>;
  toggleBuiltinPlugin: (pluginId: string) => Promise<void>;
  getAIRuntime: () => Promise<WebAIRuntime>;
  save: () => void;
  /** Immediately persist the current sql.js image. Intended for explicit lifecycle boundaries. */
  flush: () => Promise<void>;
}

interface WebServicesRuntime {
  services: WebAppServices;
  dispose: () => Promise<void>;
}

interface WebDbWriteCoordinator {
  markDirty: () => void;
  flush: () => Promise<void>;
  dispose: () => Promise<void>;
}

let webServices: WebAppServices | null = null;
let webServicesPending: Promise<WebAppServices> | null = null;
let webServicesDispose: (() => Promise<void>) | null = null;
let webServicesDisposal: Promise<void> | null = null;

function createWebDbWriteCoordinator(
  write: () => Promise<void>,
  onError: (error: unknown) => void,
  debounceMs: number,
): WebDbWriteCoordinator {
  let dirty = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writeTail: Promise<void> = Promise.resolve();

  const cancelTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const enqueueWrite = (): Promise<void> => {
    const operation = writeTail.then(async () => {
      if (!dirty) return;

      dirty = false;
      try {
        await write();
      } catch (error) {
        dirty = true;
        armTimer();
        throw error;
      }
    });
    writeTail = operation.catch(() => undefined);
    return operation;
  };

  const runScheduledWrite = (): void => {
    timer = undefined;
    void enqueueWrite().catch(onError);
  };

  function armTimer(reset = false): void {
    if (stopped) return;
    if (reset) cancelTimer();
    timer ??= setTimeout(runScheduledWrite, debounceMs);
  }

  return {
    markDirty: () => {
      if (stopped) return;
      dirty = true;
      armTimer(true);
    },
    flush: async () => {
      if (stopped) {
        throw new Error("Cannot flush a disposed web database runtime");
      }
      cancelTimer();
      dirty = true;
      await enqueueWrite();
    },
    dispose: async () => {
      stopped = true;
      cancelTimer();
      await writeTail;
    },
  };
}

async function createWebServices(): Promise<WebServicesRuntime> {
  return measureAsync("junban:web-services-bootstrap", async () => {
    logger.info("Web bootstrap starting");
    const existingData = await loadDbFile();
    const { createWebDb } = await import("./db/client-web.js");
    const { db, sqlite } = await createWebDb(existingData ?? undefined);
    const writeCoordinator = createWebDbWriteCoordinator(
      async () => saveDbFile(sqlite.export()),
      (error) => logger.error("Failed to save DB", { error: String(error) }),
      500,
    );
    const migrationsChanged = runWebMigrations(sqlite);
    if (migrationsChanged && isTauri()) {
      writeCoordinator.markDirty();
      await writeCoordinator.flush().catch((err: unknown) => {
        logger.error("Failed to persist web SQLite migrations", { error: String(err) });
        recordDiagnostic(
          "migration",
          "Failed to persist web SQLite migrations",
          { error: String(err) },
          "error",
        );
      });
    }
    logger.info("Web SQLite initialized", { hasExistingData: !!existingData, migrationsChanged });

    const storage: IStorage = new SQLiteBackend(db, {
      getRowsModified: () => sqlite.getRowsModified(),
    });
    const tagService = new TagService(storage);
    const projectService = new ProjectService(storage);
    const eventBus = new EventBus();
    const taskService = new TaskService(storage, tagService, eventBus);
    const templateService = new TemplateService(storage, taskService);
    const sectionService = new SectionService(storage, eventBus);
    const statsService = new StatsService(storage);
    const settingsManager = new PluginSettingsManager(storage);
    const commandRegistry = new CommandRegistry();
    const uiRegistry = new UIRegistry();
    const pluginToolRegistry = new ToolRegistry();
    let aiRuntime: WebAIRuntime | null = null;
    let aiRuntimePending: Promise<WebAIRuntime> | null = null;
    const pluginListeners = new Map<
      string,
      Array<{ event: EventName; callback: (...args: unknown[]) => void }>
    >();
    const pluginInstances = new Map<string, Plugin>();
    const permissionTransitionGenerations = new Map<string, number>();
    const runtimeGenerations = new Map<string, number>();
    const pluginLifecycle = new PluginLifecycleCoordinator();

    const builtinPlugins: WebAppServices["builtinPlugins"] = BUILTIN_MANIFESTS.map((manifest) => ({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      enabled: false,
      permissions: manifest.permissions as Permission[],
      settings: manifest.settings,
      builtin: true,
      icon: manifest.icon,
    }));
    for (const plugin of builtinPlugins) pluginLifecycle.register(plugin.id);

    const requireBuiltinPlugin = (pluginId: string) => {
      const plugin = builtinPlugins.find((candidate) => candidate.id === pluginId);
      if (!plugin) throw new Error("Plugin not found");
      return plugin;
    };

    const invalidatePluginRuntime = (pluginId: string): number => {
      const generation = (runtimeGenerations.get(pluginId) ?? 0) + 1;
      runtimeGenerations.set(pluginId, generation);
      return generation;
    };

    const assertPluginRuntimeCurrent = (pluginId: string, generation: number): void => {
      if (
        runtimeGenerations.get(pluginId) !== generation ||
        !["loading", "active"].includes(pluginLifecycle.getState(pluginId))
      ) {
        throw new Error(`Plugin "${pluginId}" lifecycle activation is no longer current`);
      }
    };

    const trackPluginListener = <E extends EventName>(
      pluginId: string,
      event: E,
      callback: EventCallback<E>,
    ): void => {
      const listeners = pluginListeners.get(pluginId) ?? [];
      listeners.push({ event, callback: callback as (...args: unknown[]) => void });
      pluginListeners.set(pluginId, listeners);
    };

    const removePluginListeners = (pluginId: string): void => {
      const listeners = pluginListeners.get(pluginId);
      if (!listeners) return;

      for (const { event, callback } of listeners) {
        eventBus.off(event, callback);
      }
      pluginListeners.delete(pluginId);
    };

    const registerTaskHooks = (
      pluginId: string,
      plugin: Plugin,
      permissions: Permission[],
    ): void => {
      if (!permissions.includes("task:read")) {
        return;
      }

      if (typeof plugin.onTaskCreate === "function") {
        const callback: EventCallback<"task:create"> = (task) => {
          void Promise.resolve(plugin.onTaskCreate?.(task)).catch((err: unknown) => {
            logger.error("Built-in plugin hook failed in web bootstrap", {
              pluginId,
              hookName: "onTaskCreate",
              error: err instanceof Error ? err.message : String(err),
            });
          });
        };
        eventBus.on("task:create", callback);
        trackPluginListener(pluginId, "task:create", callback);
      }

      if (typeof plugin.onTaskComplete === "function") {
        const callback: EventCallback<"task:complete"> = (task) => {
          void Promise.resolve(plugin.onTaskComplete?.(task)).catch((err: unknown) => {
            logger.error("Built-in plugin hook failed in web bootstrap", {
              pluginId,
              hookName: "onTaskComplete",
              error: err instanceof Error ? err.message : String(err),
            });
          });
        };
        eventBus.on("task:complete", callback);
        trackPluginListener(pluginId, "task:complete", callback);
      }

      if (typeof plugin.onTaskUpdate === "function") {
        const callback: EventCallback<"task:update"> = (payload) => {
          void Promise.resolve(plugin.onTaskUpdate?.(payload.task, payload.changes)).catch(
            (err: unknown) => {
              logger.error("Built-in plugin hook failed in web bootstrap", {
                pluginId,
                hookName: "onTaskUpdate",
                error: err instanceof Error ? err.message : String(err),
              });
            },
          );
        };
        eventBus.on("task:update", callback);
        trackPluginListener(pluginId, "task:update", callback);
      }

      if (typeof plugin.onTaskDelete === "function") {
        const callback: EventCallback<"task:delete"> = (task) => {
          void Promise.resolve(plugin.onTaskDelete?.(task)).catch((err: unknown) => {
            logger.error("Built-in plugin hook failed in web bootstrap", {
              pluginId,
              hookName: "onTaskDelete",
              error: err instanceof Error ? err.message : String(err),
            });
          });
        };
        eventBus.on("task:delete", callback);
        trackPluginListener(pluginId, "task:delete", callback);
      }
    };

    const unloadBuiltinPluginRuntime = async (pluginId: string): Promise<void> => {
      const builtinPlugin = builtinPlugins.find((plugin) => plugin.id === pluginId);
      const instance = pluginInstances.get(pluginId);
      if (!builtinPlugin || !builtinPlugin.enabled || !instance) {
        return;
      }

      try {
        await runPluginHookWithTimeout(
          pluginId,
          () => instance.onUnload(),
          PLUGIN_UNLOAD_TIMEOUT_MS,
        );
      } catch (err: unknown) {
        logger.error("Failed to unload built-in plugin in web bootstrap", {
          pluginId,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      removePluginListeners(pluginId);
      commandRegistry.unregisterByPlugin(pluginId);
      uiRegistry.removeByPlugin(pluginId);
      aiRuntime?.aiProviderRegistry.unregisterByPlugin(pluginId);
      pluginToolRegistry.unregisterBySource(pluginId);
      aiRuntime?.toolRegistry.unregisterBySource(pluginId);
      pluginInstances.delete(pluginId);
      builtinPlugin.enabled = false;
    };

    const loadBuiltinPluginRuntime = async (
      pluginId: string,
      runtimeGeneration: number,
      propagateError = false,
    ): Promise<void> => {
      const builtinPlugin = builtinPlugins.find((plugin) => plugin.id === pluginId);
      if (!builtinPlugin || builtinPlugin.enabled) {
        return;
      }

      const approvedPermissions = storage.getPluginPermissions(pluginId);
      if (approvedPermissions === null) {
        return;
      }

      const loader = BUILTIN_PLUGIN_LOADERS[pluginId];
      if (!loader) {
        logger.warn("No built-in plugin loader registered", { pluginId });
        return;
      }

      try {
        await settingsManager.load(pluginId);

        await measureAsync(
          "junban:builtin-plugin-load",
          async () => {
            const module = await loader();
            const PluginClass = module.default;
            const plugin = new PluginClass();
            const api = createPluginAPI({
              pluginId,
              permissions: builtinPlugin.permissions,
              taskService,
              projectService,
              tagService,
              eventBus,
              settingsManager,
              commandRegistry,
              uiRegistry,
              settingDefinitions: builtinPlugin.settings,
              toolRegistry: pluginToolRegistry,
              onEventListenerRegistered: (event, callback) => {
                trackPluginListener(pluginId, event, callback as EventCallback<EventName>);
              },
              assertLifecycleActive: () => {
                assertPluginRuntimeCurrent(pluginId, runtimeGeneration);
              },
            });

            plugin.app = api;
            plugin.settings = api.settings;
            await runPluginHookWithTimeout(pluginId, () => plugin.onLoad(), PLUGIN_LOAD_TIMEOUT_MS);
            assertPluginRuntimeCurrent(pluginId, runtimeGeneration);
            registerTaskHooks(pluginId, plugin, builtinPlugin.permissions);
            pluginInstances.set(pluginId, plugin);
            builtinPlugin.enabled = true;

            if (aiRuntime) {
              for (const definition of pluginToolRegistry.getDefinitions()) {
                const registered = pluginToolRegistry.get(definition.name);
                if (!registered) continue;
                if (aiRuntime.toolRegistry.has(definition.name)) continue;
                aiRuntime.toolRegistry.register(
                  registered.definition,
                  registered.executor,
                  registered.source,
                );
              }
            }
          },
          { pluginId },
        );
      } catch (err: unknown) {
        if (runtimeGenerations.get(pluginId) === runtimeGeneration) {
          invalidatePluginRuntime(pluginId);
        }
        removePluginListeners(pluginId);
        commandRegistry.unregisterByPlugin(pluginId);
        uiRegistry.removeByPlugin(pluginId);
        aiRuntime?.aiProviderRegistry.unregisterByPlugin(pluginId);
        pluginToolRegistry.unregisterBySource(pluginId);
        aiRuntime?.toolRegistry.unregisterBySource(pluginId);
        pluginInstances.delete(pluginId);
        builtinPlugin.enabled = false;
        logger.error("Failed to initialize built-in plugin in web bootstrap", {
          pluginId,
          error: err instanceof Error ? err.message : String(err),
        });
        if (propagateError) {
          throw err;
        }
      }
    };

    const beginPermissionTransition = (pluginId: string): number => {
      const generation = (permissionTransitionGenerations.get(pluginId) ?? 0) + 1;
      permissionTransitionGenerations.set(pluginId, generation);
      return generation;
    };

    const isLatestPermissionTransition = (pluginId: string, generation: number): boolean =>
      permissionTransitionGenerations.get(pluginId) === generation;

    const loadBuiltinPlugin = (pluginId: string, propagateError = false): Promise<void> => {
      let runtimeGeneration = 0;
      return pluginLifecycle.transition(pluginId, {
        key: "load",
        transitionState: "loading",
        onEnqueue: () => {
          runtimeGeneration = invalidatePluginRuntime(pluginId);
        },
        run: () => loadBuiltinPluginRuntime(pluginId, runtimeGeneration, propagateError),
        successState: () =>
          builtinPlugins.find((plugin) => plugin.id === pluginId)?.enabled ? "active" : "inactive",
        failureState: "failed",
      });
    };

    const unloadBuiltinPlugin = (pluginId: string): Promise<void> =>
      pluginLifecycle.transition(pluginId, {
        key: "unload",
        transitionState: "unloading",
        onEnqueue: () => {
          invalidatePluginRuntime(pluginId);
        },
        run: () => unloadBuiltinPluginRuntime(pluginId),
        successState: "inactive",
        failureState: "failed",
      });

    const approveBuiltinPlugin = (pluginId: string, permissions: string[]): Promise<void> => {
      requireBuiltinPlugin(pluginId);
      let generation = 0;
      let runtimeGeneration = 0;
      const approvedPermissions = [...permissions];
      const approvalKey = JSON.stringify([...approvedPermissions].sort());
      const currentPermissions = storage.getPluginPermissions(pluginId);
      if (
        !pluginLifecycle.hasPending(pluginId) &&
        pluginLifecycle.getState(pluginId) === "active" &&
        currentPermissions !== null &&
        JSON.stringify([...currentPermissions].sort()) === approvalKey
      ) {
        return Promise.resolve();
      }
      return pluginLifecycle.transition(pluginId, {
        key: `approve:${approvalKey}`,
        transitionState: "loading",
        onEnqueue: () => {
          invalidatePluginRuntime(pluginId);
        },
        run: async () => {
          generation = beginPermissionTransition(pluginId);
          runtimeGeneration = invalidatePluginRuntime(pluginId);
          const previousPermissions = storage.getPluginPermissions(pluginId);
          const builtinPlugin = builtinPlugins.find((plugin) => plugin.id === pluginId);
          if (builtinPlugin?.enabled) {
            await unloadBuiltinPluginRuntime(pluginId);
          }
          storage.setPluginPermissions(pluginId, approvedPermissions);

          try {
            await loadBuiltinPluginRuntime(pluginId, runtimeGeneration, true);
            if (isLatestPermissionTransition(pluginId, generation)) save();
          } catch (loadError) {
            if (isLatestPermissionTransition(pluginId, generation)) {
              try {
                if (previousPermissions === null) {
                  storage.deletePluginPermissions(pluginId);
                } else {
                  storage.setPluginPermissions(pluginId, previousPermissions);
                }
                save();
              } catch (rollbackError) {
                logger.error(
                  "Failed to restore built-in plugin permissions after activation failed",
                  {
                    pluginId,
                    error:
                      rollbackError instanceof Error
                        ? rollbackError.message
                        : String(rollbackError),
                  },
                );
              }
            }
            throw loadError;
          }
        },
        successState: () =>
          builtinPlugins.find((plugin) => plugin.id === pluginId)?.enabled ? "active" : "inactive",
        failureState: "failed",
      });
    };

    const revokeBuiltinPlugin = (pluginId: string): Promise<void> => {
      requireBuiltinPlugin(pluginId);
      if (
        !pluginLifecycle.hasPending(pluginId) &&
        pluginLifecycle.getState(pluginId) === "inactive" &&
        storage.getPluginPermissions(pluginId) === null
      ) {
        return Promise.resolve();
      }
      let generation = 0;
      return pluginLifecycle.transition(pluginId, {
        key: "revoke",
        transitionState: "unloading",
        onEnqueue: () => {
          invalidatePluginRuntime(pluginId);
        },
        run: async () => {
          generation = beginPermissionTransition(pluginId);
          await unloadBuiltinPluginRuntime(pluginId);
          if (!isLatestPermissionTransition(pluginId, generation)) return;
          storage.deletePluginPermissions(pluginId);
          save();
        },
        successState: "inactive",
        failureState: "failed",
      });
    };

    const toggleBuiltinPlugin = async (pluginId: string): Promise<void> => {
      const builtinPlugin = builtinPlugins.find((plugin) => plugin.id === pluginId);
      if (!builtinPlugin) {
        throw new Error("Plugin not found");
      }

      if (builtinPlugin.enabled) {
        await revokeBuiltinPlugin(pluginId);
        return;
      }

      await approveBuiltinPlugin(pluginId, builtinPlugin.permissions);
    };

    const getAIRuntime = async (): Promise<WebAIRuntime> => {
      if (aiRuntime) return aiRuntime;
      if (aiRuntimePending) return aiRuntimePending;

      aiRuntimePending = (async () => {
        try {
          const { createWebAIRuntime } = await import("./bootstrap-web-ai-runtime.js");
          aiRuntime = await createWebAIRuntime();

          for (const definition of pluginToolRegistry.getDefinitions()) {
            const registered = pluginToolRegistry.get(definition.name);
            if (!registered) continue;
            if (aiRuntime.toolRegistry.has(definition.name)) continue;
            aiRuntime.toolRegistry.register(
              registered.definition,
              registered.executor,
              registered.source,
            );
          }

          return aiRuntime;
        } finally {
          aiRuntimePending = null;
        }
      })();

      return aiRuntimePending;
    };

    // Auto-save DB to Tauri FS after mutations (debounced and serialized).
    const save = writeCoordinator.markDirty;
    const flush = writeCoordinator.flush;

    eventBus.on("task:create", save);
    eventBus.on("task:complete", save);
    eventBus.on("task:update", save);
    eventBus.on("task:delete", save);
    eventBus.on("task:reorder", save);
    eventBus.on("section:create", save);
    eventBus.on("section:update", save);
    eventBus.on("section:delete", save);
    eventBus.on("section:reorder", save);

    await Promise.all(builtinPlugins.map((builtinPlugin) => loadBuiltinPlugin(builtinPlugin.id)));

    const flushForBrowserLifecycle = (): void => {
      void flush().catch((err: unknown) => {
        logger.error("Failed to persist DB during browser lifecycle event", {
          error: String(err),
        });
      });
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") {
        flushForBrowserLifecycle();
      }
    };
    const handleBeforeUnload = (): void => {
      flushForBrowserLifecycle();
    };

    // Flush DB to disk on window close
    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let disposed = false;
    const dispose = async (): Promise<void> => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      for (const plugin of builtinPlugins) invalidatePluginRuntime(plugin.id);
      await Promise.allSettled(builtinPlugins.map((plugin) => unloadBuiltinPlugin(plugin.id)));
      pluginLifecycle.close();
      await writeCoordinator.dispose();
      sqlite.close();
    };

    return {
      services: {
        taskService,
        projectService,
        tagService,
        templateService,
        sectionService,
        statsService,
        eventBus,
        settingsManager,
        commandRegistry,
        uiRegistry,
        storage,
        builtinPlugins,
        approveBuiltinPlugin,
        revokeBuiltinPlugin,
        toggleBuiltinPlugin,
        getAIRuntime,
        save,
        flush,
      },
      dispose,
    };
  });
}

export async function bootstrapWeb(): Promise<WebAppServices> {
  if (webServicesDisposal) await webServicesDisposal;
  if (webServices) return webServices;
  if (webServicesPending) return webServicesPending;

  webServicesPending = (async () => {
    try {
      const created = await createWebServices();
      webServices = created.services;
      webServicesDispose = created.dispose;
      return created.services;
    } finally {
      webServicesPending = null;
    }
  })();

  return webServicesPending;
}

/**
 * Shared teardown boundary for the direct-service runtime. Public callers use
 * the facade in `ui/api/direct-services.ts`, which gates recreation on this
 * same disposal state.
 */
export function disposeServices(): Promise<void> {
  if (webServicesDisposal) return webServicesDisposal;

  const pendingAtStart = webServicesPending;
  const currentAtStart = webServices;
  const disposeAtStart = webServicesDispose;
  webServicesDisposal = (async () => {
    let dispose = disposeAtStart;
    if (!currentAtStart && pendingAtStart) {
      await pendingAtStart;
      dispose = webServicesDispose;
    }

    webServices = null;
    webServicesPending = null;
    webServicesDispose = null;
    await dispose?.();
  })().finally(() => {
    webServicesDisposal = null;
  });

  return webServicesDisposal;
}
