import type { z } from "zod";
import type { Permission, SettingDefinition } from "./types.js";
import { createLogger } from "../utils/logger.js";
import { sanitizeUrlForLogging } from "../utils/url-sanitizer.js";
import {
  CreateProjectInput,
  CreateTagInput,
  CreateTaskInput,
  UpdateProjectInput,
  UpdateTaskInput,
  type CreateTaskInput as CreateTaskInputType,
  type UpdateTaskInput as UpdateTaskInputType,
} from "../core/types.js";
import type { TaskService } from "../core/tasks.js";
import type { ProjectService } from "../core/projects.js";
import type { TagService } from "../core/tags.js";
import type { TaskFilter } from "../core/filters.js";
import type { EventBus, EventName, EventCallback } from "../core/event-bus.js";
import type {
  PluginSettingsManager,
  PluginSettingsMutationWriter,
} from "./settings.js";
import type { CommandRegistry } from "./command-registry.js";
import type { UIRegistry, ViewSlot, ViewContentType, PluginComponent } from "./ui-registry.js";
import type { LLMProviderRegistry } from "../ai/provider/registry.js";
import type { ToolRegistry } from "../ai/tools/registry.js";
import type { LLMProviderPlugin } from "../ai/provider/interface.js";
import type { ToolDefinition, ToolExecutor } from "../ai/tools/types.js";
import { fetchOutboundNetworkUrl } from "./network-policy.js";

/** Current Plugin API version (semver). */
export const PLUGIN_API_VERSION = "2.0.0";

/** API stability: "stable" means breaking changes require major version bump. */
export const PLUGIN_API_STABILITY = "stable" as const;

export interface PluginAPILifecycleGuard {
  assertActive(): void;
  runCleanup<T>(operation: () => T): T;
  runLifecycleWrite<T>(
    operation: () => T,
    cleanupOperation: () => T,
    reactivationOperation: () => T,
  ): T;
}

export interface PluginAPILifecycleController extends PluginAPILifecycleGuard {
  completeLoad(): void;
  beginUnload(): void;
  invalidate(): void;
}

/**
 * Per-activation API state. Normal capabilities are valid only while active;
 * unload gets a deliberately narrow cleanup facet and invalidation is final.
 */
export function createPluginAPILifecycleController(options?: {
  assertActive?: () => void;
  reactivating?: boolean;
}): PluginAPILifecycleController {
  let phase: "reactivating" | "active" | "unloading" | "invalid" = options?.reactivating
    ? "reactivating"
    : "active";
  const lifecycleError = () => new Error("Plugin lifecycle activation is no longer current");

  return {
    assertActive: () => {
      if (phase !== "active" && phase !== "reactivating") throw lifecycleError();
      options?.assertActive?.();
    },
    runCleanup: <T>(operation: () => T): T => {
      if (phase === "invalid") throw lifecycleError();
      if (phase === "active" || phase === "reactivating") options?.assertActive?.();
      return operation();
    },
    runLifecycleWrite: <T>(
      operation: () => T,
      cleanupOperation: () => T,
      reactivationOperation: () => T,
    ): T => {
      if (phase === "invalid") throw lifecycleError();
      if (phase === "active") {
        options?.assertActive?.();
        return operation();
      }
      if (phase === "reactivating") {
        options?.assertActive?.();
        return reactivationOperation();
      }
      return cleanupOperation();
    },
    completeLoad: () => {
      if (phase === "reactivating") phase = "active";
    },
    beginUnload: () => {
      phase = "unloading";
    },
    invalidate: () => {
      phase = "invalid";
    },
  };
}

export interface PluginAPIOptions {
  pluginId: string;
  permissions: Permission[];
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  eventBus: EventBus;
  settingsManager: PluginSettingsManager;
  /** Host-owned settings writer available only during onUnload. */
  cleanupSettingsWriter?: PluginSettingsMutationWriter;
  /** Host-owned settings writer available only during restored onLoad. */
  reactivationSettingsWriter?: PluginSettingsMutationWriter;
  commandRegistry: CommandRegistry;
  uiRegistry: UIRegistry;
  settingDefinitions: SettingDefinition[];
  aiProviderRegistry?: LLMProviderRegistry;
  toolRegistry?: ToolRegistry;
  onEventListenerRegistered?: <E extends EventName>(
    event: E,
    callback: EventCallback<E>,
  ) => void;
  networkFetch?: typeof fetchOutboundNetworkUrl;
  /** Rejects registrations made by an activation that has since been invalidated. */
  assertLifecycleActive?: () => void;
  /** Shared Node/browser per-activation lifecycle guard. */
  lifecycle?: PluginAPILifecycleGuard;
}

/** Accessor bound to a specific plugin for reading/writing settings. */
export interface PluginSettingsAccessor {
  get<T>(key: string): T;
  set(key: string, value: unknown): Promise<void>;
}

export type PluginAPI = ReturnType<typeof createPluginAPI>;

/**
 * Creates a permission-denied function that throws a clear error telling the
 * developer exactly which permission to add to their manifest.json.
 */
function denied(pluginId: string, permission: Permission, method: string): (...args: never[]) => never {
  return () => {
    throw new Error(
      `Plugin "${pluginId}" requires the "${permission}" permission to call ${method}. ` +
      `Add "${permission}" to the "permissions" array in your manifest.json.`,
    );
  };
}

interface PluginLifecycleWriteOperations {
  cleanup: CallableFunction;
  reactivation: CallableFunction;
}

function lifecycleGuardedAPI<T extends object>(
  target: T,
  lifecycle: PluginAPILifecycleGuard,
  cleanupSafe: ReadonlySet<object>,
  lifecycleWrites: ReadonlyMap<CallableFunction, PluginLifecycleWriteOperations>,
  cache = new WeakMap<object, object>(),
): T {
  const cached = cache.get(target);
  if (cached) return cached as T;

  const guarded: Record<PropertyKey, unknown> = {};
  cache.set(target, guarded);
  for (const key of Reflect.ownKeys(target)) {
    const value = Reflect.get(target, key) as unknown;
    if (typeof value === "function") {
      guarded[key] = (...args: unknown[]) => {
        if (cleanupSafe.has(value)) {
          return lifecycle.runCleanup(() => Reflect.apply(value, target, args));
        }
        const lifecycleWrite = lifecycleWrites.get(value);
        if (lifecycleWrite) {
          return lifecycle.runLifecycleWrite(
            () => Reflect.apply(value, target, args),
            () => Reflect.apply(lifecycleWrite.cleanup, target, args),
            () => Reflect.apply(lifecycleWrite.reactivation, target, args),
          );
        }
        lifecycle.assertActive();
        return Reflect.apply(value, target, args);
      };
    } else if (typeof value === "object" && value !== null) {
      guarded[key] = lifecycleGuardedAPI(
        value,
        lifecycle,
        cleanupSafe,
        lifecycleWrites,
        cache,
      );
    } else {
      guarded[key] = value;
    }
  }
  return guarded as T;
}

function buildScopedToolName(pluginId: string, toolName: string): string {
  const scopedPrefix = `${pluginId}__`;
  return toolName.startsWith(scopedPrefix) ? toolName : `${scopedPrefix}${toolName}`;
}

function validationFailureMessage(error: z.ZodError): string {
  const first = error.issues[0];
  const path = first?.path.length ? `${first.path.map(String).join(".")}: ` : "";
  return `Validation failed: ${path}${first?.message ?? "invalid plugin API payload"}`;
}

function parsePluginInput<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
): z.output<TSchema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error(validationFailureMessage(parsed.error));
  return parsed.data;
}

/**
 * Plugin API surface — the controlled interface that plugins interact with.
 *
 * Every method is always present (no undefined). If the plugin lacks the
 * required permission, the method throws a clear error explaining which
 * permission to add to manifest.json.
 */
export function createPluginAPI(options: PluginAPIOptions) {
  const {
    pluginId,
    permissions,
    taskService,
    projectService,
    tagService,
    eventBus,
    settingsManager,
    cleanupSettingsWriter = settingsManager,
    reactivationSettingsWriter = settingsManager,
    commandRegistry,
    uiRegistry,
    settingDefinitions,
    aiProviderRegistry,
    toolRegistry,
    onEventListenerRegistered,
    networkFetch = fetchOutboundNetworkUrl,
    assertLifecycleActive = () => undefined,
  } = options;
  const lifecycle =
    options.lifecycle ??
    createPluginAPILifecycleController({ assertActive: assertLifecycleActive });
  const eventCallbacks = new Map<
    EventName,
    Map<EventCallback<EventName>, EventCallback<EventName>>
  >();

  const has = (p: Permission) => permissions.includes(p);

  const checkPermission = (p: Permission, action: string) => {
    if (!has(p)) {
      throw new Error(
        `Plugin "${pluginId}" requires the "${p}" permission to call ${action}. ` +
        `Add "${p}" to the "permissions" array in your manifest.json.`,
      );
    }
  };

  const api = {
    meta: {
      version: PLUGIN_API_VERSION,
      stability: PLUGIN_API_STABILITY,
    },

    // ── Task API ──────────────────────────────────────────────────────
    // task:read  → list, get
    // task:write → create, update, complete, uncomplete, delete
    tasks: {
      list: has("task:read")
        ? async (filter?: TaskFilter) => taskService.list(filter)
        : (denied(pluginId, "task:read", "tasks.list()") as unknown as (filter?: TaskFilter) => Promise<never>),

      get: has("task:read")
        ? async (id: string) => taskService.get(id)
        : (denied(pluginId, "task:read", "tasks.get()") as unknown as (id: string) => Promise<never>),

      create: has("task:write")
        ? async (input: CreateTaskInputType) => taskService.create(parsePluginInput(CreateTaskInput, input))
        : (denied(pluginId, "task:write", "tasks.create()") as unknown as (input: CreateTaskInputType) => Promise<never>),

      update: has("task:write")
        ? async (id: string, changes: UpdateTaskInputType) => {
            const { updateDelta: _updateDelta, ...task } = await taskService.update(
              id,
              parsePluginInput(UpdateTaskInput, changes),
            );
            return task;
          }
        : (denied(pluginId, "task:write", "tasks.update()") as unknown as (id: string, changes: UpdateTaskInputType) => Promise<never>),

      complete: has("task:write")
        ? async (id: string) => {
            const { completionDelta: _completionDelta, ...task } = await taskService.complete(id);
            return task;
          }
        : (denied(pluginId, "task:write", "tasks.complete()") as unknown as (id: string) => Promise<never>),

      uncomplete: has("task:write")
        ? async (id: string) => taskService.uncomplete(id)
        : (denied(pluginId, "task:write", "tasks.uncomplete()") as unknown as (id: string) => Promise<never>),

      delete: has("task:write")
        ? async (id: string) => (await taskService.delete(id)).tasks.length > 0
        : (denied(pluginId, "task:write", "tasks.delete()") as unknown as (id: string) => Promise<never>),
    },

    // ── Project API ───────────────────────────────────────────────────
    // project:read  → list, get
    // project:write → create, update, delete
    projects: {
      list: has("project:read")
        ? async () => projectService.list()
        : (denied(pluginId, "project:read", "projects.list()") as unknown as () => Promise<never>),

      get: has("project:read")
        ? async (id: string) => projectService.get(id)
        : (denied(pluginId, "project:read", "projects.get()") as unknown as (id: string) => Promise<never>),

      create: has("project:write")
        ? async (name: string, opts?: { color?: string; parentId?: string | null; isFavorite?: boolean; viewStyle?: "list" | "board" | "calendar" }) => {
            const parsed = parsePluginInput(CreateProjectInput, { name, ...(opts ?? {}) });
            const { name: parsedName, ...projectOptions } = parsed;
            return projectService.create(parsedName, projectOptions);
          }
        : (denied(pluginId, "project:write", "projects.create()") as unknown as (name: string, opts?: Record<string, unknown>) => Promise<never>),

      update: has("project:write")
        ? async (id: string, changes: Partial<{ name: string; color: string; icon: string | null; archived: boolean; parentId: string | null; isFavorite: boolean; viewStyle: "list" | "board" | "calendar" }>) =>
            projectService.update(id, parsePluginInput(UpdateProjectInput, changes))
        : (denied(pluginId, "project:write", "projects.update()") as unknown as (id: string, changes: Record<string, unknown>) => Promise<never>),

      delete: has("project:write")
        ? async (id: string) => projectService.delete(id)
        : (denied(pluginId, "project:write", "projects.delete()") as unknown as (id: string) => Promise<never>),
    },

    // ── Tag API ───────────────────────────────────────────────────────
    // tag:read  → list
    // tag:write → create, delete
    tags: {
      list: has("tag:read")
        ? async () => tagService.list()
        : (denied(pluginId, "tag:read", "tags.list()") as unknown as () => Promise<never>),

      create: has("tag:write")
        ? async (name: string, color?: string) => {
            const parsed = parsePluginInput(CreateTagInput, { name, color });
            return tagService.create(parsed.name, parsed.color);
          }
        : (denied(pluginId, "tag:write", "tags.create()") as unknown as (name: string, color?: string) => Promise<never>),

      delete: has("tag:write")
        ? async (id: string) => tagService.delete(id)
        : (denied(pluginId, "tag:write", "tags.delete()") as unknown as (id: string) => Promise<never>),
    },

    // ── Command API ──────────────────────────────────────────────────
    commands: {
      register: has("commands")
        ? (command: {
            id: string;
            name: string;
            callback: () => void | Promise<void>;
            hotkey?: string;
          }) => {
            lifecycle.assertActive();
            commandRegistry.register({
              ...command,
              id: `${pluginId}:${command.id}`,
              pluginId,
              callback: async () => {
                lifecycle.assertActive();
                await command.callback();
                // A command that outlives its activation must not report a
                // successful result for a stale plugin generation.
                lifecycle.assertActive();
              },
            });
          }
        : (denied(pluginId, "commands", "commands.register()") as unknown as (command: {
            id: string;
            name: string;
            callback: () => void | Promise<void>;
            hotkey?: string;
          }) => void),
    },

    // ── UI API ────────────────────────────────────────────────────────
    ui: {
      addSidebarPanel: has("ui:panel")
        ? (panel: {
            id: string;
            title: string;
            icon: string;
            contentType?: "text" | "react";
            component?: PluginComponent;
            render?: () => string;
          }) => {
            lifecycle.assertActive();
            uiRegistry.addPanel({
              ...panel,
              pluginId,
              contentType: panel.contentType ?? "text",
              getContent: panel.render
                ? () => {
                    lifecycle.assertActive();
                    return panel.render!();
                  }
                : undefined,
            });
          }
        : (denied(pluginId, "ui:panel", "ui.addSidebarPanel()") as unknown as (panel: Record<string, unknown>) => void),

      addView: has("ui:view")
        ? (view: {
            id: string;
            name: string;
            icon: string;
            slot?: ViewSlot;
            contentType?: ViewContentType;
            component?: PluginComponent;
            render?: () => string;
          }) => {
            lifecycle.assertActive();
            uiRegistry.addView({
              ...view,
              pluginId,
              slot: view.slot ?? "tools",
              contentType: view.contentType ?? "text",
              getContent: view.render
                ? () => {
                    lifecycle.assertActive();
                    return view.render!();
                  }
                : undefined,
            });
          }
        : (denied(pluginId, "ui:view", "ui.addView()") as unknown as (view: Record<string, unknown>) => void),

      addStatusBarItem: has("ui:status")
        ? (item: { id: string; text: string; icon: string; onClick?: () => void }) => {
            lifecycle.assertActive();
            const handle = uiRegistry.addStatusBarItem({
              ...item,
              pluginId,
              onClick: item.onClick
                ? () => {
                    lifecycle.assertActive();
                    item.onClick!();
                  }
                : undefined,
            });
            return {
              update: (data: { text?: string; icon?: string }) => {
                lifecycle.assertActive();
                handle.update(data);
              },
            };
          }
        : (denied(pluginId, "ui:status", "ui.addStatusBarItem()") as unknown as (item: Record<string, unknown>) => { update: (data: { text?: string; icon?: string }) => void }),
    },

    // ── Storage API ──────────────────────────────────────────────────
    storage: {
      get: has("storage")
        ? async <T>(key: string): Promise<T | null> => {
            const all = settingsManager.getAll(pluginId);
            return key in all ? (all[key] as T) : null;
          }
        : (denied(pluginId, "storage", "storage.get()") as unknown as <T>(key: string) => Promise<T | null>),

      set: has("storage")
        ? async (key: string, value: unknown): Promise<void> => {
            await settingsManager.setStorageValue(pluginId, key, value);
          }
        : (denied(pluginId, "storage", "storage.set()") as unknown as (key: string, value: unknown) => Promise<void>),

      delete: has("storage")
        ? async (key: string): Promise<void> => {
            await settingsManager.delete(pluginId, key);
          }
        : (denied(pluginId, "storage", "storage.delete()") as unknown as (key: string) => Promise<void>),

      keys: has("storage")
        ? async (): Promise<string[]> => {
            return settingsManager.keys(pluginId);
          }
        : (denied(pluginId, "storage", "storage.keys()") as unknown as () => Promise<string[]>),
    },

    // ── Network API ──────────────────────────────────────────────────
    network: {
      fetch: has("network")
        ? async (url: string, init?: RequestInit): Promise<Response> => {
            const networkLogger = createLogger("plugin-network");
            networkLogger.info("Plugin fetch request", {
              pluginId,
              url: sanitizeUrlForLogging(url),
              method: init?.method ?? "GET",
            });

            const response = await networkFetch(
              url,
              { context: `network.fetch() for plugin "${pluginId}"` },
              init,
            );
            if (response.status >= 300 && response.status < 400) {
              throw new Error(
                `Blocked network.fetch() for plugin "${pluginId}": redirects are not allowed`,
              );
            }

            return response;
          }
        : (denied(pluginId, "network", "network.fetch()") as unknown as (url: string, init?: RequestInit) => Promise<Response>),
    },

    // ── Events API ───────────────────────────────────────────────────
    events: {
      on: <E extends EventName>(event: E, callback: EventCallback<E>) => {
        checkPermission("task:read", `events.on("${event}")`);
        const callbacks = eventCallbacks.get(event) ?? new Map();
        let guardedCallback = callbacks.get(
          callback as EventCallback<EventName>,
        ) as EventCallback<E> | undefined;
        if (!guardedCallback) {
          guardedCallback = (payload) => {
            lifecycle.assertActive();
            callback(payload);
          };
          callbacks.set(
            callback as EventCallback<EventName>,
            guardedCallback as EventCallback<EventName>,
          );
        }
        eventCallbacks.set(event, callbacks);
        eventBus.on(event, guardedCallback);
        onEventListenerRegistered?.(event, guardedCallback);
      },
      off: <E extends EventName>(event: E, callback: EventCallback<E>) => {
        const callbacks = eventCallbacks.get(event);
        const guardedCallback = callbacks?.get(callback as EventCallback<EventName>);
        eventBus.off(event, (guardedCallback ?? callback) as EventCallback<E>);
        if (guardedCallback) callbacks?.delete(callback as EventCallback<EventName>);
        if (callbacks?.size === 0) eventCallbacks.delete(event);
      },
    },

    // ── AI API ───────────────────────────────────────────────────────
    ai: {
      registerProvider: has("ai:provider") && aiProviderRegistry
        ? (plugin: LLMProviderPlugin) => {
            lifecycle.assertActive();
            const prefixed = {
              ...plugin,
              name: `${pluginId}:${plugin.name}`,
            };
            aiProviderRegistry.register(prefixed, pluginId);
          }
        : (denied(pluginId, "ai:provider", "ai.registerProvider()") as unknown as (plugin: LLMProviderPlugin) => void),

      registerTool: has("ai:tools") && toolRegistry
        ? (definition: ToolDefinition, executor: ToolExecutor) => {
            lifecycle.assertActive();
            const scopedName = buildScopedToolName(pluginId, definition.name);
            toolRegistry.register(
              {
                ...definition,
                name: scopedName,
                description:
                  scopedName === definition.name
                    ? definition.description
                    : `[${pluginId}] ${definition.description}`,
              },
              async (args, context) => {
                lifecycle.assertActive();
                return executor(args, context);
              },
              pluginId,
            );
          }
        : (denied(pluginId, "ai:tools", "ai.registerTool()") as unknown as (definition: ToolDefinition, executor: ToolExecutor) => void),
    },

    // ── Settings API ─────────────────────────────────────────────────
    settings: {
      get: has("settings")
        ? (<T>(key: string): T => {
            return settingsManager.get<T>(pluginId, key, settingDefinitions);
          })
        : (denied(pluginId, "settings", "settings.get()") as unknown as <T>(key: string) => T),
      set: has("settings")
        ? async (key: string, value: unknown): Promise<void> => {
            await settingsManager.setSetting(pluginId, key, value, settingDefinitions);
          }
        : (denied(pluginId, "settings", "settings.set()") as unknown as (key: string, value: unknown) => Promise<void>),
    } satisfies PluginSettingsAccessor,
  };

  const cleanupSafe = new Set<object>([api.events.off]);
  const lifecycleWrites = new Map<CallableFunction, PluginLifecycleWriteOperations>();
  if (has("storage")) {
    lifecycleWrites.set(api.storage.set, {
      cleanup: (key: string, value: unknown): Promise<void> => {
        checkPermission("storage", "storage.set()");
        return cleanupSettingsWriter.setStorageValue(pluginId, key, value);
      },
      reactivation: (key: string, value: unknown): Promise<void> => {
        checkPermission("storage", "storage.set()");
        return reactivationSettingsWriter.setStorageValue(pluginId, key, value);
      },
    });
    lifecycleWrites.set(api.storage.delete, {
      cleanup: (key: string): Promise<void> => {
        checkPermission("storage", "storage.delete()");
        return cleanupSettingsWriter.delete(pluginId, key);
      },
      reactivation: (key: string): Promise<void> => {
        checkPermission("storage", "storage.delete()");
        return reactivationSettingsWriter.delete(pluginId, key);
      },
    });
  }
  if (has("settings")) {
    lifecycleWrites.set(api.settings.set, {
      cleanup: (key: string, value: unknown): Promise<void> => {
        checkPermission("settings", "settings.set()");
        return cleanupSettingsWriter.setSetting(pluginId, key, value, settingDefinitions);
      },
      reactivation: (key: string, value: unknown): Promise<void> => {
        checkPermission("settings", "settings.set()");
        return reactivationSettingsWriter.setSetting(pluginId, key, value, settingDefinitions);
      },
    });
  }
  return lifecycleGuardedAPI(api, lifecycle, cleanupSafe, lifecycleWrites);
}
