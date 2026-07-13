import type { AiConfigUpdate } from "../../../ai/configuration.js";
import { ApiError } from "../../api/helpers.js";
import type { AIConfigInfo, AIChatMessage, ChatSessionInfo } from "../../api/ai.js";

export interface AIState {
  config: AIConfigInfo | null;
  messages: AIChatMessage[];
  isStreaming: boolean;
  isConfigured: boolean;
}

export interface AIContextValue extends AIState {
  sendMessage: (text: string) => Promise<void>;
  clearChat: () => Promise<void>;
  restoreMessages: () => Promise<void>;
  updateConfig: (config: AiConfigUpdate) => Promise<void>;
  refreshConfig: () => Promise<void>;
  retryLastMessage: () => void;
  voiceCallActive: boolean;
  setVoiceCallMode: (active: boolean) => void;
  /** Increments when AI tools mutate projects/tags — watch this to refresh data */
  dataMutationCount: number;
  /** Currently focused task ID — used to give AI context about what the user is viewing */
  focusedTaskId: string | null;
  setFocusedTaskId: (taskId: string | null) => void;
  // Phase 5: Message actions
  editAndResend: (messageIndex: number, newText: string) => void;
  regenerateLastResponse: () => void;
  // Phase 6: Session management
  sessions: ChatSessionInfo[];
  activeSessionId: string | null;
  createNewSession: () => Promise<void>;
  switchSession: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<void>;
  refreshSessions: () => Promise<void>;
}

export const SAFETY_TIMEOUT_MS = 90_000;

export const TASK_MUTATING_TOOLS = new Set([
  "create_task",
  "complete_task",
  "update_task",
  "delete_task",
  "bulk_create_tasks",
  "bulk_complete_tasks",
  "bulk_update_tasks",
]);

export const DATA_MUTATING_TOOLS = new Set([
  "create_project",
  "update_project",
  "delete_project",
  "add_tags_to_task",
  "remove_tags_from_task",
  "save_memory",
  "forget_memory",
  "bulk_create_tasks",
  "bulk_complete_tasks",
  "bulk_update_tasks",
]);

export interface ChatUiError {
  message: string;
  category: string;
  retryable: boolean;
}

export function parseStreamError(data: string): ChatUiError {
  try {
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed.message === "string" && typeof parsed.category === "string") {
      return {
        message: parsed.message,
        category: parsed.category,
        retryable: !!parsed.retryable,
      };
    }
  } catch {
    // Plain string error (legacy format)
  }
  return { message: data, category: "unknown", retryable: true };
}

/** Map pre-stream HTTP failures onto the same UI contract used by SSE errors. */
export function parseChatSendError(error: unknown): ChatUiError {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return { message: error.message, category: "conflict", retryable: false };
    }
    if (error.code === "POST_COMMIT_DURABILITY_FAILED") {
      return { message: error.message, category: "persistence", retryable: true };
    }
    if (error.status === 503) {
      return { message: error.message, category: "lifecycle", retryable: true };
    }
    if (error.status === 401 || error.status === 403) {
      return { message: error.message, category: "auth", retryable: false };
    }
    if (error.status === 429) {
      return { message: error.message, category: "rate_limit", retryable: true };
    }
    if (error.status === 408) {
      return { message: error.message, category: "timeout", retryable: true };
    }
    if (error.status >= 500) {
      return { message: error.message, category: "server", retryable: true };
    }
    return { message: error.message, category: "unknown", retryable: false };
  }

  return {
    message: error instanceof Error ? error.message : "Failed to send message",
    category: "network",
    retryable: true,
  };
}
