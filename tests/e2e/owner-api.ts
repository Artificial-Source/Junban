import { randomUUID } from "node:crypto";
import type { AppSettingsResponse } from "../../src/ui/api/types";
import type { ServerContext } from "./fixtures";

export async function ownerJson<T>(
  owner: ServerContext,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const response = await fetch(`${owner.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${owner.token}`,
      Origin: owner.baseUrl,
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
  return response.json();
}

/**
 * Capture the owner's settings now and return a function that puts them back. Spec files that
 * share one server across tests call it after each test, so no test depends on another's changes.
 */
export async function settingsRestorer(owner: ServerContext) {
  const initial = await ownerJson<AppSettingsResponse>(owner, "/settings");
  return () =>
    ownerJson(owner, "/settings", "PATCH", {
      appearance: initial.appearance,
      date_time: initial.date_time,
      features: initial.features,
      frog_morning_only: initial.frog_morning_only,
      keyboard_shortcuts: initial.keyboard_shortcuts,
      notifications: initial.notifications,
      planning: initial.planning,
      task_defaults: initial.task_defaults,
      visible_views: initial.visible_views,
    });
}

/** Enable the signed registry reference, using its declared permissions and generation. */
export async function enableReferencePomodoro(owner: ServerContext) {
  const registry = await ownerJson<{
    entries: Array<{ plugin_id: string; version: string; package_sha256: string }>;
  }>(owner, "/plugins/registry");
  const entry = registry.entries.find((candidate) => candidate.plugin_id === "pomodoro");
  if (!entry) throw new Error("Signed Pomodoro is absent from the verified registry");
  await ownerJson(owner, "/plugins/registry/pomodoro/install", "POST", {
    version: entry.version,
    expected_package_sha256: entry.package_sha256,
    replace_existing: false,
    allow_downgrade: false,
  });
  const installed = await ownerJson<{
    package_generation: number;
    requested_permissions: unknown[];
  }>(owner, "/plugins/pomodoro");
  await ownerJson(owner, "/plugins/pomodoro/grants", "PUT", {
    package_generation: installed.package_generation,
    permissions: installed.requested_permissions,
  });
  await ownerJson(owner, "/plugins/pomodoro/enable", "POST");
}
