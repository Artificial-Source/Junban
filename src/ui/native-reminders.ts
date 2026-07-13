import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "../utils/tauri.js";

export const NATIVE_REMINDER_HEARTBEAT_EVENT = "junban://reminder-heartbeat";

export type NativeNotificationPermission =
  | "granted"
  | "denied"
  | "prompt"
  | "prompt-with-rationale";

export interface NativeNotificationStatus {
  available: boolean;
  permission: NativeNotificationPermission;
  externalSuppressionDetectable: false;
  windowsInstalledAppRequired: boolean;
}

export interface NativeReminderPayload {
  occurrenceId: string;
  taskId: string;
  title: string;
}

export interface NativeReminderHeartbeat {
  sequence: number;
  emittedAtMs: number;
}

function isPermission(value: unknown): value is NativeNotificationPermission {
  return (
    value === "granted" ||
    value === "denied" ||
    value === "prompt" ||
    value === "prompt-with-rationale"
  );
}

function parseStatus(value: unknown): NativeNotificationStatus {
  if (!value || typeof value !== "object") throw new Error("Invalid native notification status");
  const candidate = value as Partial<NativeNotificationStatus>;
  if (
    typeof candidate.available !== "boolean" ||
    !isPermission(candidate.permission) ||
    candidate.externalSuppressionDetectable !== false ||
    typeof candidate.windowsInstalledAppRequired !== "boolean"
  ) {
    throw new Error("Invalid native notification status");
  }
  return candidate as NativeNotificationStatus;
}

function parseHeartbeat(value: unknown): NativeReminderHeartbeat | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<NativeReminderHeartbeat>;
  if (
    !Number.isSafeInteger(candidate.sequence) ||
    (candidate.sequence ?? 0) < 1 ||
    !Number.isSafeInteger(candidate.emittedAtMs) ||
    (candidate.emittedAtMs ?? -1) < 0
  ) {
    return null;
  }
  return candidate as NativeReminderHeartbeat;
}

export async function getNativeNotificationStatus(): Promise<NativeNotificationStatus> {
  if (!isTauri()) throw new Error("Native notifications are unavailable outside Tauri");
  return parseStatus(await invoke<unknown>("native_notification_status"));
}

export async function requestNativeNotificationPermission(): Promise<NativeNotificationStatus> {
  if (!isTauri()) throw new Error("Native notifications are unavailable outside Tauri");
  return parseStatus(await invoke<unknown>("native_request_notification_permission"));
}

export async function deliverNativeReminder(payload: NativeReminderPayload): Promise<void> {
  if (!isTauri()) throw new Error("Native reminders are unavailable outside Tauri");
  const result = await invoke<unknown>("deliver_native_reminder", { payload });
  if (
    !result ||
    typeof result !== "object" ||
    (result as { accepted?: unknown }).accepted !== true
  ) {
    throw new Error("Native reminder was not accepted");
  }
}

export async function listenForNativeReminderHeartbeats(
  onHeartbeat: (heartbeat: NativeReminderHeartbeat) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<unknown>(NATIVE_REMINDER_HEARTBEAT_EVENT, (event) => {
    const heartbeat = parseHeartbeat(event.payload);
    if (heartbeat) onHeartbeat(heartbeat);
  });
}
