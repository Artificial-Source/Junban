import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDbConnection, getDb } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { withNodeRestoreLock } from "./db/migration-backup.js";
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
import { AiChatApplicationService } from "./ai/chat-application.js";
import { AiBackgroundWorkTracker } from "./ai/background-work.js";
import { PluginLoader } from "./plugins/loader.js";
import { PluginSettingsManager } from "./plugins/settings.js";
import { CommandRegistry } from "./plugins/command-registry.js";
import { UIRegistry } from "./plugins/ui-registry.js";
import { ChatManager } from "./ai/chat.js";
import { createDefaultRegistry } from "./ai/provider-node.js";
import { createDefaultToolRegistry } from "./ai/tool-registry.js";
import type { LLMProviderRegistry } from "./ai/provider/registry.js";
import type { ToolRegistry } from "./ai/tools/registry.js";
import { loadEnv, type Env } from "./config/env.js";
import { SQLiteBackend } from "./storage/sqlite-backend.js";
import { MarkdownBackend } from "./storage/markdown-backend.js";
import type { IStorage } from "./storage/interface.js";
import { createLogger } from "./utils/logger.js";
import { recordDiagnostic } from "./utils/diagnostics.js";
import { CompleteBackupApplicationService } from "./application/complete-backup.js";
import { CompleteBackupRuntimeBarrier } from "./application/complete-backup-runtime.js";
import { createCompleteBackupBarrierStorage } from "./storage/restore-barrier.js";

const logger = createLogger("bootstrap");

export interface PluginRuntimeConfig {
  directory: string;
  registrySource: string;
  maxArchiveBytes: number;
}

export function createPluginRuntimeConfig(
  env: Pick<Env, "PLUGIN_DIR" | "PLUGIN_REGISTRY_URL" | "PLUGIN_MAX_SIZE_MB">,
  cwd = process.cwd(),
): PluginRuntimeConfig {
  const registrySource = env.PLUGIN_REGISTRY_URL ?? path.resolve(cwd, "sources.json");
  return {
    directory: path.resolve(cwd, env.PLUGIN_DIR),
    registrySource: /^https?:\/\//i.test(registrySource)
      ? registrySource
      : path.resolve(cwd, registrySource),
    maxArchiveBytes: env.PLUGIN_MAX_SIZE_MB * 1024 * 1024,
  };
}

export interface AppServices {
  env: Env;
  pluginConfig: PluginRuntimeConfig;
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
  aiChatService: AiChatApplicationService;
  aiBackgroundWork: AiBackgroundWorkTracker;
  eventBus: EventBus;
  pluginLoader: PluginLoader;
  settingsManager: PluginSettingsManager;
  commandRegistry: CommandRegistry;
  uiRegistry: UIRegistry;
  chatManager: ChatManager;
  storage: IStorage;
  aiProviderRegistry: LLMProviderRegistry;
  toolRegistry: ToolRegistry;
  completeBackupService: CompleteBackupApplicationService;
  completeBackupRuntime: CompleteBackupRuntimeBarrier;
  /** Release bootstrap-owned Node storage resources during graceful shutdown. */
  closeStorage: () => void;
}

export function bootstrap(env: Env = loadEnv()): AppServices {
  let backendStorage: IStorage;
  let closeStorage = (): void => undefined;

  logger.info("Initializing storage", { mode: env.STORAGE_MODE });

  if (env.STORAGE_MODE === "markdown") {
    const mdPath = path.resolve(env.MARKDOWN_PATH);
    const backend = new MarkdownBackend(mdPath, env.JUNBAN_MARKDOWN_PRIVATE);
    backend.initialize();
    backendStorage = backend;
    const capacity = backend.getCapacityInfo();
    recordDiagnostic(
      "markdown-capacity",
      capacity.overLimit
        ? "Markdown vault exceeds the supported mutation ceiling; use the dedicated uncapped storage migrate command"
        : "Markdown vault capacity checked",
      {
        path: mdPath,
        recognizedFiles: capacity.recognizedFiles,
        recognizedTaskFiles: capacity.recognizedTaskFiles,
        ceiling: capacity.ceiling,
        remainingFiles: capacity.remainingFiles,
        overLimit: capacity.overLimit,
        migrationCommand: capacity.migrationCommand,
        migrationProcedure: capacity.migrationProcedure,
      },
      capacity.overLimit ? "warn" : "info",
    );
    logger.info("Markdown backend initialized", {
      path: mdPath,
      recognizedFiles: capacity.recognizedFiles,
      recognizedFileCeiling: capacity.ceiling,
    });
  } else {
    const resolvedPath = env.DB_PATH;
    backendStorage = withNodeRestoreLock(resolvedPath, "startup", () => {
      const db = getDb(resolvedPath);
      runMigrations(db, { databasePath: resolvedPath });
      return new SQLiteBackend(db);
    });
    closeStorage = closeDbConnection;
    logger.info("SQLite backend initialized", { path: resolvedPath });
  }

  const completeBackupRuntime = new CompleteBackupRuntimeBarrier();
  const storage = createCompleteBackupBarrierStorage(backendStorage, completeBackupRuntime);

  const tagService = new TagService(storage);
  const projectService = new ProjectService(storage);

  const eventBus = new EventBus();
  const taskService = new TaskService(storage, tagService, eventBus);
  const templateService = new TemplateService(storage, taskService);
  const sectionService = new SectionService(storage, eventBus);
  const statsService = new StatsService(storage);
  const reminderDeliveryService = new ReminderDeliveryService(storage);
  const appSettingsService = new AppSettingsService(storage, { eventPublisher: eventBus });
  const taskCommentService = new TaskCommentService(storage, taskService, {
    eventPublisher: eventBus,
  });
  const aiBackgroundWork = new AiBackgroundWorkTracker();
  const aiMemoryService = new AiMemoryService(storage, eventBus);
  const chatSessionService = new ChatSessionService(storage, eventBus, {}, aiBackgroundWork);

  const settingsManager = new PluginSettingsManager(storage);
  const commandRegistry = new CommandRegistry();
  const uiRegistry = new UIRegistry();
  const chatManager = new ChatManager();
  const aiProviderRegistry = createDefaultRegistry();
  const toolRegistry = createDefaultToolRegistry();
  const aiConfigurationService = new AiConfigurationService(storage, eventBus, {
    invalidateChat: () => chatManager.clearSession(),
  });
  const aiChatService = new AiChatApplicationService({
    storage,
    taskService,
    projectService,
    tagService,
    statsService,
    aiMemoryService,
    backgroundAiMemoryService: aiMemoryService,
    chatSessionService,
    chatManager,
    aiProviderRegistry,
    toolRegistry,
  });

  logger.debug("Services created");

  const pluginConfig = createPluginRuntimeConfig(env);
  const pluginDir = pluginConfig.directory;
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const builtinDir = path.join(__dirname, "plugins", "builtin");
  const pluginLoader = new PluginLoader(
    pluginDir,
    {
      taskService,
      projectService,
      tagService,
      eventBus,
      settingsManager,
      commandRegistry,
      uiRegistry,
      queries: storage,
      aiProviderRegistry,
      toolRegistry,
    },
    builtinDir,
  );
  const completeBackupService = new CompleteBackupApplicationService(backendStorage, {
    runtime: completeBackupRuntime,
    prepareRestore: async () => {
      aiBackgroundWork.quiesce();
      await Promise.all([aiBackgroundWork.drain(), pluginLoader.prepareShutdown()]);
    },
    cancelRestorePreparation: async () => {
      try {
        await pluginLoader.cancelShutdownPreparation();
      } finally {
        aiBackgroundWork.resume();
      }
    },
  });

  return {
    env,
    pluginConfig,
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
    aiChatService,
    aiBackgroundWork,
    eventBus,
    pluginLoader,
    settingsManager,
    commandRegistry,
    uiRegistry,
    chatManager,
    storage,
    aiProviderRegistry,
    toolRegistry,
    completeBackupService,
    completeBackupRuntime,
    closeStorage,
  };
}
