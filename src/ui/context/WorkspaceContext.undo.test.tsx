/**
 * P2-FINAL-002 / P2-FINAL-003: toast-targeted undo and session redo.
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse, MutationResponse, TaskDto } from "../api/client";
import { ApiError, NetworkError } from "../api/client";
import { WorkspaceProvider, useWorkspace } from "./WorkspaceContext";
import type { WorkspaceContextValue } from "./WorkspaceContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getCatalog = vi.fn(async (): Promise<CatalogResponse> => ({
  projects: [],
  project_progress: [],
  sections: [],
  tags: [],
  templates: [],
  saved_filters: [],
  revision: 1,
}));
const getSettings = vi.fn(async () => ({
  appearance: {
    theme: "dark" as const,
    accent: "#3b82f6",
    density: "comfortable" as const,
    font_size: "medium" as const,
    font_family: "outfit" as const,
    reduced_motion: false,
  },
  date_time: {
    week_start: "sunday" as const,
    calendar_default: "week" as const,
    date_format: "iso" as const,
    time_format: "h24" as const,
  },
  task_defaults: {
    default_priority: null,
    default_view: "today" as const,
    default_estimated_minutes: null,
    confirm_before_delete: true,
  },
  notifications: {
    channels: ["in_app" as const],
    sound_enabled: true,
    volume_percent: 70,
    task_completed_sound: true,
    task_created_sound: true,
    task_deleted_sound: true,
    reminder_sound: true,
  },
  features: {
    nudges_enabled: true,
    eat_the_frog_enabled: false,
    task_jar_enabled: false,
    focus_mode_enabled: true,
    daily_planning_enabled: true,
    weekly_review_enabled: true,
  },
  planning: { capacity_minutes: 480, work_hours: null, nudge_rules: [] },
  keyboard_shortcuts: [],
}));
const hasStoredToken = vi.fn(() => true);
const undoOperationApi = vi.fn();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getCatalog: () => getCatalog(),
    getSettings: () => getSettings(),
    hasStoredToken: () => hasStoredToken(),
    subscribeToEvents: () => () => {},
    undoOperation: (sourceOperationId: string, operationId: string) =>
      undoOperationApi(sourceOperationId, operationId),
  };
});

function makeTask(id: string, title: string, revision: number): TaskDto {
  return {
    id,
    title,
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
  };
}

function mutationResponse(
  operationId: string,
  task: TaskDto,
  revision: number,
  eventType = "task.updated",
): MutationResponse {
  return {
    event: {
      revision,
      operation_id: operationId,
      event_type: eventType,
      occurred_at: "2026-07-23T10:00:00Z",
      affected: { task_ids: [task.id] },
      resync: { tasks: false, catalog: false, settings: false },
      snapshot: { resource_type: "task", task },
      primary: { resource_type: "task", id: task.id },
    },
  };
}

function undoResponse(
  sourceOperationId: string,
  compensatingOperationId: string,
  revision: number,
): MutationResponse {
  return {
    event: {
      revision,
      operation_id: compensatingOperationId,
      event_type: "operation.undone",
      occurred_at: "2026-07-23T10:01:00Z",
      affected: { task_ids: [] },
      resync: { tasks: true, catalog: false, settings: false },
      primary: { resource_type: "operation", id: sourceOperationId },
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  getCatalog.mockClear();
  getSettings.mockClear();
  hasStoredToken.mockReturnValue(true);
  undoOperationApi.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function mount(ui: ReactNode) {
  act(() => {
    root.render(createElement(WorkspaceProvider, null, ui));
  });
}

function captureWorkspace(): { current: WorkspaceContextValue | null } {
  const holder: { current: WorkspaceContextValue | null } = { current: null };
  function Probe() {
    holder.current = useWorkspace();
    return null;
  }
  mount(createElement(Probe));
  return holder;
}

describe("WorkspaceContext undo/redo (P2-FINAL-002, P2-FINAL-003)", () => {
  it("toast Undo for the older of two operations undoes that exact source, not the newest", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "Older", 2), 2),
        { undoLabel: "Edit older", successToast: "Older saved" },
      );
    });
    await act(async () => {
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("22222222-2222-4222-8222-222222222222", "Newer", 3), 3),
        { undoLabel: "Edit newer", successToast: "Newer saved" },
      );
    });

    const [newer, older] = ws.current!.undoStack.map((e) => e.operationId);
    expect(ws.current!.undoStack.map((entry) => entry.label)).toEqual(["Edit newer", "Edit older"]);
    expect(ws.current!.toasts.map((toast) => toast.undoOperationId)).toEqual([older, newer]);

    undoOperationApi.mockImplementationOnce(async (sourceId, id) => undoResponse(sourceId, id, 4));

    await act(async () => {
      // Mimic ToastContainer: pass the older toast's operation id.
      await ws.current!.undo(older);
    });

    expect(undoOperationApi).toHaveBeenCalledTimes(1);
    expect(undoOperationApi.mock.calls[0]?.[0]).toBe(older);
    // Newest remains undoable; older is removed exactly.
    expect(ws.current!.undoStack.map((e) => e.operationId)).toEqual([newer]);
    expect(ws.current!.redoStack.map((e) => e.operationId)).toEqual([
      undoOperationApi.mock.calls[0]?.[1],
    ]);
    expect(ws.current!.redoStack[0]?.label).toBe("Edit older");
  });

  it("keyboard undo then redo round-trips authority via compensating receipts", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "Task", 2), 2),
        { undoLabel: "Complete task", successToast: "Completed" },
      );
    });

    expect(ws.current!.canUndo).toBe(true);
    expect(ws.current!.canRedo).toBe(false);

    const sourceOp = ws.current!.undoStack[0]?.operationId;
    undoOperationApi.mockImplementationOnce(async (sourceId, id) => undoResponse(sourceId, id, 3));

    await act(async () => {
      // Keyboard / palette path: no operation id → latest.
      await ws.current!.undo();
    });

    expect(undoOperationApi).toHaveBeenCalledTimes(1);
    expect(undoOperationApi.mock.calls[0]?.[0]).toBe(sourceOp);
    expect(ws.current!.canUndo).toBe(false);
    expect(ws.current!.canRedo).toBe(true);
    expect(ws.current!.redoStack).toEqual([
      { operationId: undoOperationApi.mock.calls[0]?.[1], label: "Complete task", revision: 3 },
    ]);

    undoOperationApi.mockImplementationOnce(async (sourceId, id) => undoResponse(sourceId, id, 4));

    await act(async () => {
      await ws.current!.redo();
    });

    expect(undoOperationApi).toHaveBeenCalledTimes(2);
    expect(undoOperationApi.mock.calls[1]?.[0]).toBe(undoOperationApi.mock.calls[0]?.[1]);
    expect(ws.current!.canRedo).toBe(false);
    expect(ws.current!.canUndo).toBe(true);
    // Redo success returns the action to undo authority under the new receipt.
    expect(ws.current!.undoStack).toEqual([
      { operationId: undoOperationApi.mock.calls[1]?.[1], label: "Complete task", revision: 4 },
    ]);
  });

  it("a non-undo mutation leaves an earlier valid task undo available", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "Task", 2), 2),
        { undoLabel: "Complete task", successToast: "Completed" },
      );
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "Task", 3), 3),
        { successToast: "Delete time block" },
      );
    });

    expect(ws.current!.undoStack.map((entry) => entry.label)).toEqual(["Complete task"]);
    expect(ws.current!.canUndo).toBe(true);
  });

  it.each([true, false])(
    "new edit prevents Redo even with a delayed Undo (late: %s)",
    async (late) => {
      const ws = captureWorkspace();
      await act(async () => {
        await Promise.resolve();
      });

      await act(async () => {
        await ws.current!.runMutation(
          async (id) =>
            mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "A", 2), 2),
          { undoLabel: "Edit A" },
        );
      });

      let release!: () => void;
      undoOperationApi.mockImplementationOnce(
        (sourceId, id) =>
          new Promise((resolve) => {
            release = () => resolve(undoResponse(sourceId, id, 3));
          }),
      );
      let undo!: Promise<void>;
      await act(async () => {
        undo = ws.current!.undo();
      });
      if (!late)
        await act(async () => {
          release();
          await undo;
        });

      await act(async () => {
        await ws.current!.runMutation(
          async (id) =>
            mutationResponse(id, makeTask("22222222-2222-4222-8222-222222222222", "B", 4), 4),
          { undoLabel: "Edit B" },
        );
      });
      if (late)
        await act(async () => {
          release();
          await undo;
        });

      expect(ws.current!.canRedo).toBe(false);
      expect(ws.current!.redoStack).toEqual([]);
      expect(ws.current!.undoStack.map((entry) => entry.label)).toEqual(["Edit B"]);
    },
  );

  it("does not mutate undo/redo stacks on outcome-unknown undo", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await ws.current!.runMutation(
        async (id) =>
          mutationResponse(id, makeTask("11111111-1111-4111-8111-111111111111", "A", 2), 2),
        { undoLabel: "Edit A" },
      );
    });

    undoOperationApi.mockRejectedValueOnce(new NetworkError("dropped after send", true, false));

    await act(async () => {
      await ws.current!.undo();
    });

    expect(ws.current!.undoStack.map((entry) => entry.label)).toEqual(["Edit A"]);
    expect(ws.current!.redoStack).toEqual([]);
    expect(Object.values(ws.current!.mutationOperations)).toEqual([
      { status: "outcome-unknown", canRetry: false },
    ]);
    expect(ws.current!.toasts.at(-1)?.message).toContain("Couldn’t confirm the save");
    await act(async () => ws.current!.undo());
    expect(undoOperationApi).toHaveBeenCalledOnce();
  });

  it("keeps undo retryable and says nothing was saved when storage is busy", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });
    const id = "11111111-1111-4111-8111-111111111111";
    await act(async () => {
      await ws.current!.runMutation(async (op) => mutationResponse(op, makeTask(id, "A", 2), 2), {
        undoLabel: "Edit A",
      });
    });

    undoOperationApi.mockRejectedValueOnce(
      new ApiError("busy", {
        status: 503,
        code: "storage_busy",
        retryable: true,
        requestId: "req-1",
      }),
    );
    await act(async () => {
      await ws.current!.undo();
    });

    const message = ws.current!.toasts.at(-1)!.message;
    expect(message).toBe(
      "Undo Edit A: Junban is busy, so nothing was saved. Try again in a moment.",
    );
    expect(message).not.toContain("gone through");
    expect(ws.current!.undoStack.map((entry) => entry.label)).toEqual(["Edit A"]);
    expect(ws.current!.mutationOperations).toEqual({});

    // Unlike an unconfirmed undo, the same entry can be tried again and then succeeds.
    undoOperationApi.mockImplementationOnce(async (source: string, op: string) =>
      undoResponse(source, op, 3),
    );
    await act(async () => {
      await ws.current!.undo();
    });
    expect(undoOperationApi).toHaveBeenCalledTimes(2);
    expect(ws.current!.undoStack).toEqual([]);
    expect(ws.current!.redoStack.map((entry) => entry.label)).toEqual(["Edit A"]);
  });

  it("keeps an undo ambiguous when storage failed mid-command, unlike a busy refusal", async () => {
    const ws = captureWorkspace();
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await ws.current!.runMutation(
        async (op) =>
          mutationResponse(op, makeTask("11111111-1111-4111-8111-111111111111", "A", 2), 2),
        { undoLabel: "Edit A" },
      );
    });

    undoOperationApi.mockRejectedValueOnce(
      new ApiError("unavailable", {
        status: 503,
        code: "storage_unavailable",
        retryable: true,
        requestId: "req-1",
      }),
    );
    await act(async () => {
      await ws.current!.undo();
    });

    expect(ws.current!.toasts.at(-1)!.message).toContain("may have gone through");
    expect(ws.current!.toasts.at(-1)!.message).not.toContain("nothing was saved");
    await act(async () => ws.current!.undo());
    expect(undoOperationApi).toHaveBeenCalledOnce();
  });
});
