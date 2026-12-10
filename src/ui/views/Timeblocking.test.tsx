/**
 * Timeblocking view tests — fake DOM geometry/timers, no browser screenshots.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  type MutationResponse,
  type TemporalSettingsResponse,
  type TimeBlockDto,
  type TimeSlotDto,
} from "../api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listTimeBlocks = vi.fn();
const listTimeSlots = vi.fn();
const getTemporalSettings = vi.fn();
const createTimeBlock = vi.fn();
const patchTimeBlock = vi.fn();
const deleteTimeBlock = vi.fn();
const previewReplanTimeBlocks = vi.fn();
const moveTimeBlock = vi.fn();
const resizeTimeBlock = vi.fn();
const replanTimeBlocks = vi.fn();
const createTimeSlot = vi.fn();
const patchTimeSlot = vi.fn();
const deleteTimeSlot = vi.fn();
const replaceTimeSlotTasks = vi.fn();
const appendTimeSlotTask = vi.fn();
const removeTimeSlotTask = vi.fn();
const runMutation = vi.fn();
let configuredWorkHours: { start_minute: number; end_minute: number } | null = null;
let preferences = { columns: 1, grid_interval_minutes: 15, default_duration_minutes: 30 };
const saveSettings = vi.fn();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    listTimeBlocks: (...args: unknown[]) => listTimeBlocks(...args),
    listTimeSlots: (...args: unknown[]) => listTimeSlots(...args),
    getTemporalSettings: (...args: unknown[]) => getTemporalSettings(...args),
    createTimeBlock: (...args: unknown[]) => createTimeBlock(...args),
    patchTimeBlock: (...args: unknown[]) => patchTimeBlock(...args),
    deleteTimeBlock: (...args: unknown[]) => deleteTimeBlock(...args),
    previewReplanTimeBlocks: (...args: unknown[]) => previewReplanTimeBlocks(...args),
    moveTimeBlock: (...args: unknown[]) => moveTimeBlock(...args),
    resizeTimeBlock: (...args: unknown[]) => resizeTimeBlock(...args),
    replanTimeBlocks: (...args: unknown[]) => replanTimeBlocks(...args),
    createTimeSlot: (...args: unknown[]) => createTimeSlot(...args),
    patchTimeSlot: (...args: unknown[]) => patchTimeSlot(...args),
    deleteTimeSlot: (...args: unknown[]) => deleteTimeSlot(...args),
    replaceTimeSlotTasks: (...args: unknown[]) => replaceTimeSlotTasks(...args),
    appendTimeSlotTask: (...args: unknown[]) => appendTimeSlotTask(...args),
    removeTimeSlotTask: (...args: unknown[]) => removeTimeSlotTask(...args),
  };
});

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: {
      projects: [
        {
          id: "proj-1",
          name: "Website",
          color: "#6366f1",
          archived: false,
          favorite: false,
          sort_order: 0,
          created_at: "2026-07-23T00:00:00Z",
          updated_at: "2026-07-23T00:00:00Z",
          revision: 1,
        },
      ],
      sections: [],
      tags: [],
      saved_filters: [],
      templates: [],
      revision: 1,
    },
    catalogLoading: false,
    catalogError: null,
    refreshCatalog: vi.fn(),
    undoStack: [{ operationId: "earlier-task-op", label: "Complete task" }],
    redoStack: [],
    canUndo: true,
    canRedo: false,
    undo: vi.fn(),
    redo: vi.fn(),
    toasts: [],
    showToast: vi.fn(),
    dismissToast: vi.fn(),
    registerTaskEventHandler: () => () => {},
    registerTaskResyncHandler: () => () => {},
    runMutation,
    saveSettings,
    settings: { planning: { work_hours: configuredWorkHours }, timeblocking: preferences },
    revision: 1,
  }),
}));

vi.mock("../hooks/useViewTasks", () => ({
  useViewTasks: () => ({
    tasks: [
      {
        id: "task-1",
        title: "Deep work",
        description: "",
        someday: false,
        tag_ids: [],
        sort_order: 0,
        status: "pending",
        priority: 1,
        due_date: "2026-07-23",
        estimated_minutes: 90,
        project_id: "proj-1",
        created_at: "2026-07-23T00:00:00Z",
        updated_at: "2026-07-23T00:00:00Z",
        revision: 1,
      },
      {
        id: "task-2",
        title: "Review comments",
        description: "",
        someday: false,
        tag_ids: [],
        sort_order: 1,
        status: "pending",
        priority: 2,
        due_date: "2026-07-23",
        estimated_minutes: 30,
        project_id: "proj-1",
        created_at: "2026-07-23T00:00:00Z",
        updated_at: "2026-07-23T00:00:00Z",
        revision: 1,
      },
    ],
    loading: false,
    error: null,
    reload: vi.fn(),
    revision: 1,
    asOfDate: "2026-07-23",
    nextCursor: null,
    loadingMore: false,
    loadMore: vi.fn(),
  }),
}));

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({
    completeTask: vi.fn(),
    uncompleteTask: vi.fn(),
    patchTask: vi.fn(),
  }),
}));

import { Timeblocking } from "./Timeblocking";

function mutationResponse(): MutationResponse {
  return {
    event: {
      event_type: "time_block.updated",
      operation_id: "op-1",
      revision: 2,
      occurred_at: "2026-07-23T12:00:00Z",
      affected: {},
      resync: { catalog: false, tasks: false, settings: false },
    },
  };
}

function block(
  partial: Partial<TimeBlockDto> & Pick<TimeBlockDto, "id" | "date" | "title">,
): TimeBlockDto {
  const date = partial.date;
  return {
    occurrence_key: partial.occurrence_key ?? `${partial.id}:${date}`,
    start: "09:00:00",
    end: "10:00:00",
    time_zone: "UTC",
    locked: false,
    created_at: "2026-07-23T00:00:00Z",
    updated_at: "2026-07-23T00:00:00Z",
    revision: 1,
    ...partial,
  };
}

function slot(
  partial: Partial<TimeSlotDto> & Pick<TimeSlotDto, "id" | "date" | "title">,
): TimeSlotDto {
  const date = partial.date;
  return {
    occurrence_key: partial.occurrence_key ?? `${partial.id}:${date}`,
    start: "13:00:00",
    end: "14:00:00",
    time_zone: "UTC",
    task_ids: [],
    created_at: "2026-07-23T00:00:00Z",
    updated_at: "2026-07-23T00:00:00Z",
    revision: 1,
    ...partial,
  };
}

const settings: TemporalSettingsResponse = {
  time_zone: "America/Los_Angeles",
  capacity_minutes: 480,
  week_start: "sunday",
  nudges_enabled: true,
  eat_the_frog_enabled: false,
  task_jar_enabled: false,
};

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(ui);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 6, 23, 10, 30, 0));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  configuredWorkHours = null;
  preferences = { columns: 1, grid_interval_minutes: 15, default_duration_minutes: 30 };
  saveSettings.mockImplementation(async (patch) => {
    if (patch.fields)
      configuredWorkHours = {
        start_minute: patch.fields.work_start_minute ?? configuredWorkHours?.start_minute ?? 540,
        end_minute: patch.fields.work_end_minute ?? configuredWorkHours?.end_minute ?? 1020,
      };
    preferences = { ...preferences, ...patch.timeblocking };
    return mutationResponse();
  });

  listTimeBlocks.mockReset();
  listTimeSlots.mockReset();
  getTemporalSettings.mockReset();
  createTimeBlock.mockReset();
  patchTimeBlock.mockReset();
  deleteTimeBlock.mockReset();
  previewReplanTimeBlocks.mockReset();
  moveTimeBlock.mockReset();
  resizeTimeBlock.mockReset();
  replanTimeBlocks.mockReset();
  createTimeSlot.mockReset();
  patchTimeSlot.mockReset();
  deleteTimeSlot.mockReset();
  replaceTimeSlotTasks.mockReset();
  appendTimeSlotTask.mockReset();
  removeTimeSlotTask.mockReset();
  runMutation.mockReset();

  listTimeBlocks.mockImplementation(async (params?: { from?: string; to?: string }) => {
    if (params?.from === "2026-07-16" && params?.to === "2026-07-22") {
      return {
        revision: 1,
        time_blocks: [
          block({
            id: "stale-1",
            date: "2026-07-21",
            title: "Past unlocked",
            locked: false,
            start: "10:00:00",
            end: "11:00:00",
          }),
          block({
            id: "stale-locked",
            date: "2026-07-21",
            title: "Past locked",
            locked: true,
            start: "11:00:00",
            end: "12:00:00",
          }),
        ],
      };
    }
    return {
      revision: 1,
      time_blocks: [
        block({
          id: "block-1",
          date: "2026-07-23",
          title: "Deep work",
          start: "09:00:00",
          end: "10:30:00",
          task_id: "task-1",
          color: "#6366f1",
        }),
        block({
          id: "block-series",
          date: "2026-07-24",
          title: "Series instance",
          start: "11:00:00",
          end: "12:00:00",
          time_zone: "America/New_York",
          recurrence_rule: "daily",
          recurrence_parent_id: "block-series",
          occurrence_key: "block-series:2026-07-24",
        }),
      ],
    };
  });
  listTimeSlots.mockResolvedValue({
    revision: 1,
    time_slots: [
      slot({
        id: "slot-1",
        date: "2026-07-23",
        title: "Collaboration block",
        start: "13:00:00",
        end: "14:00:00",
        color: "#ec4899",
        task_ids: ["task-2", "task-1"],
      }),
    ],
  });
  getTemporalSettings.mockResolvedValue(settings);
  previewReplanTimeBlocks.mockResolvedValue({
    as_of_date: "2026-07-24",
    candidate_ids: ["stale-1"],
    time_blocks: [
      block({
        id: "stale-1",
        date: "2026-07-23",
        title: "Past unlocked",
        locked: false,
        start: "10:00:00",
        end: "11:00:00",
      }),
    ],
  });
  runMutation.mockImplementation(async (execute: (id: string) => Promise<MutationResponse>) => {
    return execute("op-test");
  });
  createTimeBlock.mockResolvedValue(mutationResponse());
  patchTimeBlock.mockResolvedValue(mutationResponse());
  deleteTimeBlock.mockResolvedValue(mutationResponse());
  moveTimeBlock.mockResolvedValue(mutationResponse());
  resizeTimeBlock.mockResolvedValue(mutationResponse());
  replanTimeBlocks.mockResolvedValue(mutationResponse());
  createTimeSlot.mockResolvedValue(mutationResponse());
  patchTimeSlot.mockResolvedValue(mutationResponse());
  deleteTimeSlot.mockResolvedValue(mutationResponse());
  replaceTimeSlotTasks.mockResolvedValue(mutationResponse());
  appendTimeSlotTask.mockResolvedValue(mutationResponse());
  removeTimeSlotTask.mockResolvedValue(mutationResponse());
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
});

function button(name: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
  );
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

describe("Timeblocking view", () => {
  it("loads day range, settings defaults, stable keys, and narrow layout classes", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    expect(listTimeBlocks).toHaveBeenCalledWith({ from: "2026-07-23", to: "2026-07-23" });
    expect(listTimeSlots).toHaveBeenCalledWith({ date: "2026-07-23" });
    expect(getTemporalSettings).toHaveBeenCalled();

    const view = container.querySelector('[data-testid="timeblocking-view"]');
    expect(view).toBeTruthy();
    expect(view?.className).toContain("min-h-0");
    expect(view?.className).toContain("-my-3");
    expect(view?.className).toContain("-mr-3");

    expect(container.querySelector('[data-testid="time-block-block-1:2026-07-23"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="time-slot-slot-1:2026-07-23"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="current-time-indicator"]')).toBeTruthy();

    const settingsBtn = container.querySelector(
      '[data-testid="tb-settings-trigger"]',
    ) as HTMLButtonElement;
    await act(async () => {
      settingsBtn.click();
    });
    expect(container.querySelector('[data-testid="tb-setting-capacity"]')?.textContent).toContain(
      "480",
    );
    expect(container.querySelector<HTMLInputElement>('[name="start"]')?.value).toBe("09:00");
    expect(container.querySelector<HTMLInputElement>('[name="end"]')?.value).toBe("17:00");
  });

  it("navigates by the selected column count across a month boundary", async () => {
    vi.setSystemTime(new Date(2026, 6, 31, 12));
    render(createElement(Timeblocking, {}));
    await flush();

    await click(button("3D"));
    expect(container.querySelectorAll("[data-timeline-date]")).toHaveLength(3);
    expect(container.querySelector('[data-testid="date-range-label"]')?.textContent).toContain(
      "Aug 2",
    );
    await click(button("Next"));
    expect(listTimeBlocks).toHaveBeenLastCalledWith({ from: "2026-08-03", to: "2026-08-05" });
    await click(button("5D"));
    expect(container.querySelectorAll("[data-timeline-date]")).toHaveLength(5);
    expect(container.querySelector('[data-testid="column-header-2026-08-07"]')?.textContent).toBe(
      "Fri 7",
    );
    await click(button("Previous"));
    expect(listTimeBlocks).toHaveBeenLastCalledWith({ from: "2026-07-29", to: "2026-08-02" });
  });

  it("saves a duration edit without reverting a grid change from another session", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    await click(button("Timeblocking settings"));
    preferences = { ...preferences, grid_interval_minutes: 60 };
    render(createElement(Timeblocking, {}));
    container.querySelector<HTMLSelectElement>('select[name="duration"]')!.value = "45";
    await click(button("Save settings"));
    expect(preferences).toMatchObject({ grid_interval_minutes: 60, default_duration_minutes: 45 });
  });

  it("reopens minute-accurate gear preferences and uses them for a snapped unsized gesture", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    await click(button("Timeblocking settings"));
    const start = container.querySelector<HTMLInputElement>('input[name="start"]')!;
    start.value = "09:30";
    container.querySelector<HTMLSelectElement>('select[name="grid"]')!.value = "60";
    container.querySelector<HTMLSelectElement>('select[name="duration"]')!.value = "45";
    container.querySelector<HTMLSelectElement>('select[name="columns"]')!.value = "2";
    await click(button("Save settings"));
    await click(button("Timeblocking settings"));
    expect(container.querySelector<HTMLInputElement>('input[name="start"]')?.value).toBe("09:30");
    expect(container.querySelectorAll("[data-timeline-date]")).toHaveLength(2);
    await click(button("Close settings"));
    const column = container.querySelector<HTMLElement>("[data-timeline-date]")!;
    // At 40px/hour, 25px is closer to the second grid line (10:30).
    await act(async () => {
      column.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          isPrimary: true,
          button: 0,
          clientY: 25,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }),
      );
    });
    expect(createTimeBlock).toHaveBeenCalledWith(
      expect.objectContaining({ date: "2026-07-23", start: "10:30", end: "11:15" }),
      "op-test",
    );
  });

  it("duplicates a block after its end and pastes a fresh copy onto the next day by keyboard", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    const card = container.querySelector<HTMLElement>('[data-block-id="block-1"]')!;
    await act(async () => card.focus());
    await click(button("Duplicate block"));
    expect(createTimeBlock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        date: "2026-07-23",
        start: "10:30",
        end: "12:00",
        title: "Deep work",
        task_id: "task-1",
      }),
      "op-test",
    );
    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
    });
    await click(button("Next"));
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }),
      );
    });
    await click(container.querySelector<HTMLButtonElement>('[data-testid="editor-save"]')!);
    expect(createTimeBlock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        date: "2026-07-24",
        start: "09:00",
        end: "10:30",
        title: "Deep work",
        task_id: "task-1",
        time_zone: "UTC",
        locked: false,
        recurrence_rule: null,
      }),
      "op-test",
    );
    expect(patchTimeBlock).not.toHaveBeenCalled();
  });

  it("clears only the selected slot’s task membership", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    const card = container.querySelector<HTMLElement>(
      '[data-slot-id="slot-1"] [data-slot-select]',
    )!;
    await act(async () => card.focus());
    await click(button("Clear slot tasks"));
    expect(replaceTimeSlotTasks).toHaveBeenCalledWith("slot-1", { task_ids: [] }, "op-test");
    expect(deleteTimeSlot).not.toHaveBeenCalled();
  });

  it("stops focus at the current occurrence boundary without starting the next block", async () => {
    vi.setSystemTime(new Date("2026-07-23T13:59:00Z"));
    listTimeBlocks.mockResolvedValue({
      time_blocks: [
        block({
          id: "first",
          title: "Write notes",
          date: "2026-07-23",
          start: "09:30",
          end: "10:00",
          time_zone: "America/New_York",
          start_at: "2026-07-23T13:30:00Z",
          end_at: "2026-07-23T14:00:00Z",
        }),
        block({
          id: "next",
          title: "Review notes",
          date: "2026-07-23",
          start: "10:00",
          end: "11:00",
          time_zone: "America/New_York",
          start_at: "2026-07-23T14:00:00Z",
          end_at: "2026-07-23T15:00:00Z",
        }),
      ],
    });
    render(createElement(Timeblocking, {}));
    await flush();
    await click(button("Focus on Write notes"));
    expect(container.querySelector('[role="timer"]')?.textContent).toBe(
      "Write notes: 1m remaining",
    );
    await click(button("Stop focus"));
    expect(container.querySelector('[role="timer"]')).toBeNull();
    await click(button("Focus on Write notes"));
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(container.querySelector('[role="timer"]')).toBeNull();
    expect(button("Focus on Review notes")).toBeTruthy();
    expect(container.querySelector('button[aria-label="Focus on Write notes"]')).toBeNull();
  });

  it("creates, edits, moves, resizes, and deletes blocks with awaited mutations", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    const addBtn = container.querySelector('[data-testid="add-block-btn"]') as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });
    expect(container.querySelector('[data-testid="timeblocking-editor-dialog"]')).toBeTruthy();

    const title = container.querySelector('[data-testid="editor-title"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(title, "Planning");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = container.querySelector('[data-testid="editor-save"]') as HTMLButtonElement;
    await act(async () => {
      save.click();
      await Promise.resolve();
    });
    await flush();
    expect(createTimeBlock).toHaveBeenCalled();
    const createArgs = createTimeBlock.mock.calls.at(-1)!;
    expect(createArgs[0]).toMatchObject({
      title: "Planning",
      date: "2026-07-23",
    });
    expect(createArgs[1]).toBe("op-test");

    const card = container.querySelector(
      '[data-testid="time-block-block-1:2026-07-23"]',
    ) as HTMLElement;
    await act(async () => {
      card.click();
    });
    const moveLater = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Move later"),
    ) as HTMLButtonElement;
    await act(async () => {
      moveLater.click();
      await Promise.resolve();
    });
    await flush();
    expect(moveTimeBlock).toHaveBeenCalledWith(
      "block-1",
      { start: "09:15", end: "10:45" },
      "op-test",
    );

    const endLater = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("End later"),
    ) as HTMLButtonElement;
    await act(async () => {
      endLater.click();
      await Promise.resolve();
    });
    await flush();
    expect(resizeTimeBlock).toHaveBeenCalledWith(
      "block-1",
      { start: "09:00", end: "10:45" },
      "op-test",
    );

    const del = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Delete",
    ) as HTMLButtonElement;
    await act(async () => {
      del.click();
      await Promise.resolve();
    });
    await flush();
    expect(deleteTimeBlock).toHaveBeenCalledWith("block-1", "op-test");
    // Timeblocking receipts have no undo material: none of these mutations may
    // advertise an Undo toast or displace the earlier task undo in the workspace.
    expect(runMutation.mock.calls.every((call) => !("undoLabel" in call[1]))).toBe(true);
  });

  it("labels series editing and mutates the owner id for virtual occurrences", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    // Switch to week so the virtual occurrence on Jul 24 is visible.
    await click(button("Week"));

    const seriesCard = container.querySelector(
      '[data-testid="time-block-block-series:2026-07-24"]',
    ) as HTMLElement;
    expect(seriesCard).toBeTruthy();
    await act(async () => {
      seriesCard.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="series-edit-notice"]')?.textContent).toContain(
      "Changes apply to the whole recurring series, not just this occurrence.",
    );

    const title = container.querySelector('[data-testid="editor-title"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(title, "Series renamed");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('[data-testid="editor-save"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    expect(patchTimeBlock).toHaveBeenCalled();
    const [ownerId, payload] = patchTimeBlock.mock.calls.at(-1)!;
    expect(ownerId).toBe("block-series");
    expect(payload).toMatchObject({ title: "Series renamed" });
    expect(payload).not.toHaveProperty("date");
    expect(payload).not.toHaveProperty("start");
    expect(payload).not.toHaveProperty("end");
    expect(payload).not.toHaveProperty("time_zone");

    const reloadedSeriesCard = container.querySelector(
      '[data-testid="time-block-block-series:2026-07-24"]',
    ) as HTMLElement;
    await act(async () => {
      reloadedSeriesCard.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const start = container.querySelector('[data-testid="editor-start"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(start, "11:30");
      start.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('[data-testid="editor-save"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    const temporalPayload = patchTimeBlock.mock.calls.at(-1)![1];
    expect(temporalPayload).toMatchObject({ start: "11:30" });
    expect(temporalPayload).not.toHaveProperty("date");
    expect(temporalPayload).not.toHaveProperty("end");
    expect(temporalPayload).not.toHaveProperty("time_zone");
  });

  it("keeps the schedule usable when the bounded replan preview overflows", async () => {
    previewReplanTimeBlocks.mockRejectedValueOnce(
      new ApiError("Too many replan candidates", {
        status: 413,
        code: "payload_too_large",
        retryable: false,
        requestId: "req-overflow",
      }),
    );

    render(createElement(Timeblocking, {}));
    await flush();

    expect(container.querySelector('[data-testid="time-block-block-1:2026-07-23"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="time-slot-slot-1:2026-07-23"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="replan-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="replan-unavailable"]')?.textContent).toContain(
      "more than 500 past blocks",
    );
  });

  it("surfaces locked replan semantics and awaits replan failures", async () => {
    replanTimeBlocks.mockRejectedValueOnce(new Error("replan failed"));
    runMutation.mockImplementationOnce(
      async (execute: (id: string) => Promise<MutationResponse>) => {
        try {
          return await execute("op-fail");
        } catch {
          return null;
        }
      },
    );

    render(createElement(Timeblocking, {}));
    await flush();

    expect(container.querySelector('[data-testid="replan-banner"]')).toBeTruthy();
    expect(container.textContent).toContain("unlocked");

    await act(async () => {
      (container.querySelector('[data-testid="replan-open-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="replan-action-move_to_today"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="replan-confirm-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();

    expect(replanTimeBlocks).toHaveBeenCalledWith(
      {
        action: "move_to_today",
        expected_as_of_date: "2026-07-24",
        expected_candidate_ids: ["stale-1"],
      },
      "op-fail",
    );
    expect(previewReplanTimeBlocks).toHaveBeenCalledTimes(2);
    expect(runMutation.mock.calls[0]![1]).toEqual({ successToast: "Replan blocks to today" });
    // Failure path leaves an error visible.
    expect(
      container.querySelector('[data-testid="timeblocking-error"], [role="alert"]'),
    ).toBeTruthy();
  });

  it("reorders slot membership through keyboard-equivalent controls", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    const later = container.querySelector(
      'button[aria-label="Move Review comments later in slot"]',
    ) as HTMLButtonElement;
    expect(later).toBeTruthy();
    await act(async () => {
      later.click();
      await Promise.resolve();
    });
    await flush();
    expect(replaceTimeSlotTasks).toHaveBeenCalledWith(
      "slot-1",
      { task_ids: ["task-1", "task-2"] },
      "op-test",
    );
  });

  it("uses confirmed planning work hours for the timeline bounds", async () => {
    configuredWorkHours = { start_minute: 10 * 60, end_minute: 16 * 60 };
    render(createElement(Timeblocking, {}));
    await flush();

    expect(container.textContent).toContain("10 AM");
    expect(container.textContent).toContain("3 PM");
    expect(container.textContent).not.toContain("9 AM");
    expect(container.textContent).not.toContain("4 PM");
  });

  it("exposes keyboard-equivalent selection controls for move/resize/delete", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    const card = container.querySelector(
      '[data-testid="time-block-block-1:2026-07-23"]',
    ) as HTMLElement;
    await act(async () => {
      card.click();
    });
    expect(container.querySelector('[data-testid="selection-keyboard-bar"]')).toBeTruthy();
    expect(container.textContent).toContain("Move earlier");
    expect(container.textContent).toContain("Start earlier");
    expect(container.textContent).toContain("End later");
  });

  it("acts on single-key shortcuts only while the schedule has focus", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    const press = async (target: Element, key: string) => {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };

    await press(document.body, "3");
    expect(container.querySelectorAll("[data-timeline-date]")).toHaveLength(1);

    const card = container.querySelector<HTMLElement>('[data-block-id="block-1"]')!;
    await act(async () => card.focus());
    // Backspace on a toolbar button must never delete the selected block.
    await press(
      container.querySelector('[data-testid="selection-keyboard-bar"] button')!,
      "Backspace",
    );
    expect(deleteTimeBlock).not.toHaveBeenCalled();
    await press(card, "Delete");
    expect(deleteTimeBlock).toHaveBeenCalledWith("block-1", "op-test");

    const timeline = container.querySelector<HTMLElement>('[data-testid="timeblocking-timeline"]')!;
    expect(timeline.tabIndex).toBe(0);
    await press(timeline, "3");
    expect(container.querySelectorAll("[data-timeline-date]")).toHaveLength(3);
  });

  it("leaves Delete and the arrow keys to a control inside a slot", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    const press = async (target: Element, key: string) => {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };

    const header = container.querySelector<HTMLElement>(
      '[data-slot-id="slot-1"] [data-slot-select]',
    )!;
    await act(async () => header.focus());
    const remove = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove Deep work from slot"]',
    )!;
    await act(async () => remove.focus());
    await press(remove, "Delete");
    await press(remove, "Backspace");
    await press(remove, "ArrowDown");
    expect(deleteTimeSlot).not.toHaveBeenCalled();
    expect(patchTimeSlot).not.toHaveBeenCalled();
    expect(moveTimeBlock).not.toHaveBeenCalled();

    // The slot header still owns Delete for the slot itself.
    await press(header, "Delete");
    expect(deleteTimeSlot).toHaveBeenCalledWith("slot-1", "op-test");
  });

  it("names a sidebar task with its priority", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    const title = container.querySelector<HTMLElement>(
      '[data-testid="sidebar-task-task-1"] button',
    )!;
    expect(title.getAttribute("aria-label")).toBe("Deep work, priority 1");
  });

  it("names the schedule, its days and its blocks for assistive technology", async () => {
    render(createElement(Timeblocking, {}));
    await flush();

    expect(container.querySelector("h1")?.textContent).toBe("Timeblocking");
    const column = container.querySelector('[data-timeline-date="2026-07-23"]')!;
    expect(column.getAttribute("role")).toBe("group");
    expect(column.getAttribute("aria-label")).toBe("Thursday, July 23, 2026");
    const hours = container.querySelector('[role="list"][aria-label="Hours"]')!;
    expect(hours.closest('[aria-hidden="true"]')).toBeNull();
    expect(hours.querySelectorAll('[role="listitem"]').length).toBeGreaterThan(0);
    expect(
      container.querySelector('[data-block-id="block-1"]')?.getAttribute("aria-label"),
    ).toContain("Deep work, Thursday, July 23, 2026, ");
  });

  it("marks the invalid editor field and moves focus to it", async () => {
    render(createElement(Timeblocking, {}));
    await flush();
    await click(container.querySelector<HTMLButtonElement>('[data-testid="add-block-btn"]')!);
    const title = container.querySelector<HTMLInputElement>('[data-testid="editor-title"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(title, "");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(container.querySelector<HTMLButtonElement>('[data-testid="editor-save"]')!);

    const dialog = container.querySelector('[data-testid="timeblocking-editor-dialog"]')!;
    const error = dialog.querySelector('[role="alert"]')!;
    expect(error.textContent).toBe("Title is required.");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(title.getAttribute("aria-describedby")).toBe(error.id);
    expect(document.activeElement).toBe(title);
    expect(createTimeBlock).not.toHaveBeenCalled();
  });
});
