import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appStateMocks = vi.hoisted(() => ({
  onboardingSetting: vi.fn(),
  savedFiltersSetting: vi.fn(),
  listProjects: vi.fn().mockResolvedValue([]),
  listTags: vi.fn().mockResolvedValue([]),
  listTaskRelations: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../../src/ui/context/TaskContext.js", () => ({
  useTaskContext: () => ({
    state: {
      tasks: [],
      hasLoaded: true,
      loading: false,
      loadError: null,
      refreshError: null,
    },
    refreshTasks: vi.fn(),
    createTask: vi.fn(),
  }),
}));

vi.mock("../../../src/ui/context/PluginContext.js", () => ({
  usePluginContext: () => ({
    plugins: [],
    commands: [],
    panels: [],
    views: [],
    executeCommand: vi.fn(),
  }),
}));

vi.mock("../../../src/ui/context/UndoContext.js", () => ({
  useUndoContext: () => ({
    undo: vi.fn(),
    redo: vi.fn(),
    toast: null,
    dismissToast: vi.fn(),
    setToastActionPending: vi.fn(),
    showToast: vi.fn(),
  }),
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({ settings: { quick_capture_enabled: "false" } }),
}));

vi.mock("../../../src/ui/hooks/useIsMobile.js", () => ({ useIsMobile: () => false }));
vi.mock("../../../src/ui/hooks/useSoundEffect.js", () => ({ useSoundEffect: () => vi.fn() }));
vi.mock("../../../src/ui/hooks/useNudges.js", () => ({
  useNudges: () => ({ activeNudges: [], dismiss: vi.fn() }),
}));
vi.mock("../../../src/ui/hooks/useGlobalShortcut.js", () => ({ useGlobalShortcut: vi.fn() }));
vi.mock("../../../src/ui/hooks/useQuickCaptureWindow.js", () => ({
  useQuickCaptureWindow: () => ({ showWindow: vi.fn() }),
}));

vi.mock("../../../src/ui/api/tasks.js", () => ({
  listTaskRelations: (...args: unknown[]) => appStateMocks.listTaskRelations(...args),
}));
vi.mock("../../../src/ui/api/projects.js", () => ({
  listProjects: (...args: unknown[]) => appStateMocks.listProjects(...args),
  listTags: (...args: unknown[]) => appStateMocks.listTags(...args),
}));
vi.mock("../../../src/ui/api/sections.js", () => ({ listSections: vi.fn().mockResolvedValue([]) }));
vi.mock("../../../src/ui/api/comments.js", () => ({
  listTaskActivity: vi.fn().mockResolvedValue([]),
  listTaskComments: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../../src/ui/api/settings.js", () => ({
  getAppSetting: (key: string) =>
    key === "onboarding_completed"
      ? appStateMocks.onboardingSetting()
      : appStateMocks.savedFiltersSetting(),
}));
vi.mock("../../../src/utils/tauri.js", () => ({ isTauri: () => false }));

import { useAppState } from "../../../src/ui/app/useAppState.js";
import { publishSavedFiltersChanged } from "../../../src/ui/saved-filters.js";

function RecoveryHarness() {
  const state = useAppState({
    currentView: "inbox",
    selectedProjectId: null,
    selectedRouteTaskId: null,
    selectedPluginViewId: null,
    selectedFilterId: null,
    focusModeOpen: false,
  });
  return (
    <div>
      <span data-testid="onboarding-status">{state.onboardingMarkerLoadState.status}</span>
      <span data-testid="onboarding-error">{state.onboardingMarkerLoadState.error ?? "none"}</span>
      <span data-testid="onboarding-open">{String(state.onboardingOpen)}</span>
      <button onClick={() => void state.retryOnboardingMarker()}>Retry setup status</button>
      <span data-testid="filters-status">{state.savedFiltersLoadState.status}</span>
      <span data-testid="filters-has-data">{String(state.savedFiltersLoadState.hasData)}</span>
      <span data-testid="filters-error">{state.savedFiltersLoadState.error ?? "none"}</span>
      <span data-testid="filters">{state.savedFilters.map((filter) => filter.name).join(",")}</span>
      <button onClick={() => void state.retrySavedFilters()}>Retry saved filters</button>
    </div>
  );
}

describe("useAppState auxiliary read recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    appStateMocks.listProjects.mockResolvedValue([]);
    appStateMocks.listTags.mockResolvedValue([]);
    appStateMocks.listTaskRelations.mockResolvedValue([]);
    appStateMocks.onboardingSetting.mockResolvedValue("true");
    appStateMocks.savedFiltersSetting.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps onboarding status unknown on marker failure and opens setup only after retry", async () => {
    appStateMocks.onboardingSetting
      .mockRejectedValueOnce(new Error("marker unavailable"))
      .mockResolvedValueOnce(null);
    render(<RecoveryHarness />);
    await act(async () => vi.advanceTimersByTimeAsync(250));

    await waitFor(() => expect(screen.getByTestId("onboarding-status")).toHaveTextContent("error"));
    expect(screen.getByTestId("onboarding-error")).toHaveTextContent("marker unavailable");
    expect(screen.getByTestId("onboarding-open")).toHaveTextContent("false");

    fireEvent.click(screen.getByRole("button", { name: "Retry setup status" }));
    await waitFor(() => expect(screen.getByTestId("onboarding-status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("onboarding-open")).toHaveTextContent("true");
  });

  it("uses every acknowledged onboarding read to decide both open and closed", async () => {
    appStateMocks.onboardingSetting
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("true")
      .mockResolvedValueOnce("false");
    render(<RecoveryHarness />);
    await act(async () => vi.advanceTimersByTimeAsync(250));

    await waitFor(() => expect(screen.getByTestId("onboarding-open")).toHaveTextContent("true"));
    fireEvent.click(screen.getByRole("button", { name: "Retry setup status" }));
    await waitFor(() => expect(screen.getByTestId("onboarding-open")).toHaveTextContent("false"));

    fireEvent.click(screen.getByRole("button", { name: "Retry setup status" }));
    await waitFor(() => expect(screen.getByTestId("onboarding-open")).toHaveTextContent("true"));
    expect(screen.getByTestId("onboarding-status")).toHaveTextContent("ready");
  });

  it("distinguishes saved-filter failure from empty and recovers the list", async () => {
    appStateMocks.savedFiltersSetting
      .mockRejectedValueOnce(new Error("filters unavailable"))
      .mockResolvedValueOnce(
        JSON.stringify([{ id: "one", name: "Recovered filter", query: "p1" }]),
      );
    render(<RecoveryHarness />);
    await act(async () => vi.advanceTimersByTimeAsync(250));

    await waitFor(() => expect(screen.getByTestId("filters-status")).toHaveTextContent("error"));
    expect(screen.getByTestId("filters-has-data")).toHaveTextContent("false");
    expect(screen.getByTestId("filters-error")).toHaveTextContent("filters unavailable");
    expect(screen.getByTestId("filters")).toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole("button", { name: "Retry saved filters" }));
    await waitFor(() => expect(screen.getByTestId("filters-status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("filters-has-data")).toHaveTextContent("true");
    expect(screen.getByTestId("filters")).toHaveTextContent("Recovered filter");
  });

  it("applies a committed saved-filter event and fences an older read", async () => {
    let resolveInitialRead!: (value: string | null) => void;
    appStateMocks.savedFiltersSetting.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveInitialRead = resolve;
        }),
    );
    render(<RecoveryHarness />);
    await act(async () => vi.advanceTimersByTimeAsync(250));

    act(() => {
      publishSavedFiltersChanged([{ id: "committed", name: "Committed filter", query: "p1" }]);
    });
    expect(screen.getByTestId("filters-status")).toHaveTextContent("ready");
    expect(screen.getByTestId("filters-has-data")).toHaveTextContent("true");
    expect(screen.getByTestId("filters")).toHaveTextContent("Committed filter");

    await act(async () => {
      resolveInitialRead(JSON.stringify([{ id: "stale", name: "Stale filter", query: "p4" }]));
    });
    expect(screen.getByTestId("filters")).toHaveTextContent("Committed filter");
    expect(screen.getByTestId("filters")).not.toHaveTextContent("Stale filter");
  });

  it("retains last-known saved filters when a later read fails", async () => {
    appStateMocks.savedFiltersSetting
      .mockResolvedValueOnce(JSON.stringify([{ id: "one", name: "Known filter", query: "p1" }]))
      .mockRejectedValueOnce(new Error("refresh unavailable"));
    render(<RecoveryHarness />);
    await act(async () => vi.advanceTimersByTimeAsync(250));

    await waitFor(() => expect(screen.getByTestId("filters-status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("filters")).toHaveTextContent("Known filter");

    fireEvent.click(screen.getByRole("button", { name: "Retry saved filters" }));
    await waitFor(() => expect(screen.getByTestId("filters-status")).toHaveTextContent("error"));
    expect(screen.getByTestId("filters-has-data")).toHaveTextContent("true");
    expect(screen.getByTestId("filters")).toHaveTextContent("Known filter");
    expect(screen.getByTestId("filters-error")).toHaveTextContent("refresh unavailable");
  });
});
