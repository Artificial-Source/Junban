/**
 * Today progress: the ring and the empty state follow the owner's count of
 * tasks finished today, because the list itself only holds pending tasks.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommittedEventDto, TaskDto, TaskListParams, TaskListResponse } from "../api/client";
import { Today } from "./Today";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-07-23";
const listTasks = vi.fn<(params?: TaskListParams) => Promise<TaskListResponse>>();
const taskEventHandlers = new Set<(event: CommittedEventDto) => void | Promise<void>>();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    listTasks: (params?: TaskListParams) => listTasks(params),
    hasStoredToken: () => true,
  };
});

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    settings: null,
    showGettingStarted: false,
    registerTaskEventHandler: (handler: (event: CommittedEventDto) => void) => {
      taskEventHandlers.add(handler);
      return () => taskEventHandlers.delete(handler);
    },
    registerTaskResyncHandler: () => () => {},
  }),
}));

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({ patchTask: vi.fn() }),
}));

vi.mock("../components/TaskInput", () => ({ TaskInput: () => null }));

function task(id: string, title: string, dueDate: string): TaskDto {
  return {
    id,
    title,
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision: 1,
    due_date: dueDate,
    created_at: "2026-07-22T10:00:00Z",
    updated_at: "2026-07-22T10:00:00Z",
  };
}

function page(tasks: TaskDto[], completedToday: number, revision = 1): TaskListResponse {
  return { tasks, revision, as_of_date: TODAY, completed_today: completedToday };
}

let container: HTMLDivElement;
let root: Root;

async function renderToday() {
  await act(async () => {
    root.render(
      createElement(Today, {
        onOpenAiSettings: () => {},
        onToggleTask: async () => true,
        onSelectTask: () => {},
        selectedTaskId: null,
      }),
    );
    // Let the first list read settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const ring = () => container.querySelector('[aria-label$="tasks completed"]');

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  taskEventHandlers.clear();
  listTasks.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Today progress", () => {
  it("fills the ring and celebrates once the last task due today is finished", async () => {
    const last = task("11111111-1111-4111-8111-111111111111", "Send the invoice", TODAY);
    listTasks.mockResolvedValueOnce(page([last], 2));
    await renderToday();
    expect(ring()?.getAttribute("aria-label")).toBe("2 of 3 tasks completed");

    listTasks.mockResolvedValueOnce(page([], 3, 2));
    await act(async () => {
      for (const handler of taskEventHandlers) {
        await handler({
          revision: 2,
          operation_id: "22222222-2222-4222-8222-222222222222",
          event_type: "task.completed",
          occurred_at: "2026-07-23T15:00:00Z",
          affected: { task_ids: [last.id] },
          resync: { tasks: false, catalog: false, settings: false },
          snapshot: {
            resource_type: "task",
            task: { ...last, status: "completed", completed_at: "2026-07-23T15:00:00Z" },
          },
        });
      }
    });

    expect(ring()?.getAttribute("aria-label")).toBe("3 of 3 tasks completed");
    expect(container.textContent).toContain("All done — 3 finished today");
  });

  it("keeps the plain empty state when nothing was finished today", async () => {
    listTasks.mockResolvedValueOnce(page([], 0));
    await renderToday();
    expect(container.textContent).toContain("Nothing due today.");
    expect(container.textContent).not.toContain("All done");
    expect(ring()).toBeNull();
  });

  it("does not call the day done while overdue tasks remain", async () => {
    listTasks.mockResolvedValueOnce(page([task("o1", "Renew passport", "2026-07-20")], 2));
    await renderToday();
    expect(container.textContent).toContain("Nothing else due today.");
    expect(container.textContent).not.toContain("All done");
  });

  it("keeps the ring short of full while overdue tasks remain", async () => {
    // One overdue task was finished today; two are still overdue and nothing is due today.
    listTasks.mockResolvedValueOnce(
      page([task("o1", "Renew passport", "2026-07-20"), task("o2", "Book MOT", "2026-07-21")], 1),
    );
    await renderToday();
    expect(ring()?.getAttribute("aria-label")).toBe("1 of 3 tasks completed");
    expect(container.textContent).toContain("2 tasks");
  });

  it("removes a deleted pending task without reading the list again", async () => {
    const kept = task("11111111-1111-4111-8111-111111111111", "Send the invoice", TODAY);
    const gone = task("33333333-3333-4333-8333-333333333333", "Call the bank", TODAY);
    listTasks.mockResolvedValueOnce(page([kept, gone], 1));
    await renderToday();
    const deleted = (revision: number, taskId: string): CommittedEventDto => ({
      revision,
      operation_id: "44444444-4444-4444-8444-44444444444" + revision,
      event_type: "task.deleted",
      occurred_at: "2026-07-23T15:00:00Z",
      affected: { task_ids: [taskId] },
      resync: { tasks: false, catalog: false, settings: false },
    });
    const deliver = (event: CommittedEventDto) =>
      act(async () => {
        for (const handler of taskEventHandlers) await handler(event);
      });

    await deliver(deleted(2, gone.id));
    expect(listTasks).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("Call the bank");
    expect(ring()?.getAttribute("aria-label")).toBe("1 of 2 tasks completed");

    // A task the list does not hold may be one the owner counted as finished today.
    listTasks.mockResolvedValueOnce(page([kept], 0, 3));
    await deliver(deleted(3, "55555555-5555-4555-8555-555555555555"));
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(ring()?.getAttribute("aria-label")).toBe("0 of 1 tasks completed");
  });
});
