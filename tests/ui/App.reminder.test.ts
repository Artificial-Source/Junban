import { describe, expect, it, vi } from "vitest";
import {
  activateReminderTask,
  createReminderTaskAction,
} from "../../src/ui/app/reminder-navigation.js";

describe("reminder View activation", () => {
  it("navigates a full task route to the reminded task", () => {
    const handleNavigate = vi.fn();
    const handleSelectTask = vi.fn();

    activateReminderTask("task", "task-target", handleNavigate, handleSelectTask);

    expect(handleNavigate).toHaveBeenCalledWith("task", "task-target");
    expect(handleSelectTask).not.toHaveBeenCalled();
  });

  it("opens task detail from list and project routes", () => {
    const handleNavigate = vi.fn();
    const handleSelectTask = vi.fn();

    activateReminderTask("inbox", "task-target", handleNavigate, handleSelectTask);

    expect(handleSelectTask).toHaveBeenCalledWith("task-target");
    expect(handleNavigate).not.toHaveBeenCalled();
  });

  it("resolves the route at click time after enqueueing in Inbox", () => {
    const handleNavigate = vi.fn();
    const handleSelectTask = vi.fn();
    let currentView = "inbox";
    const viewAction = createReminderTaskAction(
      () => currentView,
      "task-target",
      handleNavigate,
      handleSelectTask,
    );

    currentView = "task";
    viewAction();

    expect(handleNavigate).toHaveBeenCalledWith("task", "task-target");
    expect(handleSelectTask).not.toHaveBeenCalled();
  });
});
