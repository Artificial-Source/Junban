/**
 * Motivation view loads server dopamine/frog/jar facts deterministically.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommittedEventDto, TaskDto } from "../api/client";
import type { WorkspaceContextValue } from "../context/WorkspaceContext";
import { DopamineMenu } from "./DopamineMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getDopamineMenu = vi.fn();
const getEatTheFrog = vi.fn();
const getTaskJar = vi.fn();
let features = { eat_the_frog_enabled: true, task_jar_enabled: true };
let onEvent: Parameters<WorkspaceContextValue["registerTaskEventHandler"]>[0] | undefined;
let onResync: Parameters<WorkspaceContextValue["registerTaskResyncHandler"]>[0] | undefined;
const listeners = {
  registerTaskEventHandler(handler) {
    onEvent = handler;
    return () => {
      onEvent = undefined;
    };
  },
  registerTaskResyncHandler(handler) {
    onResync = handler;
    return () => {
      onResync = undefined;
    };
  },
} satisfies Pick<WorkspaceContextValue, "registerTaskEventHandler" | "registerTaskResyncHandler">;
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({ ...listeners, revision: 1, settings: { features } }),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getDopamineMenu: (...args: unknown[]) => getDopamineMenu(...args),
    getEatTheFrog: (...args: unknown[]) => getEatTheFrog(...args),
    getTaskJar: (...args: unknown[]) => getTaskJar(...args),
  };
});

vi.mock("../hooks/useToday", () => ({
  useToday: () => "2026-07-23",
}));

vi.mock("../components/TaskList", () => ({
  TaskList: ({ tasks }: { tasks: TaskDto[] }) =>
    createElement(
      "ul",
      null,
      tasks.map((task) => createElement("li", { key: task.id }, task.title)),
    ),
}));

const frog: TaskDto = {
  id: "frog-1",
  title: "Hardest task",
  description: "",
  someday: false,
  tag_ids: [],
  sort_order: 0,
  status: "pending",
  dread: 5,
  created_at: "2026-07-23T00:00:00Z",
  updated_at: "2026-07-23T00:00:00Z",
  revision: 1,
};

const jar: TaskDto = {
  id: "jar-1",
  title: "Jar pick",
  description: "",
  someday: false,
  tag_ids: [],
  sort_order: 0,
  status: "pending",
  due_date: "2026-07-23",
  created_at: "2026-07-23T00:00:00Z",
  updated_at: "2026-07-23T00:00:00Z",
  revision: 1,
};

const quick: TaskDto = {
  id: "quick-1",
  title: "Two minute win",
  description: "",
  someday: false,
  tag_ids: [],
  sort_order: 0,
  status: "pending",
  estimated_minutes: 5,
  created_at: "2026-07-23T00:00:00Z",
  updated_at: "2026-07-23T00:00:00Z",
  revision: 1,
};

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(ui);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  getDopamineMenu.mockResolvedValue({
    revision: 1,
    task_ids: ["quick-1"],
    tasks: [quick],
  });
  getEatTheFrog.mockResolvedValue({ revision: 1, task: frog });
  getTaskJar.mockResolvedValue({ revision: 1, task_ids: ["jar-1"], tasks: [jar] });
  features = { eat_the_frog_enabled: true, task_jar_enabled: true };
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.clearAllMocks();
});

describe("DopamineMenu motivation", () => {
  it("shows quick wins and the frog immediately but draws from the jar only on request", async () => {
    await act(async () => {
      render(
        createElement(DopamineMenu, {
          onToggleTask: async () => true,
          onSelectTask: () => {},
          selectedTaskId: null,
        }),
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Two minute win");
    expect(container.textContent).toContain("Hardest task");
    expect(container.querySelector('[aria-label="Pick a random task"]')).not.toBeNull();
    expect(getTaskJar).not.toHaveBeenCalled();
  });

  it("hides frog and jar cards when temporal settings disable them", async () => {
    features = { eat_the_frog_enabled: false, task_jar_enabled: false };

    await act(async () => {
      render(
        createElement(DopamineMenu, {
          onToggleTask: async () => true,
          onSelectTask: () => {},
          selectedTaskId: null,
        }),
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Two minute win");
    expect(container.textContent).not.toContain("Hardest task");
    expect(container.querySelector('[aria-label="Pick a random task"]')).toBeNull();
  });
});

describe("Quick Wins live changes", () => {
  afterEach(() => {
    getDopamineMenu.mockReset();
  });

  beforeEach(async () => {
    features = { eat_the_frog_enabled: false, task_jar_enabled: false };
    await act(async () => {
      render(<DopamineMenu onToggleTask={vi.fn()} onSelectTask={vi.fn()} selectedTaskId={null} />);
    });
    expect(container.textContent).toContain(quick.title);
  });

  it("shows remote edits in server order and coalesces overlapping notifications", async () => {
    const edited = { ...quick, title: "Send the note", revision: 2 };
    const first = { ...quick, id: "first", title: "Check the address" };
    const change: CommittedEventDto = {
      event_type: "task.updated",
      revision: 2,
      operation_id: "edit",
      occurred_at: "2026-07-23T10:00:00Z",
      affected: { task_ids: [quick.id] },
      resync: { tasks: false, settings: false, catalog: false },
    };
    const menu = { revision: 2, task_ids: [first.id, edited.id], tasks: [edited, first] };
    let release!: (value: typeof menu) => void;
    const pending = new Promise<typeof menu>((resolve) => {
      release = resolve;
    });
    getDopamineMenu.mockReturnValueOnce(pending);
    await act(async () => {
      const receipt = onEvent?.(change, true);
      const echo = onEvent?.(change);
      release(menu);
      await Promise.all([receipt, echo]);
    });

    expect(Array.from(container.querySelectorAll("li"), (row) => row.textContent)).toEqual([
      first.title,
      edited.title,
    ]);
    expect(getDopamineMenu).toHaveBeenCalledTimes(2);
  });

  it("removes a task that left Quick Wins while the stream was disconnected", async () => {
    getDopamineMenu.mockResolvedValueOnce({ revision: 3, task_ids: [], tasks: [] });
    await act(async () => {
      await onResync?.();
    });
    expect(container.textContent).not.toContain(quick.title);
    expect(container.textContent).toContain("No quick wins right now.");
  });
});
