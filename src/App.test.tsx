import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { clearStoredToken, getStoredToken } from "./ui/api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const passThrough = ({ children }: { children?: ReactNode }) => <>{children}</>;
vi.mock("./ui/context/WorkspaceContext", () => ({ WorkspaceProvider: passThrough }));
vi.mock("./ui/plugins/PluginProvider", () => ({ PluginProvider: passThrough }));
vi.mock("./ui/desktop/DesktopStatus", () => ({ DesktopStatusProvider: passThrough }));
vi.mock("./ui/desktop/DesktopWindowFrame", () => ({ DesktopWindowFrame: passThrough }));
vi.mock("./ui/app/AppLayout", () => ({ AppLayout: () => <p>Workspace</p> }));

afterEach(() => {
  clearStoredToken();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

it("asks for the desktop session before React mounts and uses that one answer", async () => {
  const invoke = vi.fn().mockResolvedValue("synthetic-launch-token");
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });
  // Imported here because App asks at module evaluation, which must see the injected IPC.
  const { default: App } = await import("./App");
  expect(invoke.mock.calls).toEqual([["desktop_bootstrap", {}]]);

  const node = document.createElement("div");
  const root = createRoot(node);
  await act(async () => root.render(<App />));
  expect(node.textContent).toBe("Workspace");
  expect(getStoredToken()).toBe("synthetic-launch-token");
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
