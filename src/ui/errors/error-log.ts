import { useSyncExternalStore } from "react";
import { APP_VERSION } from "../../config/defaults.js";
import { isTauri } from "../../utils/tauri.js";
import { sanitizeUrlForLogging, sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";

export interface ErrorLogEntry {
  id: string;
  time: string;
  source: string;
  message: string;
  stack?: string;
  details?: string;
}

const MAX_ENTRIES = 75;
const PERSISTED_LOG_STORAGE_KEY = "junban:error-log:v1";
const PERSISTED_LOG_PATH = "ASF Junban/error-log.json";

let entries: ErrorLogEntry[] = [];
let installed = false;
let removeGlobalHandlers: (() => void) | null = null;
let nextId = 0;
let persistedLoaded = false;
let persistedLoadPromise: Promise<void> | null = null;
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

function sanitizeErrorLogEntry(entry: ErrorLogEntry): ErrorLogEntry {
  return {
    id: sanitizeUrlsInTextForLogging(entry.id),
    time: sanitizeUrlsInTextForLogging(entry.time),
    source: sanitizeUrlsInTextForLogging(entry.source),
    message: sanitizeUrlsInTextForLogging(entry.message),
    stack: entry.stack ? sanitizeUrlsInTextForLogging(entry.stack) : undefined,
    details: entry.details ? sanitizeUrlsInTextForLogging(entry.details) : undefined,
  };
}

export function recordError(source: string, error: unknown, details?: unknown): ErrorLogEntry {
  const stack = error instanceof Error ? error.stack : undefined;
  const serializedDetails = stringifySafe(details);
  const entry = sanitizeErrorLogEntry({
    id: `${Date.now()}-${nextId++}`,
    time: new Date().toISOString(),
    source,
    message: getErrorMessage(error),
    stack,
    details: serializedDetails,
  });

  entries = [entry, ...entries].slice(0, MAX_ENTRIES);
  notify();
  persistErrorLog();
  return entry;
}

export function clearErrorLog(): void {
  entries = [];
  persistedLoaded = true;
  notify();
  void writePersistedEntries(entries).catch(() => undefined);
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
    `URL: ${
      typeof window === "undefined" ? "unknown" : sanitizeUrlForLogging(window.location.href)
    }`,
    `User agent: ${typeof navigator === "undefined" ? "unknown" : navigator.userAgent}`,
    `Entries: ${entries.length}`,
    "",
  ];

  if (entries.length === 0) {
    lines.push("No errors have been captured.");
    return lines.join("\n");
  }

  for (const rawEntry of entries) {
    // Defense in depth for legacy/in-memory entries that predate persistence sanitization.
    const entry = sanitizeErrorLogEntry(rawEntry);
    lines.push(`[${entry.time}] ${entry.source}`);
    lines.push(entry.message);
    if (entry.stack) lines.push(entry.stack);
    if (entry.details) lines.push(`Details: ${entry.details}`);
    lines.push("---");
  }

  return lines.join("\n");
}

export function loadPersistedErrorLog(): Promise<void> {
  if (persistedLoaded) return Promise.resolve();
  if (persistedLoadPromise) return persistedLoadPromise;

  persistedLoadPromise = readPersistedEntries()
    .then(async (persistedEntries) => {
      if (persistedLoaded) return;

      entries = mergeEntries(entries, persistedEntries).map(sanitizeErrorLogEntry);
      persistedLoaded = true;
      notify();
      // Rewrite on load so legacy signed URLs cannot remain in persisted support data.
      await writePersistedEntries(entries);
    })
    .catch(() => {
      persistedLoaded = true;
    })
    .finally(() => {
      persistedLoadPromise = null;
    });

  return persistedLoadPromise;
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
  void loadPersistedErrorLog();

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
  persistedLoaded = false;
  persistedLoadPromise = null;
}

function persistErrorLog(): void {
  if (typeof window === "undefined") return;

  void loadPersistedErrorLog()
    .then(() => writePersistedEntries(entries))
    .catch(() => undefined);
}

function mergeEntries(
  currentEntries: ErrorLogEntry[],
  persistedEntries: ErrorLogEntry[],
): ErrorLogEntry[] {
  const merged = new Map<string, ErrorLogEntry>();
  for (const entry of [...currentEntries, ...persistedEntries]) merged.set(entry.id, entry);

  return Array.from(merged.values())
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, MAX_ENTRIES);
}

async function readPersistedEntries(): Promise<ErrorLogEntry[]> {
  if (typeof window === "undefined") return [];

  if (isTauri()) {
    const { BaseDirectory, exists, readFile } = await import("@tauri-apps/plugin-fs");
    const fileExists = await exists(PERSISTED_LOG_PATH, { baseDir: BaseDirectory.AppData });
    if (!fileExists) return [];

    const data = await readFile(PERSISTED_LOG_PATH, { baseDir: BaseDirectory.AppData });
    return parsePersistedEntries(new TextDecoder().decode(data));
  }

  const stored = window.localStorage.getItem(PERSISTED_LOG_STORAGE_KEY);
  return parsePersistedEntries(stored);
}

async function writePersistedEntries(nextEntries: ErrorLogEntry[]): Promise<void> {
  if (typeof window === "undefined") return;

  const payload = JSON.stringify(nextEntries.slice(0, MAX_ENTRIES).map(sanitizeErrorLogEntry));

  if (isTauri()) {
    const { BaseDirectory, mkdir, writeFile } = await import("@tauri-apps/plugin-fs");
    await mkdir("ASF Junban", { baseDir: BaseDirectory.AppData, recursive: true });
    await writeFile(PERSISTED_LOG_PATH, new TextEncoder().encode(payload), {
      baseDir: BaseDirectory.AppData,
    });
    return;
  }

  window.localStorage.setItem(PERSISTED_LOG_STORAGE_KEY, payload);
}

function parsePersistedEntries(raw: string | null): ErrorLogEntry[] {
  if (!raw) return [];

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isErrorLogEntry).slice(0, MAX_ENTRIES).map(sanitizeErrorLogEntry);
  } catch {
    return [];
  }
}

function isErrorLogEntry(value: unknown): value is ErrorLogEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<ErrorLogEntry>;
  return (
    typeof entry.id === "string" &&
    typeof entry.time === "string" &&
    typeof entry.source === "string" &&
    typeof entry.message === "string" &&
    (entry.stack === undefined || typeof entry.stack === "string") &&
    (entry.details === undefined || typeof entry.details === "string")
  );
}
