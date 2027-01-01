import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listCalendarTasks, type CommittedEventDto, type TaskDto } from "../api/client";
import type { WorkspaceContextValue } from "../context/WorkspaceContext";
import { Calendar } from "./Calendar";

vi.mock("../api/client", async (load) => ({
  ...(await load<typeof import("../api/client")>()),
  listCalendarTasks: vi.fn(),
}));

const patchTask = vi.fn();
vi.mock("../hooks/useTaskMutations", () => ({ useTaskMutations: () => ({ patchTask }) }));

let onEvent: Parameters<WorkspaceContextValue["registerTaskEventHandler"]>[0] | undefined;
let onResync: Parameters<WorkspaceContextValue["registerTaskResyncHandler"]>[0] | undefined;
const workspace = {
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
vi.mock("../context/WorkspaceContext", () => ({ useWorkspace: () => workspace }));

const task: TaskDto = {
  id: "task",
  project_id: "project",
  title: "Prepare notes",
  description: "",
  status: "pending",
  someday: false,
  due_date: "2026-07-23",
  tag_ids: [],
  sort_order: 0,
  revision: 1,
  created_at: "2026-07-22T10:00:00Z",
  updated_at: "2026-07-22T10:00:00Z",
};
const change: CommittedEventDto = {
  event_type: "task.updated",
  revision: 2,
  operation_id: "change",
  occurred_at: "2026-07-23T10:00:00Z",
  affected: { task_ids: [task.id] },
  resync: { tasks: false, settings: false, catalog: false },
};
const list = vi.mocked(listCalendarTasks);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 6, 23, 12));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  list.mockResolvedValue({ revision: 1, tasks: [task] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function showCalendar(projectId?: string) {
  render(<Calendar projectId={projectId} onSelectTask={vi.fn()} onToggleTask={vi.fn()} />);
  return screen.findByRole("button", { name: "Open task: Prepare notes" });
}

it("refreshes once for a completion receipt and its matching stream event", async () => {
  await showCalendar();
  const completion = { ...change, event_type: "task.completed" };
  list.mockResolvedValue({ revision: 2, tasks: [{ ...task, status: "completed", revision: 2 }] });

  await act(async () => {
    await onEvent?.(completion, true);
  });
  expect(screen.getByRole("button", { name: "Mark task incomplete: Prepare notes" })).toBeTruthy();
  await act(async () => {
    await onEvent?.(completion);
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it("keeps the project filter when a remote edit refreshes the visible week", async () => {
  await showCalendar("project");
  list.mockResolvedValue({ revision: 2, tasks: [{ ...task, title: "New title", revision: 2 }] });
  await act(async () => {
    await onEvent?.(change);
  });
  expect(screen.getByRole("button", { name: "Open task: New title" })).toBeTruthy();
  expect(list).toHaveBeenLastCalledWith({
    from: "2026-07-19",
    to: "2026-07-25",
    project_id: "project",
  });
});

it("ignores unrelated settings events and clears removed tasks on resync", async () => {
  await showCalendar();
  await act(async () => {
    await onEvent?.({
      ...change,
      event_type: "settings.updated",
      affected: {},
      resync: { tasks: false, catalog: false, settings: true },
    });
  });
  expect(list).toHaveBeenCalledTimes(1);

  list.mockResolvedValue({ revision: 3, tasks: [] });
  await act(async () => {
    await onResync?.();
  });
  expect(screen.queryByRole("button", { name: "Open task: Prepare notes" })).toBeNull();
  expect(screen.getByRole("region", { name: "Calendar week" })).toBeTruthy();
});

it("keeps the new week when an earlier week's reschedule finishes after navigation", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  patchTask.mockImplementation(async () => {
    await pending;
    await onEvent?.(change, true);
    return { event: change };
  });
  const open = await showCalendar();
  fireEvent.click(open);
  fireEvent.click(screen.getByRole("button", { name: "Move later one day" }));
  expect(patchTask).toHaveBeenCalledWith(task.id, { due_date: "2026-07-24" }, "Reschedule task");

  const next = { ...task, id: "next", title: "Send notes", due_date: "2026-07-30" };
  list.mockImplementation(async ({ from }) => ({
    revision: 2,
    tasks: from === "2026-07-26" ? [next] : [{ ...task, due_date: "2026-07-24" }],
  }));
  fireEvent.click(screen.getByRole("button", { name: "Next week" }));
  await screen.findByRole("button", { name: "Open task: Send notes" });

  await act(async () => release());
  expect(list).toHaveBeenLastCalledWith({ from: "2026-07-26", to: "2026-08-01" });
  expect(screen.getByRole("button", { name: "Open task: Send notes" })).toBeTruthy();
});

it("moves from the last confirmed date while the week refresh is pending", async () => {
  const open = await showCalendar();
  fireEvent.click(open);
  let finish!: (value: Awaited<ReturnType<typeof listCalendarTasks>>) => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const moved = { ...task, due_date: "2026-07-24", revision: 2 };
  const event = { ...change, snapshot: { resource_type: "task" as const, task: moved } };
  patchTask
    .mockImplementationOnce(async () => {
      onEvent?.(event, true);
      return { event };
    })
    .mockResolvedValueOnce(null);

  const later = screen.getByRole("button", { name: "Move later one day" });
  await act(async () => {
    fireEvent.click(later);
  });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => {
    fireEvent.click(later);
  });
  await act(async () => finish({ revision: 2, tasks: [moved] }));
  expect(patchTask).toHaveBeenNthCalledWith(
    2,
    task.id,
    { due_date: "2026-07-25" },
    "Reschedule task",
  );
});

it("rejects an incomplete stream resync and lets the user retry the current range", async () => {
  await showCalendar();
  list.mockRejectedValueOnce(new Error("disconnected"));
  await act(async () => {
    await expect(onResync!()).rejects.toThrow("disconnected");
  });
  expect(screen.getByRole("button", { name: "Open task: Prepare notes" })).toBeTruthy();
  list.mockResolvedValueOnce({ revision: 3, tasks: [] });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  });
  expect(screen.queryByRole("button", { name: "Open task: Prepare notes" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

it("keeps the focused calendar task mounted while a reconnect refreshes it", async () => {
  const open = await showCalendar();
  let finish!: (value: Awaited<ReturnType<typeof listCalendarTasks>>) => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  open.focus();
  let refresh: void | Promise<void> = undefined;
  await act(async () => {
    refresh = onResync?.(true);
  });
  const retainedFocus = document.activeElement === open;
  await act(async () => {
    finish({ revision: 1, tasks: [task] });
    await refresh;
  });
  expect(retainedFocus).toBe(true);
  expect(document.activeElement).toBe(open);
});
