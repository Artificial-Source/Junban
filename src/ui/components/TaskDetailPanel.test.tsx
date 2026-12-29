import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  NetworkError,
  type MutationResponse,
  type TaskDto,
  type TaskListResponse,
} from "../api/client";
import type { CommentDto } from "../api/types";
import { TaskDetailPanel } from "./TaskDetailPanel";
import { TaskContextMenu } from "./TaskContextMenu";
import { appPathname } from "../lib/routeLocation";
import { buildTaskPatch, draftFromTask, localDateTimeInputFromInstant } from "./taskDraft";
import { FormDraftProvider } from "../context/FormDrafts";
import type { MutationOperation } from "../hooks/useMutations";

// React 19 act() requires this flag outside @testing-library.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const testEnvironment = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }
).process.env;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Type into a task search and let exactly its 200 ms debounce elapse. */
async function typeSearch(el: HTMLInputElement, value: string) {
  vi.useFakeTimers();
  try {
    await act(async () => {
      setInputValue(el, value);
      await vi.advanceTimersByTimeAsync(200);
    });
  } finally {
    vi.useRealTimers();
  }
}

const patchTask =
  vi.fn<
    (taskId: string, body: unknown, operationId: string, epoch: string) => Promise<MutationResponse>
  >();
const deleteTask = vi.fn<(taskId: string) => Promise<MutationResponse | null>>();
const completeTask = vi.fn();
const uncompleteTask = vi.fn();
const cancelTask = vi.fn();
const reopenTask = vi.fn();
const createTask = vi.fn();
const moveTask = vi.fn();
const addRelation = vi.fn();
const removeRelation = vi.fn();
const getTask = vi.fn();
const listTasks = vi.fn();
const reloadRelations = vi.fn();
const reloadComments = vi.fn();
const reloadActivity = vi.fn();
const createComment = vi.fn();
const patchComment = vi.fn();
const deleteComment = vi.fn();
const rescheduleReminder = vi.fn();
const dismissReminder = vi.fn();
const listTaskReminders = vi.fn();
let commentsEnabled: boolean;
let comments: CommentDto[];
let sectionsEnabled: boolean;
let mutationAttempt: number;
let operations: Record<string, MutationOperation>;

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({
    deleteTask: (...args: [string]) => deleteTask(...args),
    completeTask: (...args: unknown[]) => completeTask(...args),
    uncompleteTask: (...args: unknown[]) => uncompleteTask(...args),
    cancelTask: (...args: unknown[]) => cancelTask(...args),
    reopenTask: (...args: unknown[]) => reopenTask(...args),
    createTask: (...args: unknown[]) => createTask(...args),
    moveTask: (...args: unknown[]) => moveTask(...args),
    addRelation: (...args: unknown[]) => addRelation(...args),
    removeRelation: (...args: unknown[]) => removeRelation(...args),
  }),
}));

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    settings: {
      task_defaults: { confirm_before_delete: true },
      features: { focus_mode_enabled: false },
      workflow: {
        comments_enabled: commentsEnabled,
        sections_enabled: sectionsEnabled,
        duration_enabled: true,
        deadlines_enabled: true,
      },
    },
    catalog: {
      projects: [],
      sections: [{ id: "section", project_id: "project", name: "Joinery" }],
      tags: [],
      templates: [],
      saved_filters: [],
      revision: 1,
    },
    getMutationScope: () => "same-workspace",
    mutationOperations: operations,
    showToast: vi.fn(),
    forgetMutation: vi.fn(),
    refreshTaskViews: vi.fn().mockResolvedValue(undefined),
    submitMutation: async (mutate: (op: string, epoch: string) => Promise<MutationResponse>) => {
      const operationId = ++mutationAttempt === 1 ? "op-test" : "op-retry";
      try {
        return { status: "confirmed", operationId, receipt: await mutate(operationId, "epoch-1") };
      } catch (error) {
        if (error instanceof NetworkError) return { status: "outcome-unknown", operationId };
        return { status: "rejected", operationId, error };
      }
    },
    undo: vi.fn(),
    canUndo: false,
    undoStack: [],
    revision: 1,
    runMutation: async (mutate: (operationId: string) => Promise<MutationResponse>) => {
      try {
        return await mutate("op-test");
      } catch {
        return null;
      }
    },
  }),
}));

let mockBlocks: Array<{ from_task_id: string; to_task_id: string; kind: string }> = [];
let mockBlockedBy: Array<{ from_task_id: string; to_task_id: string; kind: string }> = [];

vi.mock("../hooks/useTaskDetail", () => ({
  useComments: () => ({
    comments,
    loading: "ready",
    reload: (...args: unknown[]) => reloadComments(...args),
  }),
  useRelations: () => ({
    blocks: mockBlocks,
    blockedBy: mockBlockedBy,
    loading: "ready",
    reload: (...args: unknown[]) => reloadRelations(...args),
  }),
  useTaskActivity: () => ({
    activity: [],
    loading: "ready",
    reload: (...args: unknown[]) => reloadActivity(...args),
  }),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getTask: (...args: unknown[]) => getTask(...args),
    patchTask: (...args: [string, unknown, string, string]) => patchTask(...args),
    listTasks: (...args: unknown[]) => listTasks(...args),
    createComment: (...args: unknown[]) => createComment(...args),
    patchComment: (...args: unknown[]) => patchComment(...args),
    deleteComment: (...args: unknown[]) => deleteComment(...args),
    listTaskReminders: (...args: unknown[]) => listTaskReminders(...args),
    rescheduleReminder: (...args: unknown[]) => rescheduleReminder(...args),
    dismissReminder: (...args: unknown[]) => dismissReminder(...args),
    previewTaskRecurrence: vi
      .fn()
      .mockResolvedValue({ base_revision: 1, as_of_date: "2026-07-23", occurrences: [] }),
    generateOperationId: () => "op-retry",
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
      resync: { tasks: false, catalog: false, settings: false },
      snapshot: { resource_type: "task", task: makeTask({ revision: 2 }) },
    },
  };
}

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(<FormDraftProvider>{ui}</FormDraftProvider>);
  });
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find(
    (entry) => entry.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

function writeConflict() {
  return new ApiError("The task changed", {
    status: 409,
    code: "conflict",
    retryable: false,
    requestId: "test",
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
  mockBlocks = [];
  mockBlockedBy = [];
  commentsEnabled = true;
  comments = [];
  sectionsEnabled = true;
  mutationAttempt = 0;
  operations = {};
  patchTask.mockReset().mockResolvedValue(mutationOk());
  deleteTask.mockReset().mockResolvedValue(mutationOk());
  completeTask.mockReset();
  uncompleteTask.mockReset();
  cancelTask.mockReset();
  reopenTask.mockReset();
  createTask.mockReset().mockResolvedValue(mutationOk());
  moveTask.mockReset().mockResolvedValue(mutationOk());
  addRelation.mockReset().mockResolvedValue(mutationOk());
  removeRelation.mockReset().mockResolvedValue(mutationOk());
  reloadRelations.mockReset();
  reloadComments.mockReset();
  reloadActivity.mockReset();
  createComment.mockReset().mockResolvedValue(mutationOk());
  patchComment.mockReset().mockResolvedValue(mutationOk());
  deleteComment.mockReset().mockResolvedValue(mutationOk());
  getTask.mockReset().mockImplementation(async (id: string) => {
    if (id === "22222222-2222-4222-8222-222222222222") {
      return makeTask({ id, title: "Parent task" });
    }
    if (id === "33333333-3333-4333-8333-333333333333") {
      return makeTask({ id, title: "Blocking task" });
    }
    throw new Error("none");
  });
  listTasks.mockReset().mockResolvedValue({
    tasks: [],
    revision: 1,
    as_of_date: "2026-07-23",
    next_cursor: null,
  });
  listTaskReminders.mockReset().mockResolvedValue({ reminders: [] });
  rescheduleReminder.mockReset().mockResolvedValue(mutationOk());
  dismissReminder.mockReset().mockResolvedValue(mutationOk());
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
    const draft = { ...draftFromTask(task), description: "new body", due_date: "" };
    expect(buildTaskPatch(task, draft)).toEqual({
      description: "new body",
      due_date: null,
    });
  });

  it("uses the local deadline input and preserves the unchanged instant and its precision", () => {
    const previousZone = testEnvironment.TZ;
    testEnvironment.TZ = "America/New_York";
    try {
      const task = makeTask({ deadline: "2026-07-23T14:23:12.345Z" });
      const draft = draftFromTask(task);
      expect(localDateTimeInputFromInstant(draft.deadline)).toBe("2026-07-23T10:23");
      expect(buildTaskPatch(task, { ...draft, title: "Changed title" })).toEqual({
        title: "Changed title",
      });
      expect(buildTaskPatch(task, { ...draft, deadline: "2026-07-23T15:00:00.000Z" })).toEqual({
        deadline: "2026-07-23T15:00:00.000Z",
      });
    } finally {
      if (previousZone === undefined) delete testEnvironment.TZ;
      else testEnvironment.TZ = previousZone;
    }
  });

  it("returns null when nothing changed", () => {
    const task = makeTask();
    expect(buildTaskPatch(task, draftFromTask(task))).toBeNull();
  });
});

it("copies a desktop task link that the hash router can follow without credentials", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  // jsdom has a dialog element but no modal methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const previous = location.href;
  try {
    history.replaceState(null, "", "/?private=1#/inbox");
    const task = makeTask();
    render(
      <TaskContextMenu
        target={{ task, opener: container, x: 0, y: 0 }}
        onClose={() => {}}
        onEdit={() => {}}
        onProject={() => {}}
      />,
    );
    await act(async () => button("Copy link").click());
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/#/tasks/${task.id}`);
    const openTask = vi.fn();
    const link = writeText.mock.calls[0][0];
    render(
      <TaskDetailPanel
        task={makeTask({ id: "other", description: `[Original task](${link})` })}
        onClose={() => {}}
        onOpenFullPage={openTask}
      />,
    );
    await act(() => vi.dynamicImportSettled());
    const anchor = container.querySelector<HTMLAnchorElement>("a")!;
    expect(anchor.textContent).toBe("Original task");
    act(() => anchor.click());
    expect(openTask).toHaveBeenCalledWith(task.id);
    history.replaceState(null, "", writeText.mock.calls[0][0]);
    expect(appPathname()).toBe(`/tasks/${task.id}`);
  } finally {
    render(<></>);
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    history.replaceState(null, "", previous);
    vi.unstubAllGlobals();
  }
});

describe("TaskDetailPanel", () => {
  it("keeps comment and subtask drafts when following a task link", async () => {
    const target = "22222222-2222-4222-8222-222222222222";
    const task = makeTask({ description: `[Read the plan](${location.origin}/#/tasks/${target})` });
    const openTask = vi.fn();
    render(<TaskDetailPanel task={task} onClose={() => {}} onOpenFullPage={openTask} />);
    await act(() => vi.dynamicImportSettled());
    const link = container.querySelector<HTMLAnchorElement>("a")!;
    for (const field of [
      container.querySelector<HTMLInputElement>('input[placeholder="Add a comment…"]')!,
      container.querySelector<HTMLInputElement>("#new-subtask-title")!,
    ]) {
      act(() => setInputValue(field, "Check the measurements"));
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        link.dispatchEvent(click);
      });
      expect(click.defaultPrevented).toBe(true);
      expect(openTask).not.toHaveBeenCalled();
      expect(field.value).toBe("Check the measurements");
      act(() => setInputValue(field, ""));
    }
    act(() => link.click());
    expect(openTask).toHaveBeenCalledExactlyOnceWith(target);
  });

  it.each(["editor", "title"])(
    "handles a remotely deleted comment with focus on the %s",
    (focus) => {
      const task = makeTask();
      comments = [
        {
          id: "comment",
          task_id: task.id,
          content: "Cut list",
          created_at: task.created_at,
          updated_at: task.updated_at,
        },
      ];
      const open = () => render(<TaskDetailPanel task={task} onClose={() => {}} />);
      open();
      act(() => button("Edit").click());
      const editor = container.querySelector("textarea")!;
      const title = container.querySelector<HTMLInputElement>('[aria-label="Task title"]')!;
      act(() => {
        editor.focus();
        setInputValue(editor, "My unsent edits");
        if (focus === "title") title.focus();
      });
      expect(document.activeElement).toBe(focus === "title" ? title : editor);

      comments = [];
      open();
      expect(container.textContent).toContain("My unsent edits");
      expect(document.activeElement).toBe(focus === "title" ? title : button("Comments"));
    },
  );

  it("lets the user recover or discard comment drafts hidden by another client", () => {
    const task = makeTask();
    comments = [
      {
        id: "comment",
        task_id: task.id,
        content: "Old cut list",
        created_at: task.created_at,
        updated_at: task.updated_at,
      },
    ];
    const next = vi.fn();
    const open = () => render(<TaskDetailPanel task={task} onClose={() => {}} onNext={next} />);
    open();
    act(() => button("Edit").click());
    act(() => setInputValue(container.querySelector("textarea")!, "Revised cut list"));
    act(() =>
      setInputValue(
        container.querySelector('input[placeholder="Add a comment…"]')!,
        "Keep the measurements",
      ),
    );
    commentsEnabled = false;
    open();
    expect(container.textContent).toContain("Keep the measurements");
    expect(container.textContent).toContain("Revised cut list");
    comments = [];
    commentsEnabled = true;
    open();
    expect(
      container.querySelector<HTMLInputElement>('input[placeholder="Add a comment…"]')?.value,
    ).toBe("Keep the measurements");
    expect(container.textContent).toContain("Revised cut list");
    act(() => button("Discard comment draft").click());
    commentsEnabled = false;
    open();
    act(() => button("Discard comment draft").click());
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Next task"]')!.click());
    expect(next).toHaveBeenCalledOnce();
  });

  it("hides the section selector and breadcrumb without clearing the stored section", () => {
    const task = makeTask({ project_id: "project", section_id: "section" });
    const open = () => render(<TaskDetailPanel task={task} onClose={() => {}} />);
    sectionsEnabled = false;
    open();
    expect(container.querySelector("#task-section")).toBeNull();
    expect(container.textContent).not.toContain("Joinery");
    sectionsEnabled = true;
    open();
    expect(container.querySelector<HTMLSelectElement>("#task-section")?.value).toBe("section");
    expect(patchTask).not.toHaveBeenCalled();
  });
  it("keeps an unsaved title after visiting many other tasks and reverting their edits", () => {
    const open = (id: string) =>
      render(<TaskDetailPanel key={id} page task={makeTask({ id })} onClose={() => {}} />);
    const title = () => container.querySelector<HTMLInputElement>('[aria-label="Task title"]')!;
    open("first");
    act(() => setInputValue(title(), "Keep this title"));
    for (let n = 0; n < 36; n++) {
      open(`other-${n}`);
      act(() => setInputValue(title(), "Temporary title"));
      act(() => setInputValue(title(), "Sample task"));
    }
    open("first");
    expect(title().value).toBe("Keep this title");
    expect(patchTask).not.toHaveBeenCalled();
  });
  it("keeps an uncertain edit when checking the list, then offers a fresh save if retry expires", async () => {
    const task = makeTask();
    const panel = () => createElement(Host, { task });
    operations = { "op-test": { status: "outcome-unknown", canRetry: true } };
    patchTask.mockRejectedValueOnce(new NetworkError("Lost reply"));
    render(panel());
    const title = () =>
      container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
    act(() => setInputValue(title(), "Keep this change"));
    await act(async () => button("Save changes").click());
    await act(async () => button("Check the list").click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    render(createElement("div"));
    render(panel());
    expect(title().value).toBe("Keep this change");
    expect(button("Retry same change").disabled).toBe(false);
    operations = {};
    render(panel());
    expect(container.textContent).toContain("Check your list before saving again");
    expect(title().value).toBe("Keep this change");
    await act(async () => button("Save changes").click());
    expect(patchTask.mock.calls.map((call) => call[2])).toEqual(["op-test", "op-retry"]);
  });

  it("opens the same task as a full page without losing its unsaved description", async () => {
    const task = makeTask();
    function View() {
      const [page, setPage] = useState(false);
      return createElement(TaskDetailPanel, {
        key: page ? "page" : "dialog",
        task,
        page,
        onClose: () => {},
        onOpenFullPage: () => setPage(true),
      });
    }
    render(createElement(View));
    act(() => container.querySelector<HTMLElement>('[aria-label="Description"]')!.click());
    act(() => setInputValue(container.querySelector("textarea")!, "Order the paper before Friday"));
    act(() => container.querySelector<HTMLButtonElement>('[title="Open as full page"]')!.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    act(() => container.querySelector<HTMLElement>('[aria-label="Description"]')!.click());
    expect(container.querySelector("textarea")!.value).toBe("Order the paper before Friday");
    expect(patchTask).not.toHaveBeenCalled();
  });

  it("keeps unsaved draft and comment text when an unrelated committed snapshot arrives", async () => {
    const initial = makeTask({ title: "Sample task", revision: 1 });
    function DetailHost() {
      const [task, setTask] = useState(initial);
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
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
          },
          "push",
        ),
        createElement(TaskDetailPanel, { task, onClose: () => {} }),
      );
    }

    render(createElement(DetailHost));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    const comment = container.querySelector(
      'input[placeholder="Add a comment…"]',
    ) as HTMLInputElement;

    await act(async () => {
      setInputValue(title, "Local unsaved title");
      setInputValue(comment, "Draft comment text");
    });

    await act(async () => {
      (container.querySelector("#push-remote") as HTMLButtonElement).click();
    });

    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("Local unsaved title");
    expect(
      (container.querySelector('input[placeholder="Add a comment…"]') as HTMLInputElement).value,
    ).toBe("Draft comment text");
    expect(container.textContent).toContain("This task changed elsewhere");
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it("blocks a same-field remote conflict until the user chooses the latest value", async () => {
    const initial = makeTask({ title: "Original", revision: 1 });
    function DetailHost() {
      const [task, setTask] = useState(initial);
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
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
          },
          "push",
        ),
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

    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("My local edit");
    const save = button("Save changes");
    expect(save.disabled).toBe(true);
    await act(async () => save.click());
    expect(patchTask).not.toHaveBeenCalled();
    const reload = button("Use latest values");

    await act(async () => {
      reload.click();
    });

    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("Server wins");
    expect(container.textContent).not.toContain("This task changed elsewhere");
  });

  it("keeps the remote title after reverting a conflict and saving another field", async () => {
    const initial = makeTask({ title: "Original" });
    const remote = { ...initial, title: "Server wins", revision: 2 };
    render(createElement(Host, { task: initial }));
    const title = container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
    await act(async () => {
      setInputValue(title, "My local edit");
      container.querySelector<HTMLButtonElement>('button[aria-label="Priority P1"]')!.click();
    });
    render(createElement(Host, { task: remote }));
    expect(button("Save changes").disabled).toBe(true);

    await act(async () => setInputValue(title, initial.title));
    expect(title.value).toBe(remote.title);
    expect(button("Save changes").disabled).toBe(false);
    patchTask.mockRejectedValueOnce(writeConflict());
    getTask.mockResolvedValue({ ...remote, description: "Another edit", revision: 3 });
    await act(async () => button("Save changes").click());
    expect(patchTask.mock.calls).toEqual([
      [initial.id, { priority: 1, expected_revision: 2 }, "op-test", "epoch-1"],
      [initial.id, { priority: 1, expected_revision: 3 }, "op-retry", "epoch-1"],
    ]);
  });

  it("does not clear a concurrently edited due time without resolving the date conflict", async () => {
    const initial = makeTask({ due_time: { time: "08:00:00", time_zone: "UTC" } });
    const remote = {
      ...initial,
      due_time: { time: "11:30:00", time_zone: "UTC" },
      revision: 2,
    };
    render(createElement(Host, { task: initial }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Clear due date"]')!.click(),
    );
    patchTask.mockRejectedValueOnce(writeConflict());
    getTask.mockResolvedValue(remote);
    await act(async () => button("Save changes").click());
    expect(button("Save changes").disabled).toBe(true);
    expect(patchTask).toHaveBeenCalledTimes(1);

    await act(async () => button("Use latest values").click());
    expect(container.querySelector<HTMLInputElement>("#task-due-date")!.value).toBe(
      initial.due_date,
    );
    expect(container.textContent).not.toContain("This task changed elsewhere");
  });

  it("detects a remote deadline edit within the same displayed minute", async () => {
    const initial = makeTask({ deadline: "2026-07-23T14:23:12.345Z" });
    render(createElement(Host, { task: initial }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Clear deadline"]')!.click(),
    );
    render(
      createElement(Host, {
        task: { ...initial, deadline: "2026-07-23T14:23:53.678Z", revision: 2 },
      }),
    );
    expect(button("Save changes").disabled).toBe(true);
    expect(container.textContent).toContain("Review your edits to deadline");
    expect(patchTask).not.toHaveBeenCalled();
  });

  it("saves all draft field changes in one PATCH when Save is pressed", async () => {
    render(createElement(Host, { task: makeTask({ due_date: "2026-07-23", priority: null }) }));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    const due = container.querySelector("#task-due-date") as HTMLInputElement;
    const priorityP1 = container.querySelector(
      'button[aria-label="Priority P1"]',
    ) as HTMLButtonElement;
    const save = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Save changes",
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(title, "Renamed task");
      setInputValue(due, "2026-08-01");
      priorityP1.click();
    });

    expect(patchTask).not.toHaveBeenCalled();

    await act(async () => {
      save.click();
    });

    expect(patchTask).toHaveBeenCalledTimes(1);
    expect(patchTask).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      {
        title: "Renamed task",
        due_date: "2026-08-01",
        priority: 1,
        expected_revision: 1,
      },
      "op-test",
      "epoch-1",
    );
  });

  it("clears a timed due date and its dependent time in the sparse patch", async () => {
    render(
      createElement(Host, {
        task: makeTask({
          due_date: "2026-07-23",
          due_time: { time: "10:00:00", time_zone: "UTC" },
        }),
      }),
    );

    const clear = container.querySelector(
      'button[aria-label="Clear due date"]',
    ) as HTMLButtonElement;
    const save = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Save changes",
    ) as HTMLButtonElement;

    await act(async () => {
      clear.click();
    });
    expect((container.querySelector("#task-due-date") as HTMLInputElement).value).toBe("");
    expect(patchTask).not.toHaveBeenCalled();

    await act(async () => {
      save.click();
    });

    expect(patchTask).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      {
        due_date: null,
        due_time: null,
        expected_revision: 1,
      },
      "op-test",
      "epoch-1",
    );
  });

  it("pulled after a write conflict, preserves an unrelated priority and retries the title alone", async () => {
    const task = makeTask({ priority: 4 });
    patchTask.mockRejectedValueOnce(writeConflict());
    getTask.mockResolvedValue({ ...task, revision: 2, priority: 1 });
    render(createElement(Host, { task }));
    await act(async () =>
      setInputValue(container.querySelector('input[aria-label="Task title"]')!, "Local title"),
    );
    await act(async () => button("Save changes").click());
    expect(patchTask.mock.calls).toEqual([
      [task.id, { title: "Local title", expected_revision: 1 }, "op-test", "epoch-1"],
      [task.id, { title: "Local title", expected_revision: 2 }, "op-retry", "epoch-1"],
    ]);
  });

  it("does not retry or overwrite an unseen remote edit to the same field", async () => {
    const task = makeTask();
    patchTask.mockRejectedValueOnce(writeConflict());
    getTask.mockResolvedValue({ ...task, revision: 2, title: "Remote title" });
    render(createElement(Host, { task }));
    await act(async () =>
      setInputValue(container.querySelector('input[aria-label="Task title"]')!, "Local title"),
    );
    await act(async () => button("Save changes").click());
    expect(patchTask).toHaveBeenCalledTimes(1);
    expect(button("Save changes").disabled).toBe(true);
    expect(button("Use latest values")).toBeTruthy();
  });

  it("snoozes an overdue reminder one hour from now, not from yesterday", async () => {
    const due = new Date(Date.now() - 86_400_000).toISOString();
    const task = makeTask({ remind_at: due });
    getTask.mockResolvedValue(task);
    render(createElement(Host, { task }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit reminder"]')!.click(),
    );
    const start = Date.now();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Snooze reminder"] > button')!
        .click(),
    );
    const snoozed = Date.parse(rescheduleReminder.mock.calls[0]?.[1]?.remind_at);
    expect(snoozed).toBeGreaterThanOrEqual(start + 3_600_000);
    expect(snoozed).toBeLessThanOrEqual(Date.now() + 3_600_000);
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

  it("exposes recurrence controls with canonical labels", async () => {
    render(createElement(Host, { task: makeTask({ recurrence_rule: "weekly" }) }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toMatch(/Recurrence/i);
    expect(container.textContent).toMatch(/Weekly/);
    expect(container.textContent).toMatch(/Reminder/i);
  });

  it("displays and round-trips a UTC reminder in browser-local time", async () => {
    const originalTimeZone = testEnvironment.TZ;
    try {
      testEnvironment.TZ = "America/Los_Angeles";
      const task = makeTask({ remind_at: "2026-07-15T18:45:00.000Z" });
      getTask.mockResolvedValue(task);
      render(createElement(Host, { task }));

      await act(async () => {
        (
          container.querySelector('button[aria-label="Edit reminder"]') as HTMLButtonElement
        ).click();
      });
      const input = container.querySelector(
        'input[aria-label="Edit reminder time"]',
      ) as HTMLInputElement;
      expect(input.value).toBe("2026-07-15T11:45");

      await act(async () => {
        const schedule = Array.from(container.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === "Schedule",
        ) as HTMLButtonElement;
        schedule.click();
        await Promise.resolve();
      });

      expect(rescheduleReminder).toHaveBeenCalledWith(
        "11111111-1111-4111-8111-111111111111",
        { remind_at: "2026-07-15T18:45:00.000Z" },
        "op-test",
        "epoch-1",
      );
    } finally {
      if (originalTimeZone === undefined) delete testEnvironment.TZ;
      else testEnvironment.TZ = originalTimeZone;
    }
  });

  it("round-trips an offset reminder during the repeated DST hour", async () => {
    const originalTimeZone = testEnvironment.TZ;
    try {
      testEnvironment.TZ = "America/Los_Angeles";
      const task = makeTask({ remind_at: "2026-11-01T01:30:00-08:00" });
      getTask.mockResolvedValue(task);
      render(createElement(Host, { task }));

      await act(async () => {
        (
          container.querySelector('button[aria-label="Edit reminder"]') as HTMLButtonElement
        ).click();
      });
      const input = container.querySelector(
        'input[aria-label="Edit reminder time"]',
      ) as HTMLInputElement;
      expect(input.value).toBe("2026-11-01T01:30");

      await act(async () => {
        const schedule = Array.from(container.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === "Schedule",
        ) as HTMLButtonElement;
        schedule.click();
        await Promise.resolve();
      });

      expect(rescheduleReminder).toHaveBeenCalledWith(
        "11111111-1111-4111-8111-111111111111",
        { remind_at: "2026-11-01T09:30:00.000Z" },
        "op-test",
        "epoch-1",
      );
    } finally {
      if (originalTimeZone === undefined) delete testEnvironment.TZ;
      else testEnvironment.TZ = originalTimeZone;
    }
  });

  it("uses the wide two-column desktop detail structure with accessible naming", async () => {
    render(
      createElement(Host, {
        task: makeTask({
          title: "Ship docs",
          recurrence_rule: "weekly",
          remind_at: "2026-12-15T15:00:00.000Z",
          estimated_minutes: 120,
        }),
      }),
    );

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.getAttribute("aria-label")).toBe("Task: Ship docs");
    expect(container.querySelector('[data-testid="task-detail-surface"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="task-detail-scroll-region"]')).toBeTruthy();
    expect(container.querySelector("aside.scrollbar-panel")).toBeTruthy();

    // Right-rail cards present
    expect(container.textContent).toMatch(/Deadline/i);
    expect(container.textContent).toMatch(/Priority/i);
    expect(container.textContent).toMatch(/Labels/i);
    expect(container.textContent).toMatch(/Estimated time/i);
    expect(container.textContent).toMatch(/Delete task/);
    expect(container.textContent).toMatch(/Sub-tasks/i);
    expect(container.textContent).toMatch(/Relations/i);
    expect(container.textContent).toMatch(/Comments/);

    // Reminder display value (legacy card presentation)
    expect(container.querySelector('button[aria-label="Edit reminder"]')).toBeTruthy();
    expect(container.textContent).toMatch(/Weekly/);
    expect(container.textContent).toMatch(/2h/);

    // A task opened without a list has no adjacent rows.
    expect(
      (container.querySelector('button[aria-label="Previous task"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (container.querySelector('button[aria-label="Next task"]') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Close control retained
    expect(container.querySelector('button[aria-label="Close task details"]')).toBeTruthy();
  });

  it("offers Ask AI only when the caller can open chat for this task", async () => {
    const onAskAi = vi.fn();
    const task = makeTask({ id: "01234567-0123-4123-8123-0123456789ab" });
    render(
      createElement(TaskDetailPanel, {
        task,
        onClose: () => {},
        onAskAi,
      }),
    );

    const ask = container.querySelector('button[aria-label="Ask AI"]') as HTMLButtonElement;
    expect(ask).toBeTruthy();
    await act(async () => {
      ask.click();
    });
    expect(onAskAi).toHaveBeenCalledWith(task.id);

    render(createElement(TaskDetailPanel, { task, onClose: () => {} }));
    expect(container.querySelector('button[aria-label="Ask AI"]')).toBeNull();
  });

  it("names the cancel action for what it does and shows a to-do status in plain words", async () => {
    render(createElement(Host, { task: makeTask() }));

    // A bare "Cancel" reads as "discard my edits" beside Save changes.
    expect(
      Array.from(container.querySelectorAll("button"), (entry) => entry.textContent),
    ).not.toContain("Cancel");
    const cancel = button("Mark as cancelled");
    expect(cancel.parentElement!.lastElementChild!.textContent).toBe("To do");
    await act(async () => cancel.click());
    expect(cancelTask).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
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

  it("sets parent via search without discarding unsaved edits", async () => {
    const parentId = "22222222-2222-4222-8222-222222222222";
    listTasks.mockImplementation(async (params?: { search?: string; parent_id?: string }) => {
      if (params?.search) {
        return {
          tasks: [makeTask({ id: parentId, title: "Chosen parent" })],
          revision: 1,
          as_of_date: "2026-07-23",
          next_cursor: null,
        };
      }
      return { tasks: [], revision: 1, as_of_date: "2026-07-23", next_cursor: null };
    });

    render(createElement(Host, { task: makeTask() }));

    const title = container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(title, "Local draft title");
    });

    const setParentBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Set parent"),
    ) as HTMLButtonElement;
    await act(async () => {
      setParentBtn.click();
    });

    const search = container.querySelector("#parent-search") as HTMLInputElement;
    await typeSearch(search, "Chosen");

    const option = Array.from(container.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("Chosen parent"),
    ) as HTMLButtonElement;
    expect(option).toBeTruthy();

    await act(async () => {
      option.click();
    });

    expect(moveTask).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", {
      parent_id: parentId,
      order: "last",
    });
    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("Local draft title");
    expect(patchTask).not.toHaveBeenCalled();
  });

  it.each([
    ["Set parent", "#parent-search"],
    ["Add relation", "#relation-search"],
  ])("ignores a superseded response in %s", async (picker, selector) => {
    const page = (id: string, title: string) => ({
      tasks: [makeTask({ id, title })],
      revision: 1,
      as_of_date: "2026-07-23",
      next_cursor: null,
    });
    let resolveOldPage!: (value: TaskListResponse) => void;
    const oldPage = new Promise<TaskListResponse>((resolve) => {
      resolveOldPage = resolve;
    });
    listTasks.mockImplementation(async (params?: { search?: string }) => {
      if (params?.search === "Old") return oldPage;
      if (params?.search === "New") return page("new-candidate", "New candidate");
      return { tasks: [], revision: 1, as_of_date: "2026-07-23", next_cursor: null };
    });

    render(createElement(Host, { task: makeTask() }));
    await act(async () => button(picker).click());
    const search = container.querySelector<HTMLInputElement>(selector)!;
    await typeSearch(search, "Old");
    expect(container.textContent).toContain("Searching…");
    await typeSearch(search, " New ");
    const candidates = container.querySelector('[role="listbox"]');
    expect(candidates?.textContent).toContain("New candidate");

    await act(async () => resolveOldPage(page("old-candidate", "Old candidate")));
    expect(container.querySelector('[role="listbox"]')?.textContent).toContain("New candidate");
    expect(container.textContent).not.toContain("Old candidate");
  });

  it("creates a subtask with the open task as parent", async () => {
    render(createElement(Host, { task: makeTask() }));

    const input = container.querySelector("#new-subtask-title") as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "Child work");
    });

    const addBtn = container.querySelector('button[aria-label="Add subtask"]') as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });

    expect(createTask).toHaveBeenCalledWith({
      title: "Child work",
      parent_id: "11111111-1111-4111-8111-111111111111",
      project_id: null,
      section_id: null,
    });
  });

  it("resolves relation titles and lets the user add or remove a relation", async () => {
    const otherId = "33333333-3333-4333-8333-333333333333";
    mockBlocks = [
      {
        from_task_id: "11111111-1111-4111-8111-111111111111",
        to_task_id: otherId,
        kind: "blocks",
      },
    ];

    listTasks.mockImplementation(async (params?: { search?: string }) => {
      if (params?.search) {
        return {
          tasks: [makeTask({ id: "44444444-4444-4444-8444-444444444444", title: "New blocker" })],
          revision: 1,
          as_of_date: "2026-07-23",
          next_cursor: null,
        };
      }
      return { tasks: [], revision: 1, as_of_date: "2026-07-23", next_cursor: null };
    });

    render(createElement(Host, { task: makeTask() }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(container.textContent).toContain("Blocking task");
    expect(container.textContent).not.toContain(otherId);

    const removeBtn = container.querySelector(
      `button[aria-label="Remove blocks relation to Blocking task"]`,
    ) as HTMLButtonElement;
    await act(async () => {
      removeBtn.click();
    });
    expect(removeRelation).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", otherId);

    const addBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Add relation"),
    ) as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });

    const search = container.querySelector("#relation-search") as HTMLInputElement;
    await typeSearch(search, "New");

    const option = Array.from(container.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("New blocker"),
    ) as HTMLButtonElement;
    await act(async () => {
      option.click();
    });

    expect(addRelation).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", {
      kind: "blocks",
      to_task_id: "44444444-4444-4444-8444-444444444444",
    });
    expect(reloadActivity).toHaveBeenCalled();
  });

  it("refreshes activity after adding a comment and when selecting the Activity tab", async () => {
    render(createElement(Host, { task: makeTask() }));

    const comment = container.querySelector(
      'input[placeholder="Add a comment…"]',
    ) as HTMLInputElement;
    const draftTitle = container.querySelector(
      'input[aria-label="Task title"]',
    ) as HTMLInputElement;

    await act(async () => {
      setInputValue(draftTitle, "Unsaved draft title");
      setInputValue(comment, "Fresh comment");
    });

    const addComment = container.querySelector(
      'button[aria-label="Add comment"]',
    ) as HTMLButtonElement;
    reloadActivity.mockClear();
    reloadComments.mockClear();

    await act(async () => {
      addComment.click();
      await Promise.resolve();
    });

    expect(createComment).toHaveBeenCalled();
    expect(reloadComments).toHaveBeenCalled();
    expect(reloadActivity).toHaveBeenCalled();
    // Dirty draft is preserved across the comment/activity refresh.
    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("Unsaved draft title");

    reloadActivity.mockClear();
    const activityTab = Array.from(
      container.querySelectorAll('[role="group"][aria-label="Comments and activity"] button'),
    ).find((el) => el.textContent?.trim() === "Activity") as HTMLButtonElement;
    expect(activityTab.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      activityTab.click();
    });
    expect(activityTab.getAttribute("aria-pressed")).toBe("true");
    expect(reloadActivity).toHaveBeenCalled();
    expect(
      (container.querySelector('input[aria-label="Task title"]') as HTMLInputElement).value,
    ).toBe("Unsaved draft title");
  });

  it("refreshes activity after removing a relation", async () => {
    const otherId = "33333333-3333-4333-8333-333333333333";
    mockBlocks = [
      {
        from_task_id: "11111111-1111-4111-8111-111111111111",
        to_task_id: otherId,
        kind: "blocks",
      },
    ];
    render(createElement(Host, { task: makeTask() }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    reloadActivity.mockClear();
    const removeBtn = container.querySelector(
      `button[aria-label="Remove blocks relation to Blocking task"]`,
    ) as HTMLButtonElement;
    await act(async () => {
      removeBtn.click();
    });
    expect(removeRelation).toHaveBeenCalled();
    expect(reloadActivity).toHaveBeenCalled();
  });
});
