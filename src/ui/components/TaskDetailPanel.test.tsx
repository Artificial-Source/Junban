import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutationResponse, TaskDto } from "../api/client";
import { TaskDetailPanel } from "./TaskDetailPanel";
import { buildTaskPatch } from "./taskDraft";

// React 19 act() requires this flag outside @testing-library.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function setSelectValue(el: HTMLSelectElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

const patchTask = vi.fn<(taskId: string, body: unknown) => Promise<MutationResponse | null>>();
const deleteTask = vi.fn<(taskId: string) => Promise<MutationResponse | null>>();
const completeTask = vi.fn();
const uncompleteTask = vi.fn();
const cancelTask = vi.fn();
const reopenTask = vi.fn();
const getTask = vi.fn();
const listTasks = vi.fn();

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({
    patchTask: (...args: [string, unknown]) => patchTask(...args),
    deleteTask: (...args: [string]) => deleteTask(...args),
    completeTask: (...args: unknown[]) => completeTask(...args),
    uncompleteTask: (...args: unknown[]) => uncompleteTask(...args),
    cancelTask: (...args: unknown[]) => cancelTask(...args),
    reopenTask: (...args: unknown[]) => reopenTask(...args),
  }),
}));

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: {
      projects: [],
      sections: [],
      tags: [],
      templates: [],
      saved_filters: [],
      revision: 1,
    },
    mutationPhase: "idle",
    mutationError: null,
    undo: vi.fn(),
    canUndo: false,
    undoStack: [],
    revision: 1,
  }),
}));

vi.mock("../hooks/useTaskDetail", () => ({
  useComments: () => ({ comments: [], loading: "ready", reload: vi.fn() }),
  useRelations: () => ({ blocks: [], blockedBy: [], loading: "ready" }),
  useTaskActivity: () => ({ activity: [], loading: "ready" }),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getTask: (...args: unknown[]) => getTask(...args),
    listTasks: (...args: unknown[]) => listTasks(...args),
    createComment: vi.fn(),
    patchComment: vi.fn(),
    deleteComment: vi.fn(),
    generateOperationId: () => "op-test",
  };
});

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Sample task",
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision: 1,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
    due_date: "2026-07-23",
    ...overrides,
  };
}

function mutationOk(): MutationResponse {
  return {
    event: {
      revision: 2,
      operation_id: "op-test",
      event_type: "task.updated",
      occurred_at: "2026-07-23T10:01:00Z",
      affected: { task_ids: [] },
      resync: { tasks: false, catalog: false },
    },
  };
}

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function Host({ task }: { task: TaskDto }) {
  const [open, setOpen] = useState(true);
  if (!open) {
    return createElement("button", { type: "button", id: "opener" }, "Opener");
  }
  return createElement(TaskDetailPanel, {
    task,
    onClose: () => setOpen(false),
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  patchTask.mockReset().mockResolvedValue(mutationOk());
  deleteTask.mockReset().mockResolvedValue(mutationOk());
  completeTask.mockReset();
  uncompleteTask.mockReset();
  cancelTask.mockReset();
  reopenTask.mockReset();
  getTask.mockReset().mockRejectedValue(new Error("none"));
  listTasks.mockReset().mockResolvedValue({
    tasks: [],
    revision: 1,
    as_of_date: "2026-07-23",
    next_cursor: null,
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("buildTaskPatch", () => {
  it("includes only changed fields and clears due_date with null", () => {
    const task = makeTask({ due_date: "2026-07-23", priority: 2, description: "old" });
    const draft = {
      title: "Sample task",
      description: "new body",
      priority: 2,
      due_date: "",
      deadline: "",
      someday: false,
      estimated_minutes: "",
      actual_minutes: "",
      dread: null,
      project_id: "",
      section_id: "",
      parent_id: "",
      tag_ids: [] as string[],
    };
    expect(buildTaskPatch(task, draft)).toEqual({
      description: "new body",
      due_date: null,
    });
  });

  it("returns null when nothing changed", () => {
    const task = makeTask();
    const draft = {
      title: task.title,
      description: task.description,
      priority: task.priority ?? null,
      due_date: task.due_date ?? "",
      deadline: "",
      someday: task.someday,
      estimated_minutes: "",
      actual_minutes: "",
      dread: null,
      project_id: "",
      section_id: "",
      parent_id: "",
      tag_ids: [] as string[],
    };
    expect(buildTaskPatch(task, draft)).toBeNull();
  });
});

describe("TaskDetailPanel", () => {
  it("keeps unsaved draft and comment text when an unrelated committed snapshot arrives (P2-FE-001)", async () => {
    const initial = makeTask({ title: "Sample task", revision: 1 });
    function DetailHost() {
      const [task, setTask] = useState(initial);
      return createElement(
        "div",
        null,
        createElement("button", {
          type: "button",
          id: "push-remote",
          onClick: () =>
            setTask(
              makeTask({
                title: "Remote title",
                description: "remote body",
                revision: 2,
                updated_at: "2026-07-23T11:00:00Z",
              }),
            ),
        }, "push"),
        createElement(TaskDetailPanel, { task, onClose: () => {} }),
      );
    }

    render(createElement(DetailHost));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    const comment = container.querySelector('input[placeholder="Add a comment…"]') as HTMLInputElement;

    await act(async () => {
      setInputValue(title, "Local unsaved title");
      setInputValue(comment, "Draft comment text");
    });

    await act(async () => {
      (container.querySelector("#push-remote") as HTMLButtonElement).click();
    });

    expect((container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value).toBe(
      "Local unsaved title",
    );
    expect(
      (container.querySelector('input[placeholder="Add a comment…"]') as HTMLInputElement).value,
    ).toBe("Draft comment text");
    expect(container.textContent).toContain("This task changed elsewhere");
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it("shows stale notice on dirty same-task remote change and Reload restores committed fields (P2-FE-001)", async () => {
    const initial = makeTask({ title: "Original", revision: 1 });
    function DetailHost() {
      const [task, setTask] = useState(initial);
      return createElement(
        "div",
        null,
        createElement("button", {
          type: "button",
          id: "push-remote",
          onClick: () =>
            setTask(
              makeTask({
                title: "Server wins",
                revision: 3,
                updated_at: "2026-07-23T12:00:00Z",
              }),
            ),
        }, "push"),
        createElement(TaskDetailPanel, { task, onClose: () => {} }),
      );
    }

    render(createElement(DetailHost));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(title, "My local edit");
    });

    await act(async () => {
      (container.querySelector("#push-remote") as HTMLButtonElement).click();
    });

    expect((container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value).toBe(
      "My local edit",
    );
    const reload = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Reload",
    ) as HTMLButtonElement;
    expect(reload).toBeTruthy();

    await act(async () => {
      reload.click();
    });

    expect((container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value).toBe(
      "Server wins",
    );
    expect(container.textContent).not.toContain("This task changed elsewhere");
  });

  it("saves all draft field changes in one PATCH when Save is pressed", async () => {
    render(createElement(Host, { task: makeTask({ due_date: "2026-07-23", priority: null }) }));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    const due = container.querySelector("#task-due-date") as HTMLInputElement;
    const priority = container.querySelector('select[aria-label="Priority"]') as HTMLSelectElement;
    const save = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Save",
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(title, "Renamed task");
      setInputValue(due, "2026-08-01");
      setSelectValue(priority, "1");
    });

    expect(patchTask).not.toHaveBeenCalled();

    await act(async () => {
      save.click();
    });

    expect(patchTask).toHaveBeenCalledTimes(1);
    expect(patchTask).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", {
      title: "Renamed task",
      due_date: "2026-08-01",
      priority: 1,
    });
  });

  it("clears due date in the draft and sends null on Save", async () => {
    render(createElement(Host, { task: makeTask({ due_date: "2026-07-23" }) }));

    const clear = container.querySelector('button[aria-label="Clear due date"]') as HTMLButtonElement;
    const save = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Save",
    ) as HTMLButtonElement;

    await act(async () => {
      clear.click();
    });
    expect((container.querySelector("#task-due-date") as HTMLInputElement).value).toBe("");
    expect(patchTask).not.toHaveBeenCalled();

    await act(async () => {
      save.click();
    });

    expect(patchTask).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", {
      due_date: null,
    });
  });

  it("closes on Escape and restores focus to the opener", async () => {
    const opener = document.createElement("button");
    opener.type = "button";
    opener.textContent = "Open";
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    render(createElement(Host, { task: makeTask() }));
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();

    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("does not expose recurrence_rule controls", () => {
    render(createElement(Host, { task: makeTask({ recurrence_rule: "FREQ=DAILY" }) }));
    const text = container.textContent ?? "";
    expect(text.toLowerCase()).not.toContain("recurrence");
    expect(container.querySelector('input[placeholder*="FREQ"]')).toBeNull();
  });

  it("asks for in-product confirmation before deleting", async () => {
    render(createElement(Host, { task: makeTask() }));

    const deleteBtn = container.querySelector(
      'button[aria-label="Delete task"]',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteBtn.click();
    });

    expect(deleteTask).not.toHaveBeenCalled();
    const confirm = document.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(confirm).toBeTruthy();
    expect(confirm.textContent).toContain("Delete task?");

    const confirmBtn = Array.from(confirm.querySelectorAll("button")).find((btn) =>
      btn.getAttribute("aria-label")?.includes("Delete task"),
    ) as HTMLButtonElement;

    await act(async () => {
      confirmBtn.click();
    });

    expect(deleteTask).toHaveBeenCalledTimes(1);
    expect(deleteTask).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
  });
});
