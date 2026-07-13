import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PluginManifest, type Permission } from "./types.js";
import {
  createPluginAPI,
  createPluginAPILifecycleController,
  type PluginAPILifecycleController,
} from "./api.js";
import { Plugin } from "./lifecycle.js";
import type { TaskService } from "../core/tasks.js";
import type { ProjectService } from "../core/projects.js";
import type { TagService } from "../core/tags.js";
import type { EventBus } from "../core/event-bus.js";
import type { EventCallback, EventName } from "../core/event-bus.js";
import type { PluginSettingsManager } from "./settings.js";
import type { CommandRegistry } from "./command-registry.js";
import type { UIRegistry } from "./ui-registry.js";
import type { IStorage } from "../storage/interface.js";
import type { LLMProviderRegistry } from "../ai/provider/registry.js";
import type { ToolRegistry } from "../ai/tools/registry.js";
import { createLogger } from "../utils/logger.js";
import { NotFoundError, ValidationError } from "../core/errors.js";
import {
  PLUGIN_LOAD_TIMEOUT_MS,
  PLUGIN_UNLOAD_TIMEOUT_MS,
} from "../config/defaults.js";
import { createSandbox, type PluginSandbox } from "./sandbox.js";
import {
  checkDependencyVersionConstraint,
  validateManifestVersionCompatibility,
} from "./compatibility.js";
import {
  PluginLifecycleCoordinator,
  type PluginLifecycleState,
} from "./lifecycle-coordinator.js";

const logger = createLogger("plugin-loader");

type PluginConstructor = new () => Plugin;
type PluginModule = Record<string, unknown> & { default?: unknown };

export interface LoadedPlugin {
  manifest: PluginManifest;
  path: string;
  enabled: boolean;
  instance?: Plugin;
  sandbox?: PluginSandbox;
  pendingApproval?: boolean;
  builtin?: boolean;
  /** Host-owned activation state; never exposed to plugin code. */
  apiLifecycle?: PluginAPILifecycleController;
}

export interface PluginServices {
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  eventBus: EventBus;
  settingsManager: PluginSettingsManager;
  commandRegistry: CommandRegistry;
  uiRegistry: UIRegistry;
  queries: IStorage;
  aiProviderRegistry?: LLMProviderRegistry;
  toolRegistry?: ToolRegistry;
}

/**
 * Plugin loader — discovers, validates, and loads plugins from the plugins directory.
 */
export class PluginLoader {
  private plugins: Map<string, LoadedPlugin> = new Map();
  private moduleLoader: ((path: string) => Promise<PluginModule>) | null = null;
  /** Monotonic reload token used to bypass host loader cache for built-ins. */
  private builtinLoadRevisions: Map<string, number> = new Map();
  /** Latest permission decision per plugin, used to reject stale async rollback. */
  private permissionTransitionGenerations: Map<string, number> = new Map();
  /** Invalidates APIs retained by an older activation. */
  private runtimeGenerations: Map<string, number> = new Map();
  private lifecycle = new PluginLifecycleCoordinator();
  private preparing = false;
  private prepared = false;
  private preparationActivePluginIds: string[] | null = null;
  private preparationPending: Promise<void> | null = null;
  private cancellationPending: Promise<void> | null = null;
  private restorationRequired = false;
  private disposePending: Promise<void> | null = null;
  private disposing = false;
  private disposed = false;
  private removing = new Set<string>();
  private pendingUninstalls = new Map<string, Promise<{ success: boolean }>>();
  private completedUninstalls = new Map<string, { success: boolean }>();
  /** Temporary copied built-in source trees (native import path only). */
  private builtinNativeStageDirs: Map<string, string> = new Map();
  /** EventBus listeners registered by plugin hooks/API, cleaned up on unload. */
  private pluginListeners: Map<
    string,
    Array<{ event: EventName; callback: EventCallback<EventName> }>
  > = new Map();

  constructor(
    private pluginDir: string,
    private services: PluginServices,
    private builtinDir?: string,
  ) {}

  /** Create a cancellable lifecycle timeout guard. */
  private static lifecycleTimeout(
    pluginId: string,
    ms: number,
  ): { promise: Promise<never>; cancel: () => void } {
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const promise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        reject(new Error(`Plugin "${pluginId}" timed out after ${ms}ms`));
      }, ms);
    });

    return {
      promise,
      cancel: () => {
        if (timeout) {
          clearTimeout(timeout);
          timeout = null;
        }
      },
    };
  }

  /** Set a custom module loader (e.g. Vite's ssrLoadModule for dev). */
  setModuleLoader(loader: (path: string) => Promise<PluginModule>): void {
    this.moduleLoader = loader;
  }

  private static isPluginConstructor(value: unknown): value is PluginConstructor {
    return typeof value === "function";
  }

  /**
   * Module-loader path (e.g. Vite) cache busting by unique query param.
   */
  private nextBuiltinModuleLoaderSpecifier(
    pluginId: string,
    entryFile: string,
  ): string {
    const revision = (this.builtinLoadRevisions.get(pluginId) ?? 0) + 1;
    this.builtinLoadRevisions.set(pluginId, revision);
    const token = `junban_plugin_reload=${revision}`;

    return `${entryFile}${entryFile.includes("?") ? "&" : "?"}${token}`;
  }

  /**
   * Native ESM import caches module graphs by URL, including static dependencies.
   * Built-ins can import shared modules above their leaf directory (for example,
   * `../../lifecycle.js`), so stage the containing source tree when it follows the
   * standard `<sourceRoot>/plugins/builtin/<pluginId>` layout. Keeping the stage
   * below the project root also preserves normal node_modules resolution.
   */
  private stageBuiltinForNativeImport(
    pluginId: string,
    pluginPath: string,
    entryRelPath: string,
  ): string {
    this.cleanupBuiltinNativeStage(pluginId);

    const builtinDir = path.dirname(pluginPath);
    const pluginsDir = path.dirname(builtinDir);
    const hasSourceTopology =
      path.basename(builtinDir) === "builtin" && path.basename(pluginsDir) === "plugins";

    if (hasSourceTopology) {
      const sourceRoot = path.dirname(pluginsDir);
      const stageDir = fs.mkdtempSync(
        path.join(path.dirname(sourceRoot), `.junban-builtin-${pluginId}-`),
      );
      const stagedSourceRoot = path.join(stageDir, path.basename(sourceRoot));
      fs.cpSync(sourceRoot, stagedSourceRoot, { recursive: true, force: true });
      this.builtinNativeStageDirs.set(pluginId, stageDir);

      return path.join(stagedSourceRoot, path.relative(sourceRoot, pluginPath), entryRelPath);
    }

    // Synthetic/custom built-in directories may not have host source modules
    // above them. Preserve the legacy leaf-only behavior for those layouts.
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `junban-builtin-${pluginId}-`));
    fs.cpSync(pluginPath, stageDir, { recursive: true, force: true });
    this.builtinNativeStageDirs.set(pluginId, stageDir);

    return path.join(stageDir, entryRelPath);
  }

  private cleanupBuiltinNativeStage(pluginId: string): void {
    const stageDir = this.builtinNativeStageDirs.get(pluginId);
    if (!stageDir) {
      return;
    }

    this.builtinNativeStageDirs.delete(pluginId);
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch (err) {
      logger.warn(
        `Failed to clean up staged built-in plugin "${pluginId}" at ${stageDir}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /**
   * Register a discovered plugin without allowing ID collisions to overwrite
   * existing loader state.
   */
  private async registerDiscovered(
    loaded: LoadedPlugin,
  ): Promise<LoadedPlugin | null> {
    const pluginId = loaded.manifest.id;
    const existing = this.plugins.get(pluginId);

    if (!existing) {
      this.plugins.set(pluginId, loaded);
      this.completedUninstalls.delete(pluginId);
      this.lifecycle.register(pluginId);
      return loaded;
    }

    const samePlugin =
      existing.path === loaded.path && Boolean(existing.builtin) === Boolean(loaded.builtin);

    if (samePlugin) {
      // Rediscovery of the same plugin should not reset runtime state.
      existing.manifest = loaded.manifest;
      return existing;
    }

    // Built-ins always win ID collisions over community plugins, regardless
    // of discovery call order.
    if (loaded.builtin && !existing.builtin) {
      if (existing.enabled) {
        await this.unload(pluginId);
      }
      this.plugins.set(pluginId, loaded);
      this.lifecycle.register(pluginId);
      logger.warn(
        `Built-in plugin ID "${pluginId}" replaced community plugin from ${existing.path}`,
      );
      return loaded;
    }

    if (!loaded.builtin && existing.builtin) {
      logger.warn(
        `Duplicate plugin ID "${pluginId}" rejected (${loaded.path}); built-in plugin already registered from ${existing.path}`,
      );
      return null;
    }

    logger.warn(
      `Duplicate plugin ID "${pluginId}" rejected (${loaded.path}); already registered from ${existing.path}`,
    );
    return null;
  }

  /** Scan the plugins directory and validate all manifests. */
  async discover(): Promise<LoadedPlugin[]> {
    logger.info(`Scanning for plugins in ${this.pluginDir}`);

    if (!fs.existsSync(this.pluginDir)) {
      logger.info("Plugin directory does not exist, skipping discovery");
      return [];
    }

    const entries = fs.readdirSync(this.pluginDir, { withFileTypes: true });
    const discovered: LoadedPlugin[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const pluginPath = path.join(this.pluginDir, entry.name);
      const manifestPath = path.join(pluginPath, "manifest.json");

      if (!fs.existsSync(manifestPath)) {
        logger.warn(`No manifest.json in ${entry.name}, skipping`);
        continue;
      }

      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
        const result = PluginManifest.safeParse(raw);

        if (!result.success) {
          logger.warn(`Invalid manifest in ${entry.name}: ${result.error.message}`);
          continue;
        }

        const compatibilityIssues = validateManifestVersionCompatibility(result.data);
        if (compatibilityIssues.length > 0) {
          logger.warn(
            `Incompatible manifest in ${entry.name}: ${compatibilityIssues.map((issue) => issue.message).join("; ")}`,
          );
          continue;
        }

        const manifest = result.data;
        if (manifest.id !== entry.name) {
          logger.warn(
            `Manifest ID mismatch in ${entry.name}: manifest declares "${manifest.id}"`,
          );
          continue;
        }
        const loaded: LoadedPlugin = {
          manifest,
          path: pluginPath,
          enabled: false,
        };

        const registered = await this.registerDiscovered(loaded);
        if (!registered) {
          continue;
        }

        discovered.push(registered);
        logger.info(`Discovered plugin: ${manifest.name} v${manifest.version}`);
      } catch (err) {
        logger.warn(
          `Failed to read manifest in ${entry.name}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    logger.info(`Discovered ${discovered.length} plugin(s)`);
    return discovered;
  }

  /** Scan the built-in extensions directory and validate all manifests. */
  async discoverBuiltin(): Promise<LoadedPlugin[]> {
    if (!this.builtinDir || !fs.existsSync(this.builtinDir)) {
      return [];
    }

    logger.info(`Scanning for built-in extensions in ${this.builtinDir}`);

    const entries = fs.readdirSync(this.builtinDir, { withFileTypes: true });
    const discovered: LoadedPlugin[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const pluginPath = path.join(this.builtinDir, entry.name);
      const manifestPath = path.join(pluginPath, "manifest.json");

      if (!fs.existsSync(manifestPath)) {
        logger.warn(`No manifest.json in built-in ${entry.name}, skipping`);
        continue;
      }

      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
        const result = PluginManifest.safeParse(raw);

        if (!result.success) {
          logger.warn(
            `Invalid manifest in built-in ${entry.name}: ${result.error.message}`,
          );
          continue;
        }

        const compatibilityIssues = validateManifestVersionCompatibility(result.data);
        if (compatibilityIssues.length > 0) {
          logger.warn(
            `Incompatible built-in manifest in ${entry.name}: ${compatibilityIssues.map((issue) => issue.message).join("; ")}`,
          );
          continue;
        }

        const manifest = result.data;
        if (manifest.id !== entry.name) {
          logger.warn(
            `Manifest ID mismatch in built-in ${entry.name}: manifest declares "${manifest.id}"`,
          );
          continue;
        }
        const loaded: LoadedPlugin = {
          manifest,
          path: pluginPath,
          enabled: false,
          builtin: true,
        };

        const registered = await this.registerDiscovered(loaded);
        if (!registered) {
          continue;
        }

        discovered.push(registered);
        logger.info(
          `Discovered built-in extension: ${manifest.name} v${manifest.version}`,
        );
      } catch (err) {
        logger.warn(
          `Failed to read manifest in built-in ${entry.name}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    logger.info(`Discovered ${discovered.length} built-in extension(s)`);
    return discovered;
  }

  /** Load and activate a plugin by ID. Concurrent duplicate loads join. */
  async load(pluginId: string): Promise<void> {
    this.assertUsable(pluginId);
    this.assertNoDependencyCycle(pluginId);
    return this.coordinateLoad(pluginId, new Set());
  }

  private assertNoDependencyCycle(
    pluginId: string,
    visiting = new Set<string>(),
    visited = new Set<string>(),
  ): void {
    if (visiting.has(pluginId)) {
      throw new ValidationError(
        `Circular plugin dependency detected while loading "${pluginId}"`,
      );
    }
    if (visited.has(pluginId)) return;

    visiting.add(pluginId);
    const dependencies = this.plugins.get(pluginId)?.manifest.dependencies;
    for (const dependencyId of Object.keys(dependencies ?? {})) {
      if (this.plugins.has(dependencyId)) {
        this.assertNoDependencyCycle(dependencyId, visiting, visited);
      }
    }
    visiting.delete(pluginId);
    visited.add(pluginId);
  }

  private coordinateLoad(
    pluginId: string,
    resolving: Set<string>,
    reactivating = false,
  ): Promise<void> {
    let runtimeGeneration = 0;
    return this.lifecycle.transition(pluginId, {
      key: reactivating ? "reactivate" : "load",
      transitionState: "loading",
      onEnqueue: () => {
        runtimeGeneration = this.invalidateRuntime(pluginId);
      },
      run: () =>
        this.loadWithDependencyResolution(
          pluginId,
          resolving,
          runtimeGeneration,
          reactivating,
        ),
      successState: () =>
        this.plugins.get(pluginId)?.enabled ? "active" : "inactive",
      failureState: "failed",
    });
  }

  private async loadWithDependencyResolution(
    pluginId: string,
    resolving: Set<string>,
    runtimeGeneration: number,
    reactivating = false,
  ): Promise<void> {
    const loaded = this.plugins.get(pluginId);
    if (!loaded) {
      throw new NotFoundError("Plugin", pluginId);
    }
    this.assertRuntimeCurrent(pluginId, runtimeGeneration, reactivating);

    if (loaded.enabled) {
      logger.warn(`Plugin "${pluginId}" is already loaded`);
      return;
    }

    if (resolving.has(pluginId)) {
      throw new ValidationError(
        `Circular plugin dependency detected while loading "${pluginId}"`,
      );
    }

    resolving.add(pluginId);

    try {
      await this.ensurePluginDependencies(
        pluginId,
        loaded.manifest.dependencies,
        resolving,
        reactivating,
      );

      this.assertRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
      logger.info(`Loading plugin: ${pluginId}`);

      // Block community plugins unless the user explicitly enables trusted-only mode.
      // Community plugin execution currently uses a Node vm compatibility runtime,
      // which is not a security boundary for untrusted code.
      if (!loaded.builtin) {
        const setting = this.services.queries.getAppSetting("community_plugins_enabled");
        if (setting?.value !== "true") {
          logger.info(`Trusted community plugins disabled, skipping "${pluginId}"`);
          return;
        }
      }

      // Check permissions
      const approvedPermissions =
        this.services.queries.getPluginPermissions(pluginId);
      const requestedPermissions = (loaded.manifest.permissions ?? []) as Permission[];

      if (approvedPermissions === null) {
        if (loaded.builtin) {
          // Built-in extensions stay inactive until explicitly activated by the user
          logger.info(
            `Built-in extension "${pluginId}" not activated, skipping load`,
          );
          return;
        }
        if (requestedPermissions.length > 0) {
          // Community plugin never approved — mark as pending and skip loading
          loaded.pendingApproval = true;
          logger.info(
            `Plugin "${pluginId}" requires permission approval, skipping load`,
          );
          return;
        }
      }

      // Compute effective permissions:
      // Built-in extensions always get their full requested permissions (manifest is trusted).
      // Community plugins get the intersection of requested and user-approved permissions.
      const effectivePermissions =
        loaded.builtin || !approvedPermissions
          ? requestedPermissions
          : requestedPermissions.filter((p) => approvedPermissions.includes(p));

      // Load settings from DB
      await this.services.settingsManager.load(pluginId);

      // Create one permission/lifecycle-gated API for this activation. The
      // controller is stored before onLoad so an overlapping unload can
      // invalidate late continuation work immediately.
      const apiLifecycle = createPluginAPILifecycleController({
        assertActive: () => {
          this.assertRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
        },
        reactivating,
      });
      loaded.apiLifecycle = apiLifecycle;
      const api = createPluginAPI({
        pluginId,
        permissions: effectivePermissions,
        taskService: this.services.taskService,
        projectService: this.services.projectService,
        tagService: this.services.tagService,
        eventBus: this.services.eventBus,
        settingsManager: this.services.settingsManager,
        commandRegistry: this.services.commandRegistry,
        uiRegistry: this.services.uiRegistry,
        settingDefinitions: loaded.manifest.settings ?? [],
        aiProviderRegistry: this.services.aiProviderRegistry,
        toolRegistry: this.services.toolRegistry,
        onEventListenerRegistered: (event, callback) => {
          this.trackPluginListener(pluginId, event, callback);
        },
        lifecycle: apiLifecycle,
      });

      let sandbox: PluginSandbox | undefined;

      try {
        const entryFile = path.join(loaded.path, loaded.manifest.main);
        const module = loaded.builtin
          ? await (async () => {
              if (this.moduleLoader) {
                const specifier = this.nextBuiltinModuleLoaderSpecifier(pluginId, entryFile);
                return this.moduleLoader(specifier);
              }

              const stagedEntry = this.stageBuiltinForNativeImport(
                pluginId,
                loaded.path,
                loaded.manifest.main,
              );
              return import(pathToFileURL(stagedEntry).href) as Promise<PluginModule>;
            })()
          : await (async () => {
              sandbox = createSandbox({
                pluginId,
                pluginDir: loaded.path,
                permissions: effectivePermissions,
              });
              return sandbox.execute(entryFile);
            })();

        const PluginClass = module.default;

        if (!PluginLoader.isPluginConstructor(PluginClass)) {
          throw new ValidationError(
            `Plugin "${pluginId}" does not have a default export class`,
          );
        }

        // Instantiate once and validate required lifecycle methods
        const instance: Plugin = new PluginClass();
        if (typeof instance.onLoad !== "function") {
          throw new ValidationError(
            `Plugin "${pluginId}" default export must have an onLoad() method`,
          );
        }
        if (typeof instance.onUnload !== "function") {
          throw new ValidationError(
            `Plugin "${pluginId}" default export must have an onUnload() method`,
          );
        }

        // Wire up instance API
        instance.app = api;
        instance.settings = api.settings;

        // Call onLoad with timeout and timer cleanup
        const loadTimeout = PluginLoader.lifecycleTimeout(
          pluginId,
          PLUGIN_LOAD_TIMEOUT_MS,
        );
        try {
          await Promise.race([instance.onLoad(), loadTimeout.promise]);
        } finally {
          loadTimeout.cancel();
        }

        // A revoke/unload request may have arrived while onLoad was awaiting.
        this.assertRuntimeCurrent(pluginId, runtimeGeneration, reactivating);
        apiLifecycle.completeLoad();

        // Wire EventBus listeners to plugin task lifecycle hooks
        this.registerTaskHooks(pluginId, instance, effectivePermissions);

        loaded.instance = instance;
        loaded.sandbox = sandbox;
        loaded.enabled = true;
        loaded.pendingApproval = false;
        logger.info(`Loaded plugin: ${loaded.manifest.name}`);
      } catch (err) {
        if (this.runtimeGenerations.get(pluginId) === runtimeGeneration) {
          this.invalidateRuntime(pluginId);
        }
        this.cleanupRuntime(pluginId, loaded, sandbox);
        loaded.enabled = false;
        logger.error(
          `Failed to load plugin "${pluginId}": ${err instanceof Error ? err.message : err}`,
        );
        throw err;
      }
    } finally {
      resolving.delete(pluginId);
    }
  }

  private async ensurePluginDependencies(
    pluginId: string,
    dependencies: Record<string, string> | undefined,
    resolving: Set<string>,
    reactivating: boolean,
  ): Promise<void> {
    if (!dependencies) {
      return;
    }

    const validDependencyId = /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/;

    for (const [dependencyId, constraint] of Object.entries(dependencies)) {
      if (!validDependencyId.test(dependencyId)) {
        throw new ValidationError(
          `Plugin "${pluginId}" has invalid dependency ID "${dependencyId}"`,
        );
      }

      const dependency = this.plugins.get(dependencyId);
      if (!dependency) {
        throw new ValidationError(
          `Plugin "${pluginId}" requires dependency "${dependencyId}" (${constraint}) but it is not installed/discovered`,
        );
      }

      const versionCheck = checkDependencyVersionConstraint(
        dependency.manifest.version,
        constraint,
      );
      if (!versionCheck.ok) {
        const detail = versionCheck.error ? `: ${versionCheck.error}` : "";
        throw new ValidationError(
          `Plugin "${pluginId}" dependency "${dependencyId}" version ${dependency.manifest.version} does not satisfy "${constraint}"${detail}`,
        );
      }

      if (!dependency.enabled) {
        await this.coordinateLoad(dependencyId, resolving, reactivating);
      }

      if (!this.plugins.get(dependencyId)?.enabled) {
        throw new ValidationError(
          `Plugin "${pluginId}" requires dependency "${dependencyId}" to be loadable and active before it can load`,
        );
      }
    }
  }

  private assertUsable(pluginId?: string): void {
    if (this.preparing || this.disposing || this.disposed) {
      throw new Error(
        this.disposed ? "Plugin loader is disposed" : "Plugin loader is preparing to shut down",
      );
    }
    if (pluginId && this.removing.has(pluginId)) {
      throw new Error(`Plugin "${pluginId}" is being uninstalled`);
    }
    if (pluginId && this.lifecycle.getState(pluginId) === "removed") {
      throw new Error(`Plugin "${pluginId}" has been removed`);
    }
  }

  private invalidateRuntime(pluginId: string): number {
    this.plugins.get(pluginId)?.apiLifecycle?.invalidate();
    const generation = (this.runtimeGenerations.get(pluginId) ?? 0) + 1;
    this.runtimeGenerations.set(pluginId, generation);
    return generation;
  }

  private assertRuntimeCurrent(
    pluginId: string,
    generation: number,
    reactivating = false,
  ): void {
    if (
      this.runtimeGenerations.get(pluginId) !== generation ||
      !["loading", "active"].includes(this.lifecycle.getState(pluginId)) ||
      (this.preparing && !reactivating) ||
      this.disposing ||
      this.disposed
    ) {
      throw new Error(`Plugin "${pluginId}" lifecycle activation is no longer current`);
    }
  }

  private beginPermissionTransition(pluginId: string): number {
    const generation = (this.permissionTransitionGenerations.get(pluginId) ?? 0) + 1;
    this.permissionTransitionGenerations.set(pluginId, generation);
    return generation;
  }

  private isLatestPermissionTransition(pluginId: string, generation: number): boolean {
    return this.permissionTransitionGenerations.get(pluginId) === generation;
  }

  /** Approve permissions and load a plugin. Identical retries join. */
  async approveAndLoad(pluginId: string, permissions: string[]): Promise<void> {
    this.assertUsable(pluginId);
    this.assertNoDependencyCycle(pluginId);
    let generation = 0;
    let runtimeGeneration = 0;
    const approvedPermissions = [...permissions];
    const approvalKey = JSON.stringify([...approvedPermissions].sort());
    const currentPermissions = this.services.queries.getPluginPermissions(pluginId);
    if (
      !this.lifecycle.hasPending(pluginId) &&
      this.lifecycle.getState(pluginId) === "active" &&
      currentPermissions !== null &&
      JSON.stringify([...currentPermissions].sort()) === approvalKey
    ) {
      return;
    }
    return this.lifecycle.transition(pluginId, {
      key: `approve:${approvalKey}`,
      transitionState: "loading",
      onEnqueue: () => {
        this.invalidateRuntime(pluginId);
      },
      run: async () => {
        generation = this.beginPermissionTransition(pluginId);
        runtimeGeneration = this.invalidateRuntime(pluginId);
        const previousPermissions = this.services.queries.getPluginPermissions(pluginId);
        const loaded = this.plugins.get(pluginId);
        const previousPendingApproval = loaded?.pendingApproval;

        if (loaded?.enabled) {
          await this.unloadRuntime(pluginId);
        }
        this.services.queries.setPluginPermissions(pluginId, approvedPermissions);
        if (loaded) loaded.pendingApproval = false;

        try {
          await this.loadWithDependencyResolution(
            pluginId,
            new Set(),
            runtimeGeneration,
          );
        } catch (loadError) {
          if (this.isLatestPermissionTransition(pluginId, generation)) {
            try {
              if (previousPermissions === null) {
                this.services.queries.deletePluginPermissions(pluginId);
              } else {
                this.services.queries.setPluginPermissions(pluginId, previousPermissions);
              }
              if (loaded) loaded.pendingApproval = previousPendingApproval;
            } catch (rollbackError) {
              logger.error(
                `Failed to restore permissions after plugin "${pluginId}" activation failed: ${rollbackError instanceof Error ? rollbackError.message : rollbackError}`,
              );
            }
          }
          throw loadError;
        }
      },
      successState: () =>
        this.plugins.get(pluginId)?.enabled ? "active" : "inactive",
      failureState: "failed",
    });
  }

  /** Revoke all permissions and unload a plugin. Identical retries join. */
  async revokePermissions(pluginId: string): Promise<void> {
    this.assertUsable(pluginId);
    if (
      !this.lifecycle.hasPending(pluginId) &&
      this.lifecycle.getState(pluginId) === "inactive" &&
      this.services.queries.getPluginPermissions(pluginId) === null
    ) {
      return;
    }
    let generation = 0;
    return this.lifecycle.transition(pluginId, {
      key: "revoke",
      transitionState: "unloading",
      onEnqueue: () => {
        this.invalidateRuntime(pluginId);
      },
      run: async () => {
        generation = this.beginPermissionTransition(pluginId);
        await this.unloadRuntime(pluginId);
        if (!this.isLatestPermissionTransition(pluginId, generation)) return;

        this.services.queries.deletePluginPermissions(pluginId);
        const loaded = this.plugins.get(pluginId);
        if (loaded) loaded.pendingApproval = true;
      },
      successState: "inactive",
      failureState: "failed",
    });
  }

  /** Deactivate and unload a plugin by ID. Concurrent duplicate unloads join. */
  async unload(pluginId: string): Promise<void> {
    this.assertUsable(pluginId);
    return this.coordinateUnload(pluginId);
  }

  private coordinateUnload(pluginId: string): Promise<void> {
    return this.lifecycle.transition(pluginId, {
      key: "unload",
      transitionState: "unloading",
      onEnqueue: () => {
        this.invalidateRuntime(pluginId);
      },
      run: () => this.unloadRuntime(pluginId),
      successState: "inactive",
      failureState: "failed",
    });
  }

  private async unloadRuntime(pluginId: string): Promise<void> {
    const loaded = this.plugins.get(pluginId);
    if (!loaded || !loaded.enabled || !loaded.instance) {
      logger.warn(`Plugin "${pluginId}" is not loaded`);
      return;
    }

    logger.info(`Unloading plugin: ${pluginId}`);
    loaded.apiLifecycle?.beginUnload();
    try {
      const unloadTimeout = PluginLoader.lifecycleTimeout(
        pluginId,
        PLUGIN_UNLOAD_TIMEOUT_MS,
      );
      try {
        await Promise.race([loaded.instance.onUnload(), unloadTimeout.promise]);
      } finally {
        unloadTimeout.cancel();
      }
    } catch (err) {
      // Unload hook failures are logged, but deterministic host cleanup still succeeds.
      logger.error(
        `Error in onUnload for "${pluginId}": ${err instanceof Error ? err.message : err}`,
      );
    } finally {
      loaded.apiLifecycle?.invalidate();
      this.cleanupRuntime(pluginId, loaded);
      loaded.enabled = false;
    }
    logger.info(`Unloaded plugin: ${pluginId}`);
  }

  private cleanupRuntime(
    pluginId: string,
    loaded: LoadedPlugin,
    candidateSandbox?: PluginSandbox,
  ): void {
    loaded.apiLifecycle?.invalidate();
    this.removeTaskHooks(pluginId);
    this.services.commandRegistry.unregisterByPlugin(pluginId);
    this.services.uiRegistry.removeByPlugin(pluginId);
    this.services.aiProviderRegistry?.unregisterByPlugin(pluginId);
    this.services.toolRegistry?.unregisterBySource(pluginId);

    const sandboxes = new Set<PluginSandbox>();
    if (candidateSandbox) sandboxes.add(candidateSandbox);
    if (loaded.sandbox) sandboxes.add(loaded.sandbox);
    for (const sandbox of sandboxes) sandbox.destroy();
    loaded.sandbox = undefined;
    loaded.apiLifecycle = undefined;

    if (loaded.builtin) this.cleanupBuiltinNativeStage(pluginId);
    loaded.instance = undefined;
  }

  /**
   * Revoke trust, unload, run the filesystem uninstall, and tombstone the ID as
   * one serialized transition. A failed filesystem uninstall remains revoked.
   */
  async uninstall<T extends { success: boolean }>(
    pluginId: string,
    uninstallFromDisk: () => Promise<T>,
  ): Promise<T> {
    const joined = this.pendingUninstalls.get(pluginId);
    if (joined) return joined as Promise<T>;
    const completed = this.completedUninstalls.get(pluginId);
    if (completed) return completed as T;

    this.assertUsable(pluginId);
    let generation = 0;
    const operation = this.lifecycle.transition(pluginId, {
      key: "uninstall",
      transitionState: "unloading",
      onEnqueue: () => {
        this.removing.add(pluginId);
        this.invalidateRuntime(pluginId);
      },
      run: async () => {
        try {
          generation = this.beginPermissionTransition(pluginId);
          await this.unloadRuntime(pluginId);
          if (this.isLatestPermissionTransition(pluginId, generation)) {
            this.services.queries.deletePluginPermissions(pluginId);
          }
          const result = await uninstallFromDisk();
          if (result.success) this.removeInternal(pluginId);
          return result;
        } finally {
          this.removing.delete(pluginId);
        }
      },
      successState: (result) => (result.success ? "removed" : "inactive"),
      failureState: "failed",
    });
    this.pendingUninstalls.set(pluginId, operation);
    void operation.then(
      (result) => {
        this.pendingUninstalls.delete(pluginId);
        if (result.success) this.completedUninstalls.set(pluginId, result);
      },
      () => this.pendingUninstalls.delete(pluginId),
    );
    return operation;
  }

  /** Discover and load all valid plugins. */
  async loadAll(): Promise<void> {
    await this.discoverBuiltin();
    await this.discover();

    for (const [pluginId, loaded] of this.plugins) {
      try {
        await this.load(pluginId);
      } catch (err) {
        logger.error(
          `Failed to load plugin "${loaded.manifest.name}": ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  /** Invalidate and serialize unload behind every discovered plugin transition. */
  async unloadAll(): Promise<void> {
    await Promise.all(
      Array.from(this.plugins.keys(), (pluginId) => this.unload(pluginId)),
    );
  }

  /** Get all discovered plugins. */
  getAll(): LoadedPlugin[] {
    return Array.from(this.plugins.values());
  }

  /** Get a specific plugin by ID. */
  get(pluginId: string): LoadedPlugin | undefined {
    return this.plugins.get(pluginId);
  }

  getLifecycleState(pluginId: string): PluginLifecycleState {
    return this.lifecycle.getState(pluginId);
  }

  /**
   * Reversible, joined shutdown preparation. New transitions are blocked,
   * accepted transitions drain, and each active plugin gets exactly one unload.
   * Host resources remain open until dispose() commits process teardown.
   */
  prepareShutdown(): Promise<void> {
    if (this.preparationPending) return this.preparationPending;
    if (this.disposed) return Promise.resolve();
    if (this.cancellationPending) {
      return this.cancellationPending.then(() => this.prepareShutdown());
    }
    if (this.prepared) return Promise.resolve();
    if (this.restorationRequired) {
      return Promise.reject(
        new Error(
          "Shutdown cancellation restoration is incomplete; retry cancellation before shutdown",
        ),
      );
    }

    this.preparing = true;
    this.restorationRequired = false;
    this.preparationActivePluginIds = Array.from(this.plugins)
      .filter(([, loaded]) => loaded.enabled)
      .map(([pluginId]) => pluginId);
    for (const pluginId of this.plugins.keys()) this.invalidateRuntime(pluginId);
    const preparation = (async () => {
      const snapshotUnloadResults = await Promise.allSettled(
        this.preparationActivePluginIds!.map((pluginId) => this.coordinateUnload(pluginId)),
      );
      await this.lifecycle.drain();

      // A transition accepted before the synchronous shutdown boundary may not
      // mint a valid activation afterward. Sweep defensively in case activation
      // committed at the boundary before its invalidation became observable.
      const postSnapshotActivePluginIds = Array.from(this.plugins)
        .filter(([, loaded]) => loaded.enabled)
        .map(([pluginId]) => pluginId);
      const postSnapshotUnloadResults = await Promise.allSettled(
        postSnapshotActivePluginIds.map((pluginId) => this.coordinateUnload(pluginId)),
      );
      await this.lifecycle.drain();

      const unloadErrors = [...snapshotUnloadResults, ...postSnapshotUnloadResults].flatMap(
        (result) => (result.status === "rejected" ? [result.reason] : []),
      );
      if (unloadErrors.length > 0) {
        throw new AggregateError(unloadErrors, "Plugin shutdown preparation failed");
      }
      this.prepared = true;
    })().catch((error: unknown) => {
      this.restorationRequired = true;
      throw error;
    });
    this.preparationPending = preparation.finally(() => {
      this.preparationPending = null;
    });
    return this.preparationPending;
  }

  /** Reload the exact preparation snapshot before accepting transitions again. */
  cancelShutdownPreparation(): Promise<void> {
    if (this.cancellationPending) return this.cancellationPending;
    if (this.disposed || this.disposing) return Promise.resolve();
    if (!this.preparing && !this.prepared && !this.preparationPending) return Promise.resolve();

    const activePluginIds = [...(this.preparationActivePluginIds ?? [])];
    const preparation = this.preparationPending;
    const cancellation = (async () => {
      await preparation?.catch(() => undefined);
      const reloadResults = await Promise.allSettled(
        activePluginIds.map(async (pluginId) => {
          const plugin = this.plugins.get(pluginId);
          if (!plugin) throw new Error(`Plugin "${pluginId}" disappeared during shutdown`);
          if (!plugin.enabled) await this.coordinateLoad(pluginId, new Set(), true);
          if (!plugin.enabled) {
            throw new Error(`Plugin "${pluginId}" did not reactivate after shutdown cancellation`);
          }
        }),
      );
      const reloadErrors = reloadResults.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (reloadErrors.length > 0) {
        this.restorationRequired = true;
        throw new AggregateError(
          reloadErrors,
          "Shutdown cancellation only partially restored active plugins",
        );
      }

      this.restorationRequired = false;
      this.preparing = false;
      this.prepared = false;
      this.preparationActivePluginIds = null;
    })();
    this.cancellationPending = cancellation.finally(() => {
      this.cancellationPending = null;
    });
    return this.cancellationPending;
  }

  /** Permanently stop this runtime after reversible preparation succeeds. */
  dispose(): Promise<void> {
    if (this.disposePending) return this.disposePending;
    if (this.disposed) return Promise.resolve();

    this.disposing = true;
    this.disposePending = (async () => {
      await this.prepareShutdown();
      this.lifecycle.close();
      this.disposed = true;
      this.preparing = false;
      this.disposing = false;
    })().catch((error: unknown) => {
      this.disposing = false;
      this.disposePending = null;
      throw error;
    });
    return this.disposePending;
  }

  /** Discover a single plugin by ID (after install). */
  async discoverOne(pluginId: string): Promise<LoadedPlugin | null> {
    // Validate pluginId to prevent path traversal
    if (
      !pluginId ||
      !/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(pluginId)
    ) {
      logger.warn(`Invalid plugin ID: ${pluginId}`);
      return null;
    }

    const pluginPath = path.join(this.pluginDir, pluginId);
    const manifestPath = path.join(pluginPath, "manifest.json");

    if (!fs.existsSync(manifestPath)) {
      logger.warn(`No manifest.json for ${pluginId}`);
      return null;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      const result = PluginManifest.safeParse(raw);

      if (!result.success) {
        logger.warn(
          `Invalid manifest for ${pluginId}: ${result.error.message}`,
        );
        return null;
      }

      const compatibilityIssues = validateManifestVersionCompatibility(result.data);
      if (compatibilityIssues.length > 0) {
        logger.warn(
          `Incompatible manifest for ${pluginId}: ${compatibilityIssues.map((issue) => issue.message).join("; ")}`,
        );
        return null;
      }

      if (result.data.id !== pluginId) {
        logger.warn(
          `Manifest ID mismatch for ${pluginId}: manifest declares "${result.data.id}"`,
        );
        return null;
      }

      const loaded: LoadedPlugin = {
        manifest: result.data,
        path: pluginPath,
        enabled: false,
      };

      const registered = await this.registerDiscovered(loaded);
      if (!registered) {
        return null;
      }

      logger.info(
        `Discovered plugin: ${result.data.name} v${result.data.version}`,
      );
      return registered;
    } catch (err) {
      logger.warn(
        `Failed to read manifest for ${pluginId}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }

  /** Register EventBus listeners that delegate to a plugin's task lifecycle hooks. */
  private registerTaskHooks(
    pluginId: string,
    instance: Plugin,
    permissions: Permission[],
  ): void {
    if (!permissions.includes("task:read")) {
      return;
    }

    const eb = this.services.eventBus;

    if (instance.onTaskCreate) {
      const cb: EventCallback<"task:create"> = (task) => {
        try {
          this.plugins.get(pluginId)?.apiLifecycle?.assertActive();
          instance.onTaskCreate!(task);
        } catch (err) {
          logger.error(
            `Plugin "${pluginId}" onTaskCreate error: ${err instanceof Error ? err.message : err}`,
          );
        }
      };
      eb.on("task:create", cb);
      this.trackPluginListener(pluginId, "task:create", cb);
    }

    if (instance.onTaskComplete) {
      const cb: EventCallback<"task:complete"> = (task) => {
        try {
          this.plugins.get(pluginId)?.apiLifecycle?.assertActive();
          instance.onTaskComplete!(task);
        } catch (err) {
          logger.error(
            `Plugin "${pluginId}" onTaskComplete error: ${err instanceof Error ? err.message : err}`,
          );
        }
      };
      eb.on("task:complete", cb);
      this.trackPluginListener(pluginId, "task:complete", cb);
    }

    if (instance.onTaskUpdate) {
      const cb: EventCallback<"task:update"> = ({ task, changes }) => {
        try {
          this.plugins.get(pluginId)?.apiLifecycle?.assertActive();
          instance.onTaskUpdate!(task, changes);
        } catch (err) {
          logger.error(
            `Plugin "${pluginId}" onTaskUpdate error: ${err instanceof Error ? err.message : err}`,
          );
        }
      };
      eb.on("task:update", cb);
      this.trackPluginListener(pluginId, "task:update", cb);
    }

    if (instance.onTaskDelete) {
      const cb: EventCallback<"task:delete"> = (task) => {
        try {
          this.plugins.get(pluginId)?.apiLifecycle?.assertActive();
          instance.onTaskDelete!(task);
        } catch (err) {
          logger.error(
            `Plugin "${pluginId}" onTaskDelete error: ${err instanceof Error ? err.message : err}`,
          );
        }
      };
      eb.on("task:delete", cb);
      this.trackPluginListener(pluginId, "task:delete", cb);
    }
  }

  private trackPluginListener<E extends EventName>(
    pluginId: string,
    event: E,
    callback: EventCallback<E>,
  ): void {
    const listeners = this.pluginListeners.get(pluginId) ?? [];
    listeners.push({ event, callback: callback as EventCallback<EventName> });
    this.pluginListeners.set(pluginId, listeners);
  }

  /** Remove all EventBus listeners for a plugin. */
  private removeTaskHooks(pluginId: string): void {
    const listeners = this.pluginListeners.get(pluginId);
    if (!listeners) return;

    const eb = this.services.eventBus;
    for (const { event, callback } of listeners) {
      eb.off(event, callback);
    }
    this.pluginListeners.delete(pluginId);
  }

  /**
   * Remove a plugin from the internal map after uninstall.
   * Permission transition generations are intentionally retained as tombstones
   * so an older approval cannot restore trust after a same-ID reinstall.
   */
  remove(pluginId: string): void {
    this.assertUsable(pluginId);
    if (this.lifecycle.hasPending(pluginId)) {
      throw new ValidationError(
        `Cannot remove plugin "${pluginId}" during a lifecycle transition; use uninstall()`,
      );
    }
    this.invalidateRuntime(pluginId);
    this.removeInternal(pluginId);
  }

  private removeInternal(pluginId: string): void {
    const loaded = this.plugins.get(pluginId);
    if (loaded?.builtin) {
      throw new ValidationError(
        `Cannot remove built-in extension "${pluginId}"`,
      );
    }
    this.plugins.delete(pluginId);
    this.lifecycle.markRemoved(pluginId);
    logger.info(`Removed plugin "${pluginId}" from loader`);
  }
}
