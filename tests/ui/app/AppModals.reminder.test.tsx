import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Task } from "../../../src/core/types.js";

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({ settings: { notif_default_offset: "30" } }),
}));
vi.mock("../../../src/ui/components/StatusBar.js", () => ({ StatusBar: () => null }));

import { AppModals } from "../../../src/ui/app/AppModals.js";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "Context task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: "2026-08-12T15:00:00.000Z",
    dueTime: true,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function props(
  overrides: Partial<ComponentProps<typeof AppModals>> = {},
): ComponentProps<typeof AppModals> {
  return {
    settingsOpen: false,
    settingsTab: null,
    settingsReturnFocusTarget: null,
    onCloseSettings: vi.fn(),
    focusModeOpen: false,
    tasks: [task()],
    handleToggleTask: vi.fn(),
    onCloseFocusMode: vi.fn(),
    onFocusModePendingChange: vi.fn(),
    focusModeMutationPending: false,
    templateSelectorOpen: false,
    onCloseTemplateSelector: vi.fn(),
    refreshTasks: vi.fn(),
    commands: [],
    commandPaletteOpen: false,
    onCloseCommandPalette: vi.fn(),
    featureChordsEnabled: false,
    searchOpen: false,
    onCloseSearch: vi.fn(),
    projects: [],
    handleSelectTask: vi.fn(),
    projectModalOpen: false,
    onCloseProjectModal: vi.fn(),
    handleCreateProject: vi.fn(),
    quickAddOpen: false,
    onCloseQuickAdd: vi.fn(),
    handleCreateTask: vi.fn(),
    extractTasksOpen: false,
    onCloseExtractTasks: vi.fn(),
    handleExtractedTasksCreate: vi.fn().mockResolvedValue(undefined),
    onboardingOpen: false,
    onCompleteOnboarding: vi.fn(),
    handleOpenSettingsTab: vi.fn(),
    toast: null,
    dismissToast: vi.fn(),
    onToastActionPendingChange: vi.fn(),
    contextMenu: null,
    contextMenuItems: [],
    setContextMenu: vi.fn(),
    customDatePicker: {
      taskId: "task-1",
      mode: "reminder",
      position: { x: 10, y: 10 },
      returnFocusTarget: document.createElement("button"),
    },
    setCustomDatePicker: vi.fn(),
    handleUpdateTask: vi.fn(),
    ...overrides,
  };
}

describe("AppModals custom reminder editor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-01T12:00:00.000Z");
  });

  afterEach(() => vi.useRealTimers());

  it("keeps Focus Mode mounted when a route close races an unresolved completion", async () => {
    vi.useRealTimers();
    render(
      <AppModals
        {...props({
          focusModeOpen: false,
          focusModeMutationPending: true,
        })}
      />,
    );

    expect(await screen.findByRole("dialog", { name: "Focus mode" })).toBeInTheDocument();
    expect(screen.getByText("Context task")).toBeInTheDocument();
  });

  it("uses the task due datetime and current default offset without a premature update", () => {
    const componentProps = props();
    render(<AppModals {...componentProps} />);

    expect(componentProps.handleUpdateTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(componentProps.handleUpdateTask).toHaveBeenCalledTimes(1);
    expect(componentProps.handleUpdateTask).toHaveBeenCalledWith("task-1", {
      remindAt: "2026-08-12T14:30:00.000Z",
    });
    expect(componentProps.setCustomDatePicker).toHaveBeenCalledWith(null);
  });

  it("uses explicit local midnight metadata for an untimed custom due date", () => {
    const localMidnight = new Date(2026, 7, 12, 0, 0, 0, 0).toISOString();
    const componentProps = props({
      tasks: [task({ dueDate: localMidnight, dueTime: false })],
      customDatePicker: {
        taskId: "task-1",
        mode: "dueDate",
        position: { x: 10, y: 10 },
        returnFocusTarget: document.createElement("button"),
      },
    });
    render(<AppModals {...componentProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(componentProps.handleUpdateTask).toHaveBeenCalledWith("task-1", {
      dueDate: localMidnight,
      dueTime: false,
    });
  });

  it("uses explicit non-midnight metadata for a timed custom due date", () => {
    const localMorning = new Date(2026, 7, 12, 9, 30, 0, 0).toISOString();
    const componentProps = props({
      tasks: [task({ dueDate: localMorning, dueTime: true })],
      customDatePicker: {
        taskId: "task-1",
        mode: "dueDate",
        position: { x: 10, y: 10 },
        returnFocusTarget: document.createElement("button"),
      },
    });
    render(<AppModals {...componentProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(componentProps.handleUpdateTask).toHaveBeenCalledWith("task-1", {
      dueDate: localMorning,
      dueTime: true,
    });
  });

  it("Cancel closes the custom editor without changing the task", () => {
    const componentProps = props();
    render(<AppModals {...componentProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(componentProps.handleUpdateTask).not.toHaveBeenCalled();
    expect(componentProps.setCustomDatePicker).toHaveBeenCalledWith(null);
  });
});
