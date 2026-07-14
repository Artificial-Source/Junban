import type { MarkdownTransaction } from "./recovery.js";
import type { MarkdownVaultPath } from "./vault-path.js";
import type {
  TaskRow,
  ProjectRow,
  TagRow,
  AppSettingRow,
  PluginSettingsRow,
  ChatMessageRow,
  ChatSessionInfo,
  TemplateRow,
  SectionRow,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  ReminderDeliveryLeaseRow,
  ReminderOccurrenceRow,
  OperationReceiptRow,
  OperationReceiptAuthorityRow,
  MutationResult,
} from "../interface.js";

export type {
  TaskRow,
  ProjectRow,
  TagRow,
  AppSettingRow,
  PluginSettingsRow,
  ChatMessageRow,
  ChatSessionInfo,
  TemplateRow,
  SectionRow,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  ReminderDeliveryLeaseRow,
  ReminderOccurrenceRow,
  OperationReceiptRow,
  OperationReceiptAuthorityRow,
  MutationResult,
};

/** Entry stored in the task index. */
export interface TaskEntry {
  row: TaskRow;
  filePath: string;
  description: string | null;
}

/** Entry stored in the project index. */
export interface ProjectEntry {
  row: ProjectRow;
  dirPath: string;
}

export interface MarkdownFileCacheEntry {
  kind: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  sha256: string;
  parsed: unknown;
  generation: number;
}

export interface MarkdownRefreshMetrics {
  generation: number;
  recognizedFiles: number;
  parsedFiles: number;
  hashedFiles: number;
  cacheHits: number;
  deletedFiles: number;
  durationMs: number;
}

export interface MarkdownGenerationCache {
  generation: number;
  files: Map<string, MarkdownFileCacheEntry>;
  previousFiles?: ReadonlyMap<string, MarkdownFileCacheEntry>;
  startedAt: number;
  parsedFiles: number;
  hashedFiles: number;
  cacheHits: number;
  lastRefresh?: MarkdownRefreshMetrics;
}

/** All in-memory indexes used by the markdown backend. */
export interface MarkdownIndexes {
  /** Canonical real path used for all vault filesystem access. */
  basePath: string;
  /** Physical identity retained across recovery and write-lock boundaries. */
  vaultPath: MarkdownVaultPath;
  privateFiles: boolean;
  /** True on Windows/macOS-like filesystems; injectable so Linux tests can simulate collisions. */
  caseInsensitivePaths: boolean;
  /** Active only while the outer reentrant Markdown write coordinator owns the vault lock. */
  transaction?: MarkdownTransaction;
  generationCache: MarkdownGenerationCache;
  taskIndex: Map<string, TaskEntry>;
  /** O(1) uniqueness/read indexes for task-level durable identities. */
  recurrenceSourceIndex: Map<string, string>;
  taskCreationIdentityIndex: Map<string, string>;
  operationReceiptIndex: Map<string, OperationReceiptRow>;
  operationReceiptAuthority: OperationReceiptAuthorityRow;
  projectIndex: Map<string, ProjectEntry>;
  tagIndex: Map<string, TagRow>;
  taskTagIndex: Map<string, Set<string>>; // taskId -> Set<tagId>
  appSettings: Map<string, AppSettingRow>;
  pluginSettingsMap: Map<string, PluginSettingsRow>;
  pluginPermissions: Map<string, string[]>;
  chatMessages: Map<string, ChatMessageRow[]>; // sessionId -> messages
  chatSessionPaths: Map<string, string>; // sessionId -> recognized owned file path
  templateIndex: Map<string, TemplateRow>;
  sectionIndex: Map<string, SectionRow>;
  taskCommentIndex: Map<string, TaskCommentRow[]>; // taskId -> comments
  taskCommentIdentityIndex: Map<string, TaskCommentRow>; // commentId -> row
  taskActivityIndex: Map<string, TaskActivityRow[]>; // taskId -> activities
  taskActivityIdentityIndex: Map<string, TaskActivityRow>; // activityId -> row
  taskMetaPaths: Map<string, string>; // taskId -> recognized owned file path
  dailyStatIndex: Map<string, DailyStatRow>; // date -> stat
  taskRelationList: TaskRelationRow[];
  /** Transaction-local write coalescing for task frontmatter and sidecars. */
  pendingTaskFileRewrites: Set<string>;
  pendingTaskMetaPersistence: Set<string>;
  pendingTagsPersistence: boolean;
  pendingTaskRelationsPersistence: boolean;
  pendingRemindersPersistence: boolean;
  aiMemoryIndex: Map<string, AiMemoryRow>;
  reminderOccurrenceIndex: Map<string, ReminderOccurrenceRow>;
  reminderDeliveryLease: ReminderDeliveryLeaseRow | null;
  /** True until a loaded v1 aggregate lease is atomically split into its dedicated file. */
  legacyReminderLeaseInAggregate: boolean;
}

export const OK: MutationResult = { changes: 1 };
export const NOOP: MutationResult = { changes: 0 };
