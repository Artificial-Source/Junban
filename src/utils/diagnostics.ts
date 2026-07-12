import fs from "node:fs";
import path from "node:path";
import {
  ensurePrivateDirectorySync,
  repairPrivateFileSync,
  writePrivateFileSync,
} from "./private-fs.js";

export interface DiagnosticEvent {
  time: string;
  source: string;
  level: "info" | "warn" | "error";
  message: string;
  details?: Record<string, unknown>;
}

const MAX_EVENTS = 50;
const BROWSER_DIAGNOSTICS_STORAGE_KEY = "junban:diagnostics:v1";
const events: DiagnosticEvent[] = [];
let loadedDiagnosticsPath: string | null = null;
let loadedBrowserDiagnostics = false;
const reportedPrivacyFailures = new Set<string>();

function reportPrivacyFailure(filePath: string, error: unknown): void {
  if (reportedPrivacyFailures.has(filePath)) return;
  reportedPrivacyFailures.add(filePath);
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[junban:privacy] Diagnostics were not persisted: ${message}`);
}

function getBrowserLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function diagnosticsPath(): string | null {
  if (typeof process === "undefined") return null;
  const configured = process.env.JUNBAN_DIAGNOSTICS_PATH?.trim();
  if (configured) return path.resolve(configured);
  const profile = process.env.JUNBAN_PROFILE === "dev" ? "dev" : "daily";
  const defaultDbPath = profile === "dev" ? "./data/dev/junban.db" : "./data/junban.db";
  const dbPath = process.env.DB_PATH?.trim() || defaultDbPath;
  return path.join(path.dirname(path.resolve(dbPath)), "diagnostics.json");
}

function isDiagnosticEvent(value: unknown): value is DiagnosticEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<DiagnosticEvent>;
  return (
    typeof event.time === "string" &&
    typeof event.source === "string" &&
    typeof event.message === "string" &&
    (event.level === "info" || event.level === "warn" || event.level === "error")
  );
}

function mergePersistedEvents(persistedEvents: unknown[]): void {
  for (const event of persistedEvents.filter(isDiagnosticEvent).slice(0, MAX_EVENTS).reverse()) {
    const duplicate = events.some(
      (existing) =>
        existing.time === event.time &&
        existing.source === event.source &&
        existing.message === event.message,
    );
    if (!duplicate) events.unshift(event);
  }
  events.splice(MAX_EVENTS);
}

function loadPersistedDiagnostics(): void {
  const browserStorage = getBrowserLocalStorage();
  if (browserStorage && !loadedBrowserDiagnostics) {
    loadedBrowserDiagnostics = true;
    try {
      const parsed = JSON.parse(
        browserStorage.getItem(BROWSER_DIAGNOSTICS_STORAGE_KEY) ?? "{}",
      ) as {
        events?: unknown;
      };
      if (Array.isArray(parsed.events)) mergePersistedEvents(parsed.events);
    } catch {
      // Diagnostics must never break the primary app path.
    }
  }

  const filePath = diagnosticsPath();
  if (!filePath || loadedDiagnosticsPath === filePath) return;
  loadedDiagnosticsPath = filePath;
  if (!fs.existsSync(filePath)) return;
  try {
    ensurePrivateDirectorySync(path.dirname(filePath));
    repairPrivateFileSync(filePath);
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as { events?: unknown };
    if (Array.isArray(parsed.events)) mergePersistedEvents(parsed.events);
  } catch (error) {
    reportPrivacyFailure(filePath, error);
    // Diagnostics must never break the primary app path.
  }
}

function persistDiagnostics(): void {
  const browserStorage = getBrowserLocalStorage();
  if (browserStorage) {
    try {
      browserStorage.setItem(BROWSER_DIAGNOSTICS_STORAGE_KEY, JSON.stringify({ events }, null, 2));
    } catch {
      // Diagnostics must never break the primary app path.
    }
  }

  const filePath = diagnosticsPath();
  if (!filePath) return;
  try {
    ensurePrivateDirectorySync(path.dirname(filePath));
    writePrivateFileSync(filePath, JSON.stringify({ events }, null, 2), {
      encoding: "utf-8",
    });
  } catch (error) {
    reportPrivacyFailure(filePath, error);
    // Diagnostics must never break the primary app path.
  }
}

export function recordDiagnostic(
  source: string,
  message: string,
  details?: Record<string, unknown>,
  level: DiagnosticEvent["level"] = "warn",
): DiagnosticEvent {
  loadPersistedDiagnostics();
  const entry: DiagnosticEvent = {
    time: new Date().toISOString(),
    source,
    level,
    message,
    details,
  };
  events.unshift(entry);
  events.splice(MAX_EVENTS);
  persistDiagnostics();
  return entry;
}

export function getDiagnosticsSnapshot(): {
  events: DiagnosticEvent[];
  latestBySource: Record<string, DiagnosticEvent>;
} {
  loadPersistedDiagnostics();
  const latestBySource: Record<string, DiagnosticEvent> = {};
  for (const event of events) {
    latestBySource[event.source] ??= event;
  }
  return { events: [...events], latestBySource };
}

export function clearDiagnosticsForTests(): void {
  const filePath = diagnosticsPath();
  events.length = 0;
  loadedDiagnosticsPath = null;
  loadedBrowserDiagnostics = false;
  reportedPrivacyFailures.clear();
  const browserStorage = getBrowserLocalStorage();
  if (browserStorage) {
    browserStorage.removeItem(BROWSER_DIAGNOSTICS_STORAGE_KEY);
  }
  if (filePath) {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Test cleanup must never fail because diagnostics are best-effort.
    }
  }
}
