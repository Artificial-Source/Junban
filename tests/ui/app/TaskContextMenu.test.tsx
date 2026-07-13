import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../../../src/core/types.js";
import { useTaskContextMenu } from "../../../src/ui/app/TaskContextMenu.js";

function task(): Task {
  return {
    id: "task-1",
    title: "Context task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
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
  };
}

describe("useTaskContextMenu custom date pickers", () => {
  it.each([
    ["due-date", "due-custom", "dueDate"],
    ["reminder", "remind-custom", "reminder"],
  ] as const)("passes the captured task row through %s", (submenuId, itemId, mode) => {
    const returnFocusTarget = document.createElement("div");
    returnFocusTarget.tabIndex = 0;
    document.body.append(returnFocusTarget);
    const result = renderHook(() =>
      useTaskContextMenu({
        tasks: [task()],
        projects: [],
        availableTags: [],
        handleSelectTask: vi.fn(),
        handleToggleTask: vi.fn(),
        handleUpdateTask: vi.fn(),
        handleDeleteTask: vi.fn(),
        handleDuplicateTask: vi.fn(),
        handleCopyTaskLink: vi.fn(),
        handleNavigate: vi.fn(),
      }),
    );

    act(() => {
      result.result.current.handleContextMenu("task-1", { x: 20, y: 30 }, returnFocusTarget);
    });
    const submenu = result.result.current.contextMenuItems.find((item) => item.id === submenuId);
    const customItem = submenu?.submenu?.find((item) => item.id === itemId);

    expect(customItem?.focusDestination).toBe(true);
    act(() => customItem?.onClick?.());

    expect(result.result.current.contextMenu).toBeNull();
    expect(result.result.current.customDatePicker).toEqual({
      taskId: "task-1",
      mode,
      position: { x: 20, y: 30 },
      returnFocusTarget,
    });
    returnFocusTarget.remove();
  });
});
