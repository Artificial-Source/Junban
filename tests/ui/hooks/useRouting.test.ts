import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// Mock SettingsContext before importing the hook
vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { start_view: "inbox" },
    loaded: true,
    updateSetting: vi.fn(),
  }),
}));

// We need to test the pure functions exported from the module.
// Since parseRouteStateFromHash and buildHashFromRoute are not exported,
// we test them indirectly through the hook's behavior.
import { useRouting } from "../../../src/ui/hooks/useRouting.js";

describe("useRouting", () => {
  beforeEach(() => {
    window.location.hash = "";
  });

  it("defaults to inbox view", () => {
    const { result } = renderHook(() => useRouting());
    expect(result.current.currentView).toBe("inbox");
  });

  it("navigate to today", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("today");
    });
    expect(result.current.currentView).toBe("today");
  });

  it("navigate to project with id", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("project", "proj-1");
    });
    expect(result.current.currentView).toBe("project");
    expect(result.current.selectedProjectId).toBe("proj-1");
  });

  it("navigate to task with id", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("task", "task-42");
    });
    expect(result.current.currentView).toBe("task");
    expect(result.current.selectedRouteTaskId).toBe("task-42");
  });

  it("navigate to plugin-view with id", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("plugin-view", "pomodoro");
    });
    expect(result.current.currentView).toBe("plugin-view");
    expect(result.current.selectedPluginViewId).toBe("pomodoro");
  });

  it("clears projectId when navigating away from project view", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("project", "proj-1");
    });
    expect(result.current.selectedProjectId).toBe("proj-1");

    act(() => {
      result.current.handleNavigate("inbox");
    });
    expect(result.current.selectedProjectId).toBeNull();
  });

  it("setFocusModeOpen toggles focus mode", () => {
    const { result } = renderHook(() => useRouting());
    expect(result.current.focusModeOpen).toBe(false);
    act(() => {
      result.current.setFocusModeOpen(true);
    });
    expect(result.current.focusModeOpen).toBe(true);
  });

  it("navigates legacy calendar view to the built-in plugin view", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.handleNavigate("calendar");
    });
    expect(result.current.currentView).toBe("plugin-view");
    expect(result.current.selectedPluginViewId).toBe("calendar:calendar");
  });

  it("blocks programmatic navigation while a route mutation is pending", () => {
    const { result } = renderHook(() => useRouting());
    const blocker = vi.fn(() => true);
    let unregister = () => undefined;
    act(() => {
      result.current.handleNavigate("task", "task-42");
      unregister = result.current.registerNavigationBlocker(blocker);
      result.current.handleNavigate("today");
    });

    expect(result.current.currentView).toBe("task");
    expect(result.current.selectedRouteTaskId).toBe("task-42");
    expect(blocker).toHaveBeenCalledTimes(1);

    act(() => unregister());
    act(() => result.current.handleNavigate("today"));
    expect(result.current.currentView).toBe("today");
  });

  it("keeps overlapping blocker registrations independent through out-of-order cleanup", () => {
    const { result } = renderHook(() => useRouting());
    const first = vi.fn(() => false);
    const second = vi.fn(() => true);
    let unregisterFirst = () => undefined;
    let unregisterSecond = () => undefined;

    act(() => {
      unregisterFirst = result.current.registerNavigationBlocker(first);
      unregisterSecond = result.current.registerNavigationBlocker(second);
      result.current.handleNavigate("today");
    });

    expect(result.current.currentView).toBe("inbox");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    act(() => {
      unregisterFirst();
      unregisterFirst();
      result.current.handleNavigate("upcoming");
    });
    expect(result.current.currentView).toBe("inbox");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    act(() => {
      unregisterSecond();
      result.current.handleNavigate("today");
    });
    expect(result.current.currentView).toBe("today");
  });

  it("unregisters only one of two registrations for the same blocker callback", () => {
    const { result } = renderHook(() => useRouting());
    const blocker = vi.fn(() => true);
    let unregisterFirst = () => undefined;
    let unregisterSecond = () => undefined;

    act(() => {
      unregisterFirst = result.current.registerNavigationBlocker(blocker);
      unregisterSecond = result.current.registerNavigationBlocker(blocker);
      unregisterFirst();
      result.current.handleNavigate("today");
    });
    expect(result.current.currentView).toBe("inbox");
    expect(blocker).toHaveBeenCalledTimes(1);

    act(() => {
      unregisterSecond();
      result.current.handleNavigate("today");
    });
    expect(result.current.currentView).toBe("today");
  });

  it("restores the accepted task hash when popstate is blocked", () => {
    window.location.hash = "#/task/task-42";
    const { result } = renderHook(() => useRouting());
    const blocker = vi.fn(() => true);
    act(() => {
      result.current.registerNavigationBlocker(blocker);
      window.history.pushState(null, "", "#/inbox");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(result.current.currentView).toBe("task");
    expect(result.current.selectedRouteTaskId).toBe("task-42");
    expect(window.location.hash).toBe("#/task/task-42");
    expect(blocker).toHaveBeenCalled();
  });

  it("restores indexed browser history without adding a duplicate trap entry", async () => {
    window.history.replaceState(null, "", "#/inbox");
    const { result } = renderHook(() => useRouting());
    act(() => result.current.handleNavigate("task", "task-42"));
    await waitFor(() => expect(window.location.hash).toBe("#/task/task-42"));

    let blocked = true;
    const blocker = vi.fn(() => blocked);
    act(() => result.current.registerNavigationBlocker(blocker));
    act(() => window.history.back());
    await waitFor(() => expect(blocker).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(window.location.hash).toBe("#/task/task-42");
    expect(result.current.currentView).toBe("task");

    blocked = false;
    act(() => window.history.back());
    await waitFor(() => expect(result.current.currentView).toBe("inbox"));
    expect(window.location.hash).toBe("#/inbox");
  });

  it("openSettingsTab updates settingsTab", () => {
    const { result } = renderHook(() => useRouting());
    act(() => {
      result.current.openSettingsTab("appearance");
    });
    expect(result.current.settingsTab).toBe("appearance");
  });

  it("parses hash with project route on mount", () => {
    window.location.hash = "#/project/my-project";
    const { result } = renderHook(() => useRouting());
    expect(result.current.currentView).toBe("project");
    expect(result.current.selectedProjectId).toBe("my-project");
  });

  it("parses legacy calendar hash as the built-in plugin view", () => {
    window.location.hash = "#/calendar?mode=month";
    const { result } = renderHook(() => useRouting());
    expect(result.current.currentView).toBe("plugin-view");
    expect(result.current.selectedPluginViewId).toBe("calendar:calendar");
  });

  it("parses focus=1 query param from hash", () => {
    window.location.hash = "#/today?focus=1";
    const { result } = renderHook(() => useRouting());
    expect(result.current.currentView).toBe("today");
    expect(result.current.focusModeOpen).toBe(true);
  });

  it("settings hash redirects to inbox", () => {
    window.location.hash = "#/settings";
    const { result } = renderHook(() => useRouting());
    expect(result.current.currentView).toBe("inbox");
  });
});
