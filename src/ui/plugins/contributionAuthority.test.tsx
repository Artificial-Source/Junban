import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { PluginCommandDialog, PluginSidebarPanels, PluginViewHost } from "./contributions";
import { DeclarativeRenderer } from "./DeclarativeRenderer";
import { parseInstalledPlugin } from "./parsers";
import { PluginProvider, usePlugins } from "./PluginProvider";
import type { PluginContribution, PluginSurface, RenderedContribution } from "./types";

const transport = vi.hoisted(() => ({
  listContributions: vi.fn(),
  renderSurface: vi.fn(),
  invokeCommand: vi.fn(),
  invokeSurfaceAction: vi.fn(),
}));
const control = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock("./transport", () => transport);
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  subscribeControlEvents: control.subscribe,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let wake: (payload: unknown) => void;

beforeEach(() => {
  vi.resetAllMocks();
  control.subscribe.mockImplementation((_path: string, notify: (payload: unknown) => void) => {
    wake = notify;
    return () => undefined;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function panel(pluginId: string, activationEpoch = 1): PluginContribution {
  return {
    contributionId: `${pluginId}:panel`,
    pluginId,
    localId: "panel",
    kind: "panel",
    title: pluginId,
    description: null,
    location: "sidebar",
    actions: ["apply"],
    packageGeneration: 1,
    activationEpoch,
    hostSessionId: `session-${activationEpoch}`,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function surface(surfaceId: string, field?: string): PluginSurface {
  return {
    surfaceId,
    rootIndex: 0,
    nodes: [
      { id: "root", parentIndex: null, content: { tag: "stack", val: { align: "start", gap: 4 } } },
      ...(field
        ? [
            {
              id: "field",
              parentIndex: 0,
              content: {
                tag: "text-input" as const,
                val: {
                  actionId: field,
                  label: field,
                  value: { tag: "string-value" as const, val: "" },
                  options: [],
                },
              },
            },
          ]
        : []),
      {
        id: "apply",
        parentIndex: 0,
        content: {
          tag: "button",
          val: { actionId: "apply", label: "Apply", tone: "neutral", icon: null },
        },
      },
    ],
  };
}

function receipt(contribution: PluginContribution, field?: string): RenderedContribution {
  return {
    ...contribution,
    surfaceId: contribution.localId,
    surface: surface(contribution.localId, field),
  };
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text,
  );
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}

function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("renders healthy panels independently and invalidates only the plugin that changed", async () => {
  const a = panel("First plugin");
  const b = panel("Second plugin");
  const slow = deferred<RenderedContribution>();
  transport.listContributions.mockResolvedValue([a, b]);
  transport.renderSurface.mockImplementation((id: string) =>
    id === a.pluginId ? slow.promise : Promise.resolve(receipt(b, "Second field")),
  );
  await act(async () =>
    root.render(
      <PluginProvider>
        <PluginSidebarPanels />
      </PluginProvider>,
    ),
  );
  expect(container.textContent).toContain("Loading First plugin…");
  expect(container.textContent).toContain("Second field");
  await act(async () => slow.reject(new Error("First render failed")));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("First render failed");
  expect(button("Retry First plugin")).toBeTruthy();
  await act(async () => wake({ plugin_id: b.pluginId }));
  expect(transport.renderSurface.mock.calls.map(([id]) => id)).toEqual([
    a.pluginId,
    b.pluginId,
    b.pluginId,
  ]);
});

it("retries renderer admission only for a bounded busy plugin, and refreshes fences after a stream gap", async () => {
  vi.useFakeTimers();
  try {
    const entry = panel("Serialized plugin");
    transport.listContributions.mockResolvedValue([entry]);
    const busy = new ApiError("The plugin is already running", {
      status: 429,
      code: "plugin_busy",
      retryable: true,
      requestId: "plugin-test",
    });
    transport.renderSurface
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce(receipt(entry, "Recovered panel"));
    await act(async () =>
      root.render(
        <PluginProvider>
          <PluginSidebarPanels />
        </PluginProvider>,
      ),
    );
    expect(container.textContent).toContain("Loading Serialized plugin…");
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(container.textContent).toContain("Recovered panel");
    transport.listContributions.mockResolvedValue([]);
    await act(async () => wake({ plugin_id: null }));
    expect(container.querySelector('[data-testid="plugin-sidebar-panels"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(transport.listContributions).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("does not retry a stale authority in a loop, and rejects a late response from the old fence", async () => {
  const a = panel("Example plugin");
  const b = panel(a.pluginId, 2);
  let admitted = a;
  const late = deferred<RenderedContribution>();
  transport.listContributions.mockImplementation(async () => [admitted]);
  transport.renderSurface
    .mockRejectedValueOnce(
      new ApiError("Fence is stale", {
        status: 409,
        code: "plugin_stale_authority",
        retryable: false,
        requestId: "plugin-test",
      }),
    )
    .mockImplementationOnce(() => late.promise)
    .mockResolvedValueOnce(receipt(b, "Current field"));
  function View() {
    const { contributions, refreshContributions } = usePlugins();
    return (
      <>
        <button onClick={() => void refreshContributions()}>Rediscover</button>
        {contributions[0] && <PluginViewHost contribution={contributions[0]} />}
      </>
    );
  }
  await act(async () =>
    root.render(
      <PluginProvider>
        <View />
      </PluginProvider>,
    ),
  );
  expect(container.textContent).toContain("Fence is stale");
  expect(transport.renderSurface).toHaveBeenCalledTimes(1);
  await act(async () => button("Retry Example plugin").click());
  const oldSignal = transport.renderSurface.mock.calls[1]?.[3]?.signal as AbortSignal;
  admitted = b;
  await act(async () => button("Rediscover").click());
  expect(oldSignal.aborted).toBe(true);
  await act(async () => late.resolve(receipt(a, "Old field")));
  expect(container.textContent).toContain("Current field");
  expect(container.textContent).not.toContain("Old field");
});

it("does not transfer form state or submit fields removed by a replacement tree", async () => {
  const action = vi.fn();
  await act(async () =>
    root.render(<DeclarativeRenderer surface={surface("same", "previous")} onAction={action} />),
  );
  await act(async () => edit(container.querySelector("input")!, "Private draft"));
  expect(container.querySelector("input")?.value).toBe("Private draft");
  await act(async () =>
    root.render(<DeclarativeRenderer surface={surface("same", "current")} onAction={action} />),
  );
  expect(container.querySelector("input")?.value).toBe("");
  await act(async () => edit(container.querySelector("input")!, "New draft"));
  await act(async () => button("Apply").click());
  expect(action).toHaveBeenCalledWith("apply", [
    { name: "current", value: { tag: "string-value", val: "New draft" } },
  ]);
});

it("keeps a rejected required command actionable, without dispatching missing IDs", async () => {
  const command: PluginContribution = {
    ...panel("Signed plugin"),
    kind: "command",
    title: "Bulk complete tasks",
    inputs: [
      {
        id: "task-ids",
        label: "Tasks",
        kind: "task-id-list",
        description: "Task identities",
        required: true,
      },
    ],
  };
  transport.listContributions.mockResolvedValue([command]);
  transport.invokeCommand.mockResolvedValue({ status: "failed", rejection: "invalid_effect" });
  function Dialog() {
    const { contributions } = usePlugins();
    return contributions.length ? (
      <PluginCommandDialog contribution={command} onClose={() => undefined} />
    ) : null;
  }
  await act(async () =>
    root.render(
      <PluginProvider>
        <Dialog />
      </PluginProvider>,
    ),
  );
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })),
  );
  expect(transport.invokeCommand).not.toHaveBeenCalled();
  const taskId = "11111111-1111-4111-8111-111111111111";
  await act(async () => edit(container.querySelector("textarea")!, taskId));
  await act(async () => button("Retry command").click());
  expect(transport.invokeCommand.mock.calls[0]?.[3]).toEqual([
    { name: "task-ids", value: { tag: "task-id-list", val: [taskId] } },
  ]);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("invalid_effect");
  expect(container.textContent).not.toContain("Command completed.");
  expect(button("Retry command").disabled).toBe(false);
});

it("does not treat a community package with a reference ID or signer prefix as bundled", () => {
  const raw = {
    plugin_id: "pomodoro-rust",
    publisher_key_id: "junban-builtin-lookalike",
    name: "Pomodoro",
    description: "Example",
    version: "1.0",
    package_sha256: "digest",
    package_generation: 1,
    activation_epoch: 1,
    desired_enabled: false,
    runtime_state: "disabled",
    requested_permissions: [],
    granted_permissions: [],
    dependencies_satisfied: true,
    settings: [],
    failure_count: 0,
    installed_at: "now",
    updated_at: "now",
  };
  expect(parseInstalledPlugin({ ...raw, provenance: "community" }).builtin).toBe(false);
  expect(parseInstalledPlugin({ ...raw, provenance: "bundled" }).builtin).toBe(true);
  expect(() => parseInstalledPlugin(raw)).toThrow("provenance");
});
