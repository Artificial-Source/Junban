import { useSyncExternalStore } from "react";
import { APP_VERSION } from "../../config/defaults.js";
import { isTauri } from "../../utils/tauri.js";

export interface ErrorLogEntry {
  id: string;
  time: string;
  source: string;
  message: string;
  stack?: string;
  details?: string;
}

const MAX_ENTRIES = 75;

let entries: ErrorLogEntry[] = [];
let installed = false;
let removeGlobalHandlers: (() => void) | null = null;
let nextId = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function stringifySafe(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;

  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(
      value,
      (_key, item: unknown) => {
        if (typeof item === "object" && item !== null) {
          if (seen.has(item)) return "[Circular]";
          seen.add(item);
        }
        if (item instanceof Error) {
          return {
            name: item.name,
            message: item.message,
            stack: item.stack,
          };
        }
        return item;
      },
      2,
    );
  } catch {
    return String(value);
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.name && error.name !== "Error" ? `${error.name}: ${error.message}` : error.message;
  }
  if (typeof error === "string") return error;
  return stringifySafe(error) ?? String(error);
}

export function recordError(source: string, error: unknown, details?: unknown): ErrorLogEntry {
  const entry: ErrorLogEntry = {
    id: `${Date.now()}-${nextId++}`,
    time: new Date().toISOString(),
    source,
    message: getErrorMessage(error),
    stack: error instanceof Error ? error.stack : undefined,
    details: stringifySafe(details),
  };

  entries = [entry, ...entries].slice(0, MAX_ENTRIES);
  notify();
  return entry;
}

export function clearErrorLog(): void {
  entries = [];
  notify();
}

export function getErrorLogEntries(): ErrorLogEntry[] {
  return entries;
}

export function subscribeToErrorLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useErrorLogEntries(): ErrorLogEntry[] {
  return useSyncExternalStore(subscribeToErrorLog, getErrorLogEntries, () => []);
}

export function formatErrorLog(): string {
  const lines = [
    "ASF Junban Error Log",
    `Generated: ${new Date().toISOString()}`,
    `Version: ${APP_VERSION}`,
    `Runtime: ${isTauri() ? "Tauri" : "Browser"}`,
    `URL: ${typeof window === "undefined" ? "unknown" : window.location.href}`,
    `User agent: ${typeof navigator === "undefined" ? "unknown" : navigator.userAgent}`,
    `Entries: ${entries.length}`,
    "",
  ];

  if (entries.length === 0) {
    lines.push("No errors have been captured in this session.");
    return lines.join("\n");
  }

  for (const entry of entries) {
    lines.push(`[${entry.time}] ${entry.source}`);
    lines.push(entry.message);
    if (entry.stack) lines.push(entry.stack);
    if (entry.details) lines.push(`Details: ${entry.details}`);
    lines.push("---");
  }

  return lines.join("\n");
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (typeof document === "undefined") {
    throw new Error("Clipboard is unavailable");
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  const copied = typeof document.execCommand === "function" && document.execCommand("copy");
  textarea.remove();

  if (!copied) {
    throw new Error("Clipboard copy failed");
  }
}

export function installGlobalErrorHandlers(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const handleError = (event: ErrorEvent) => {
    recordError("window.error", event.error ?? event.message, {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    });
  };

  const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    recordError("window.unhandledrejection", event.reason);
  };

  window.addEventListener("error", handleError);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);
  removeGlobalHandlers = () => {
    window.removeEventListener("error", handleError);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  };
}

export function resetGlobalErrorHandlersForTest(): void {
  removeGlobalHandlers?.();
  removeGlobalHandlers = null;
  installed = false;
}
