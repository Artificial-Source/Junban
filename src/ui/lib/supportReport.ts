import { version } from "../../../package.json";
import type { DiagnosticEntry } from "../api/types";

export { version as junbanVersion };

const limit = 32;
const storageKey = "junban.support.errors.v1";
const frontendCodes = ["render_error", "script_error", "unhandled_rejection"] as const;
type FrontendCode = (typeof frontendCodes)[number];
type FrontendError = { time: number; code: FrontendCode };

let errors: readonly FrontendError[] | undefined;
const listeners = new Set<() => void>();

export function getFrontendErrors(): readonly FrontendError[] {
  if (errors) return errors;
  const retained: FrontendError[] = [];
  try {
    const raw = sessionStorage.getItem(storageKey);
    const parsed = raw && raw.length <= 4096 ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      for (const item of parsed.slice(-limit)) {
        if (
          item &&
          frontendCodes.includes(item.code) &&
          Number.isSafeInteger(item.time) &&
          Number.isFinite(new Date(item.time).getTime())
        ) {
          retained.push({ code: item.code, time: item.time });
        }
      }
    }
  } catch {
    // Storage can be disabled; the current window still has an in-memory log.
  }
  return (errors = retained);
}

function replaceErrors(next: readonly FrontendError[]) {
  errors = next;
  try {
    if (next.length) sessionStorage.setItem(storageKey, JSON.stringify(next));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Storage is optional, including in a restricted webview.
  }
  for (const notify of listeners) notify();
}

export function subscribeFrontendErrors(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function recordFrontendError(code: FrontendCode) {
  replaceErrors([...getFrontendErrors().slice(1 - limit), { code, time: Date.now() }]);
}

export function clearFrontendErrors() {
  replaceErrors([]);
}

// Never put arbitrary server strings on the clipboard, even if they look like codes.
const serverCodes: Record<string, true> = {
  api_owner_starting: true,
  auth_rate_limited: true,
  authentication_required: true,
  credential_persist_failed: true,
  credential_revoke_failed: true,
  diagnostics_cleared: true,
  host_not_allowed: true,
  hosts_update_failed: true,
  hosts_updated: true,
  insufficient_scope: true,
  operator_required: true,
  origin_mismatch: true,
  server_error: true,
  server_starting: true,
  server_state_created: true,
  server_stopped: true,
  sqlite_pager_release_failed: true,
  token_rotated: true,
  token_rotation_failed: true,
};

export type SupportCounts = { tasks: number; plugins: number };

export function formatCount(value: number | undefined): string {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : "Unavailable";
}

export function buildSupportReport({
  entries,
  counts,
  desktop,
}: {
  entries: readonly DiagnosticEntry[] | null;
  counts: SupportCounts | null;
  desktop: boolean;
}): string {
  const frontend = getFrontendErrors();
  const lines = [
    "Junban support report",
    `Version: ${version}`,
    `Runtime: ${desktop ? "Tauri desktop" : "Web browser"}`,
    `Tasks: ${formatCount(counts?.tasks)}`,
    `Installed plugins: ${formatCount(counts?.plugins)}`,
    "",
    "Frontend errors (this tab)",
  ];
  if (frontend.length === 0) lines.push("None recorded");
  for (const { time, code } of frontend)
    lines.push(`${new Date(time).toISOString()} error ${code}`);
  lines.push("", "Server events");
  if (!entries) lines.push("Unavailable");
  else if (!entries.length) lines.push("None recorded");
  else {
    if (entries.length > limit) lines.push(`Showing the latest ${limit} of ${entries.length}`);
    for (const entry of entries.slice(-limit)) {
      const time = Date.parse(entry.timestamp);
      const severity = ["error", "warning", "info"].includes(entry.severity)
        ? entry.severity
        : "unknown";
      lines.push(
        `${Number.isFinite(time) ? new Date(time).toISOString() : "Unknown time"} ${severity} ${Object.hasOwn(serverCodes, entry.code) ? entry.code : "other_event"}`,
      );
    }
  }
  return lines.join("\n");
}
