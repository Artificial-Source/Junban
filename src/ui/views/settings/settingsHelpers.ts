/**
 * Pure helpers for Phase 4 Settings surfaces.
 */
import type { SettingsSection } from "../../hooks/useRouting";

export const SETTINGS_NAV: { section: SettingsSection; label: string; description: string }[] = [
  {
    section: "general",
    label: "Settings",
    description: "Appearance, defaults, planning, and shortcuts",
  },
  {
    section: "data",
    label: "Data",
    description: "Import, export, and complete backup",
  },
  {
    section: "hosted",
    label: "Hosted",
    description: "Allowed hosts and access token",
  },
  {
    section: "diagnostics",
    label: "Diagnostics",
    description: "Recent server diagnostic entries",
  },
];

export function primaryButtonClass(disabled?: boolean): string {
  return `inline-flex items-center justify-center rounded-lg bg-accent-action px-4 py-2 text-sm font-medium text-on-accent-action transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
    disabled ? "opacity-50" : ""
  }`;
}

export function secondaryButtonClass(disabled?: boolean): string {
  return `inline-flex items-center justify-center rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-on-surface transition-colors hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
    disabled ? "opacity-50" : ""
  }`;
}

export function downloadBlob(artifact: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(artifact.blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = artifact.filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function formatShortcutAction(action: string): string {
  return action
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function minutesToTimeInput(total: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.trunc(total)));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function timeInputToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** ASCII hostname without ports, wildcards, or path characters. */
export function isValidHostname(value: string): boolean {
  if (!value) return false;
  // Reject non-ASCII bytes.
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  if (
    value.includes("*") ||
    value.includes(":") ||
    value.includes("/") ||
    value.includes(" ") ||
    value.includes("@")
  ) {
    return false;
  }
  return /^[A-Za-z0-9.-]+$/.test(value);
}
