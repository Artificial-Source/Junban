import { hasPendingWebMigrations, runWebMigrations } from "./db/migrate-web.js";
import { TaskService } from "./core/tasks.js";
import { ProjectService } from "./core/projects.js";
import { TagService } from "./core/tags.js";
import { TemplateService } from "./core/templates.js";
import { SectionService } from "./core/sections.js";
import { StatsService } from "./core/stats.js";
import { ReminderDeliveryService } from "./core/reminder-delivery.js";
import { EventBus } from "./core/event-bus.js";
import { AppSettingsService } from "./core/app-settings.js";
import { TaskCommentService } from "./core/task-comments.js";
import { AiMemoryService } from "./ai/memories.js";
import { ChatSessionService } from "./ai/chat-sessions.js";
import { AiConfigurationService } from "./ai/configuration.js";
import { AiBackgroundWorkTracker } from "./ai/background-work.js";
import type { AiChatApplicationService } from "./ai/chat-application.js";
import type { WebAIRuntime } from "./bootstrap-web-ai-runtime.js";
import { PluginSettingsManager } from "./plugins/settings.js";
import { CommandRegistry } from "./plugins/command-registry.js";
import { UIRegistry } from "./plugins/ui-registry.js";
import {
  createPluginAPI,
  createPluginAPILifecycleController,
  type PluginAPILifecycleController,
} from "./plugins/api.js";
import { Plugin } from "./plugins/lifecycle.js";
import type { Permission } from "./plugins/types.js";
import { ToolRegistry } from "./ai/tools/registry.js";
import { loadDbFile, saveDbFile, saveDbMigrationBackup } from "./db/persistence.js";
import { SQLiteBackend } from "./storage/sqlite-backend.js";
import type { IStorage } from "./storage/interface.js";
import { createMutationTrackedStorage } from "./storage/mutation-tracked.js";
import {
  createApplicationLifecycle,
  type ApplicationShutdownAction,
} from "./application-lifecycle.js";
import { recordDiagnostic } from "./utils/diagnostics.js";
import { createLogger } from "./utils/logger.js";
import { isTauri } from "./utils/tauri.js";
import type { EventName, EventCallback } from "./core/event-bus.js";
import { BUILTIN_MANIFESTS, BUILTIN_PLUGIN_LOADERS } from "./plugins/builtin/registry.js";
import { measureAsync } from "./utils/perf.js";
import { PluginLifecycleCoordinator } from "./plugins/lifecycle-coordinator.js";
import { PLUGIN_LOAD_TIMEOUT_MS, PLUGIN_UNLOAD_TIMEOUT_MS } from "./config/defaults.js";
import { CompleteBackupApplicationService } from "./application/complete-backup.js";
import { CompleteBackupRuntimeBarrier } from "./application/complete-backup-runtime.js";
import { createCompleteBackupBarrierStorage } from "./storage/restore-barrier.js";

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
  reminderDeliveryService: ReminderDeliveryService;
  appSettingsService: AppSettingsService;
  taskCommentService: TaskCommentService;
  aiMemoryService: AiMemoryService;
  chatSessionService: ChatSessionService;
  aiConfigurationService: AiConfigurationService;
  aiBackgroundWork: AiBackgroundWorkTracker;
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
  getAIChatService: () => Promise<AiChatApplicationService>;
  completeBackupService: CompleteBackupApplicationService;
  completeBackupRuntime: CompleteBackupRuntimeBarrier;
  /** Immediately persist all direct-service mutations. */
  flush: () => Promise<void>;
  /** Reversible plugin drain/unload plus final persistence boundary. */
  prepareShutdown: (action: ApplicationShutdownAction) => Promise<void>;
  /** Reload the preparation snapshot before a native cancellation completes. */
  cancelShutdownPreparation: () => Promise<void>;
}

interface WebServicesRuntime {
  services: WebAppServices;
  dispose: () => Promise<void>;
}

let webServices: WebAppServices | null = null;
let webServicesPending: Promise<WebAppServices> | null = null;
let webServicesDispose: (() => Promise<void>) | null = null;
let webServicesDisposal: Promise<void> | null = null;

async function createWebServices(): Promise<WebServicesRuntime> {
  return measureAsync("junban:web-services-bootstrap", async () => {
    logger.info("Web bootstrap starting");
    const existingData = await loadDbFile();
    const { createWebDb } = await import("./db/client-web.js");
    const { db, sqlite } = await createWebDb(existingData ?? undefined);
    let migrationsChanged = false;
    try {
      const migrationPending = hasPendingWebMigrations(sqlite);
      if (existingData && migrationPending && isTauri()) {
        await saveDbMigrationBackup(existingData);
      }
      migrationsChanged = runWebMigrations(sqlite);
      if (migrationsChanged && isTauri()) {
        // Migration persistence is an immediate startup boundary, not a
        // best-effort debounced mutation. saveDbFile itself uses tmp/backup
        // promotion and restores the prior final image if promotion fails.
        await saveDbFile(sqlite.export());
      }
    } catch (err) {
      logger.error("Failed to migrate or persist web SQLite database", { error: String(err) });
      recordDiagnostic(
        "migration",
        "Failed to migrate or persist web SQLite database; startup was aborted",
        { error: String(err) },
        "error",
      );
      sqlite.close();
      throw err;
    }

    // The renderer shell owns the one native bridge. This runtime owns only
    // persistence and reversible direct-service preparation.
    const lifecycle = createApplicationLifecycle({
      write: async () => saveDbFile(sqlite.export()),
      tauri: false,
    });
    await lifecycle.start();
    logger.info("Web SQLite initialized", { hasExistingData: !!existingData, migrationsChanged });

    const storageBackend = new SQLiteBackend(db, {
      getRowsModified: () => sqlite.getRowsModified(),
    });
    const completeBackupRuntime = new CompleteBackupRuntimeBarrier();
    const trackedStorage: IStorage = createMutationTrackedStorage(storageBackend, lifecycle);
    const storage = createCompleteBackupBarrierStorage(trackedStorage, completeBackupRuntime);
    const cleanupStorage: IStorage = createMutationTrackedStorage(storageBackend, {
      reserveMutation: lifecycle.cleanupMutations.reserveMutation,
    });
    const reactivationStorage: IStorage = createMutationTrackedStorage(storageBackend, {
      reserveMutation: lifecycle.reactivationMutations.reserveMutation,
    });
    const backgroundStorage: IStorage = createMutationTrackedStorage(storageBackend, {
      reserveMutation: lifecycle.backgroundMutations.reserveMutation,
    });
    const foregroundStorage: IStorage = createMutationTrackedStorage(storageBackend, {
      reserveMutation: lifecycle.backgroundMutations.reserveMutation,
    });
    const tagService = new TagService(storage);
    const projectService = new ProjectService(storage);
    const eventBus = new EventBus();
    const taskService = new TaskService(storage, tagService, eventBus);
    const templateService = new TemplateService(storage, taskService);
    const sectionService = new SectionService(storage, eventBus);
    const statsService = new StatsService(storage);
    const reminderDeliveryService = new ReminderDeliveryService(storage);
    const directMutationOptions = {
      postCommit: lifecycle.flush,
      eventPublisher: eventBus,
    };
    const appSettingsService = new AppSettingsService(storage, directMutationOptions);
    const taskCommentService = new TaskCommentService(storage, taskService, directMutationOptions);
    const aiBackgroundWork = new AiBackgroundWorkTracker();
    let aiRuntime: WebAIRuntime | null = null;
    let aiRuntimePending: Promise<WebAIRuntime> | null = null;
    let aiChatService: AiChatApplicationService | null = null;
    const durableAiMutation = { postCommit: lifecycle.flush };
    const aiMemoryService = new AiMemoryService(storage, eventBus, durableAiMutation);
    const backgroundAiMemoryService = new AiMemoryService(
      backgroundStorage,
      eventBus,
      durableAiMutation,
    );
    const foregroundTagService = new TagService(foregroundStorage);
    const foregroundProjectService = new ProjectService(foregroundStorage);
    const foregroundTaskService = new TaskService(
      foregroundStorage,
      foregroundTagService,
      eventBus,
    );
    const foregroundAiMemoryService = new AiMemoryService(
      foregroundStorage,
      eventBus,
      durableAiMutation,
    );
    const chatSessionService = new ChatSessionService(
      storage,
      eventBus,
      durableAiMutation,
      aiBackgroundWork,
    );
    const aiConfigurationService = new AiConfigurationService(storage, eventBus, {
      postCommit: lifecycle.flush,
      invalidateChat: () => aiRuntime?.chatManager.clearSession(),
    });
    const {
      manager: settingsManager,
      cleanupWriter: cleanupSettingsWriter,
      reactivationWriter: reactivationSettingsWriter,
    } = PluginSettingsManager.createWithLifecycleWriters(
      storage,
      cleanupStorage,
      reactivationStorage,
    );
    const commandRegistry = new CommandRegistry();
    const uiRegistry = new UIRegistry();
    const pluginToolRegistry = new ToolRegistry();
    const pluginListeners = new Map<
      string,
      Array<{ event: EventName; callback: (...args: unknown[]) => void }>
    >();
    const pluginInstances = new Map<string, Plugin>();
    const pluginApiLifecycles = new Map<string, PluginAPILifecycleController>();
    const permissionTransitionGenerations = new Map<string, number>();
    const runtimeGenerations = new Map<string, number>();
    const pluginLifecycle = new PluginLifecycleCoordinator();
    let preparingShutdown = false;
    let shutdownPrepared = false;
    let shutdownActivePluginIds: string[] | null = null;
    let shutdownPreparationPending: Promise<void> | null = null;
    let shutdownCancellationPending: Promise<void> | null = null;
    let shutdownRestorationRequired = false;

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
      pluginApiLifecycles.get(pluginId)?.invalidate();
      const generation = (runtimeGenerations.get(pluginId) ?? 0) + 1;
      runtimeGenerations.set(pluginId, generation);
      return generation;
    };

    const assertPluginRuntimeCurrent = (
      pluginId: string,
      generation: number,
      reactivating = false,
    ): void => {
      if (
        runtimeGenerations.get(pluginId) !== generation ||
        !["loading", "active"].includes(pluginLifecycle.getState(pluginId)) ||
        (preparingShutdown && !reactivating)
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
          pluginApiLifecycles.get(pluginId)?.assertActive();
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
          pluginApiLifecycles.get(pluginId)?.assertActive();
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
          pluginApiLifecycles.get(pluginId)?.assertActive();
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
          pluginApiLifecycles.get(pluginId)?.assertActive();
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

      pluginApiLifecycles.get(pluginId)?.beginUnload();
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

      pluginApiLifecycles.get(pluginId)?.invalidate();
      pluginApiLifecycles.delete(pluginId);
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
      reactivating = false,
    ): Promise<void> => {
      const builtinPlugin = builtinPlugins.find((plugin) => plugin.id === pluginId);
      if (!builtinPlugin) {
        return;
      }
      assertPluginRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
      if (builtinPlugin.enabled) {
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
            const apiLifecycle = createPluginAPILifecycleController({
              assertActive: () => {
                assertPluginRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
              },
              reactivating,
            });
            pluginApiLifecycles.set(pluginId, apiLifecycle);
            const api = createPluginAPI({
              pluginId,
              permissions: builtinPlugin.permissions,
              taskService,
              projectService,
              tagService,
              eventBus,
              settingsManager,
              cleanupSettingsWriter,
              reactivationSettingsWriter,
              commandRegistry,
              uiRegistry,
              settingDefinitions: builtinPlugin.settings,
              toolRegistry: pluginToolRegistry,
              onEventListenerRegistered: (event, callback) => {
                trackPluginListener(pluginId, event, callback as EventCallback<EventName>);
              },
              lifecycle: apiLifecycle,
            });

            plugin.app = api;
            plugin.settings = api.settings;
            await runPluginHookWithTimeout(pluginId, () => plugin.onLoad(), PLUGIN_LOAD_TIMEOUT_MS);
            assertPluginRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
            // End the quiescence bypass before any retained callback can run.
            apiLifecycle.completeLoad();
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
        pluginApiLifecycles.get(pluginId)?.invalidate();
        pluginApiLifecycles.delete(pluginId);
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

    const assertAcceptingPluginTransitions = (): void => {
      if (preparingShutdown) {
        throw new Error("The application runtime is preparing to shut down");
      }
    };

    const loadBuiltinPlugin = (
      pluginId: string,
      propagateError = false,
      reactivating = false,
    ): Promise<void> => {
      let runtimeGeneration = 0;
      return pluginLifecycle.transition(pluginId, {
        key: reactivating ? "reactivate" : "load",
        transitionState: "loading",
        onEnqueue: () => {
          runtimeGeneration = invalidatePluginRuntime(pluginId);
        },
        run: () =>
          loadBuiltinPluginRuntime(pluginId, runtimeGeneration, propagateError, reactivating),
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
      assertAcceptingPluginTransitions();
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
          } catch (loadError) {
            if (isLatestPermissionTransition(pluginId, generation)) {
              try {
                if (previousPermissions === null) {
                  storage.deletePluginPermissions(pluginId);
                } else {
                  storage.setPluginPermissions(pluginId, previousPermissions);
                }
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
      assertAcceptingPluginTransitions();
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
        },
        successState: "inactive",
        failureState: "failed",
      });
    };

    const toggleBuiltinPlugin = async (pluginId: string): Promise<void> => {
      assertAcceptingPluginTransitions();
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

    const getAIChatService = async (): Promise<AiChatApplicationService> => {
      if (aiChatService) return aiChatService;
      const [runtime, { AiChatApplicationService }] = await Promise.all([
        getAIRuntime(),
        import("./ai/chat-application.js"),
      ]);
      aiChatService = new AiChatApplicationService({
        storage,
        taskService,
        projectService,
        tagService,
        statsService,
        aiMemoryService,
        backgroundAiMemoryService,
        foregroundServices: {
          storage: foregroundStorage,
          taskService: foregroundTaskService,
          projectService: foregroundProjectService,
          tagService: foregroundTagService,
          statsService: new StatsService(foregroundStorage),
          aiMemoryService: foregroundAiMemoryService,
        },
        chatSessionService,
        chatManager: runtime.chatManager,
        aiProviderRegistry: runtime.aiProviderRegistry,
        toolRegistry: runtime.toolRegistry,
        postCommit: lifecycle.flush,
      });
      return aiChatService;
    };

    await Promise.all(builtinPlugins.map((builtinPlugin) => loadBuiltinPlugin(builtinPlugin.id)));

    const prepareShutdown = (_action: ApplicationShutdownAction): Promise<void> => {
      if (shutdownPreparationPending) return shutdownPreparationPending;
      if (shutdownCancellationPending) {
        return shutdownCancellationPending.then(() => prepareShutdown(_action));
      }
      if (shutdownPrepared) return Promise.resolve();
      if (shutdownRestorationRequired) {
        return Promise.reject(
          new Error(
            "Shutdown cancellation restoration is incomplete; retry cancellation before shutdown",
          ),
        );
      }

      // Snapshot only activations that were live at the synchronous acceptance
      // boundary. A canceled native handshake restores this exact set.
      preparingShutdown = true;
      shutdownRestorationRequired = false;
      shutdownActivePluginIds = builtinPlugins
        .filter((plugin) => plugin.enabled)
        .map((plugin) => plugin.id);
      // Ordinary mutations stop synchronously. Accepted extraction uses only
      // its narrow background writer and must drain before the final flush.
      aiBackgroundWork.quiesce();
      lifecycle.quiesce();
      for (const plugin of builtinPlugins) invalidatePluginRuntime(plugin.id);
      const preparation = (async () => {
        await aiBackgroundWork.drain();
        const snapshotUnloadResults = await Promise.allSettled(
          shutdownActivePluginIds!.map((pluginId) => unloadBuiltinPlugin(pluginId)),
        );
        await pluginLifecycle.drain();

        const postSnapshotActivePluginIds = builtinPlugins
          .filter((plugin) => plugin.enabled)
          .map((plugin) => plugin.id);
        const postSnapshotUnloadResults = await Promise.allSettled(
          postSnapshotActivePluginIds.map((pluginId) => unloadBuiltinPlugin(pluginId)),
        );
        await pluginLifecycle.drain();

        const unloadErrors = [...snapshotUnloadResults, ...postSnapshotUnloadResults].flatMap(
          (result) => (result.status === "rejected" ? [result.reason] : []),
        );
        if (unloadErrors.length > 0) {
          throw new AggregateError(unloadErrors, "Plugin shutdown preparation failed");
        }
        // Include every unload-owned final state write before acknowledging native exit.
        await lifecycle.flush();
        shutdownPrepared = true;
      })().catch((error: unknown) => {
        shutdownRestorationRequired = true;
        throw error;
      });
      shutdownPreparationPending = preparation.finally(() => {
        shutdownPreparationPending = null;
      });
      return shutdownPreparationPending;
    };

    const cancelShutdownPreparation = (): Promise<void> => {
      if (shutdownCancellationPending) return shutdownCancellationPending;
      if (!preparingShutdown && !shutdownPrepared && !shutdownPreparationPending) {
        return Promise.resolve();
      }

      const activePluginIds = [...(shutdownActivePluginIds ?? [])];
      const preparation = shutdownPreparationPending;
      const cancellation = (async () => {
        await preparation?.catch(() => undefined);

        // Ordinary storage remains quiesced. Only the API controller created
        // for these onLoad calls can reach the reactivation write reservation.
        const reloadResults = await Promise.allSettled(
          activePluginIds.map(async (pluginId) => {
            const plugin = requireBuiltinPlugin(pluginId);
            if (!plugin.enabled) await loadBuiltinPlugin(pluginId, true, true);
            if (!plugin.enabled) {
              throw new Error(
                `Plugin "${pluginId}" did not reactivate after shutdown cancellation`,
              );
            }
          }),
        );
        const reloadErrors = reloadResults.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (reloadErrors.length > 0) {
          shutdownRestorationRequired = true;
          throw new AggregateError(
            reloadErrors,
            "Shutdown cancellation only partially restored active plugins",
          );
        }

        shutdownRestorationRequired = false;
        preparingShutdown = false;
        shutdownPrepared = false;
        shutdownActivePluginIds = null;
        lifecycle.resume();
        aiBackgroundWork.resume();
      })();
      shutdownCancellationPending = cancellation.finally(() => {
        shutdownCancellationPending = null;
      });
      return shutdownCancellationPending;
    };

    const completeBackupService = new CompleteBackupApplicationService(cleanupStorage, {
      runtime: completeBackupRuntime,
      prepareRestore: () => prepareShutdown("restart"),
      cancelRestorePreparation: cancelShutdownPreparation,
    });

    let disposed = false;
    const dispose = async (): Promise<void> => {
      if (disposed) return;
      await prepareShutdown("quit");
      pluginLifecycle.close();
      await lifecycle.dispose();
      // Closing sql.js is irreversible and intentionally occurs only after the
      // caller commits runtime disposal, never during native preparation.
      sqlite.close();
      disposed = true;
    };

    return {
      services: {
        taskService,
        projectService,
        tagService,
        templateService,
        sectionService,
        statsService,
        reminderDeliveryService,
        appSettingsService,
        taskCommentService,
        aiMemoryService,
        chatSessionService,
        aiConfigurationService,
        aiBackgroundWork,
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
        getAIChatService,
        completeBackupService,
        completeBackupRuntime,
        flush: lifecycle.flush,
        prepareShutdown,
        cancelShutdownPreparation,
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
  let dispose = webServicesDispose;
  webServicesDisposal = (async () => {
    if (!currentAtStart && pendingAtStart) {
      await pendingAtStart;
      dispose = webServicesDispose;
    }

    // Fail closed: do not clear or close the runtime until every dirty revision
    // has reached AppData successfully.
    await dispose?.();
    webServices = null;
    webServicesPending = null;
    webServicesDispose = null;
  })().finally(() => {
    webServicesDisposal = null;
  });

  return webServicesDisposal;
}
