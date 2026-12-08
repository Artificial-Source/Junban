import { afterEach, expect, it, vi } from "vitest";
import { desktop } from "./bridge";

// Fetching this module before the first native command delays every desktop launch.
vi.mock("@tauri-apps/api/core", () => {
  throw new Error("@tauri-apps/api/core was loaded");
});

function injectIpc(invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>) {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });
}

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

it("asks the injected IPC for the session token without loading the Tauri core module", async () => {
  const invoke = vi.fn().mockResolvedValue("synthetic-launch-token");
  injectIpc(invoke);
  await expect(desktop.bootstrap()).resolves.toBe("synthetic-launch-token");
  expect(invoke.mock.calls).toEqual([["desktop_bootstrap", {}]]);
});

it("reports a native string refusal as an Error", async () => {
  injectIpc(vi.fn().mockRejectedValue("Command refused for this window"));
  await expect(desktop.status()).rejects.toThrow(new Error("Command refused for this window"));
});
