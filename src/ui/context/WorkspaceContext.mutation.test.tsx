/**
 * P2-FE-009: own mutation responses fan through task handlers; outcome-unknown resyncs.
 */
import { act, createElement, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse, CommittedEventDto, MutationResponse, TaskDto } from "../api/client";
import { ApiError, NetworkError, type SseTerminalError } from "../api/client";
import type { WorkspaceContextValue } from "./WorkspaceContext";
import { WorkspaceProvider, useWorkspace } from "./WorkspaceContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getCatalog = vi.fn(async (): Promise<CatalogResponse> => ({
  projects: [],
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
let checkpoint: ((epoch: string, revision: number) => void) | undefined;
let credentialGeneration = 1;
const patchSettings = vi.fn();
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getCatalog: () => getCatalog(),
    getSettings: () => getSettings(),
    hasStoredToken: () => hasStoredToken(),
    getCredentialGeneration: () => credentialGeneration,
    patchSettings: (...args: unknown[]) => patchSettings(...args),
    subscribeToEvents: (
      _onEvent: unknown,
      _reconnect: unknown,
      _terminal: (error: SseTerminalError) => void,
      _revision: unknown,
      _resync: unknown,
      options: { onCheckpoint?: (epoch: string, revision: number) => void },
    ) => {
      checkpoint = options.onCheckpoint;
      return () => {
        checkpoint = undefined;
      };
    },
  };
});

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Created",
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision: 2,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
    ...overrides,
  };
}

function mutationWithTask(task: TaskDto, operationId: string, revision = 2): MutationResponse {
  return {
    event: {
      revision,
      operation_id: operationId,
      event_type: "task.created",
      occurred_at: "2026-07-23T10:00:00Z",
      affected: { task_ids: [task.id] },
      resync: { tasks: false, catalog: false, settings: false },
      snapshot: { resource_type: "task", task },
      primary: { resource_type: "task", id: task.id },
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
  patchSettings.mockReset();
  hasStoredToken.mockReturnValue(true);
  credentialGeneration = 1;
  localStorage.clear();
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

describe("WorkspaceContext mutation receipts", () => {
  it("fans successful own mutation events through task handlers without waiting for SSE", async () => {
    const seen: CommittedEventDto[] = [];
    let runMutation!: ReturnType<typeof useWorkspace>["runMutation"];

    function Probe() {
      const ws = useWorkspace();
      runMutation = ws.runMutation;
      useEffect(() => {
        return ws.registerTaskEventHandler((event) => {
          seen.push(event);
        });
      }, [ws]);
      return null;
    }

    mount(createElement(Probe));
    await act(async () => {
      await Promise.resolve();
    });

    const task = makeTask();
    let result: MutationResponse | null = null;
    await act(async () => {
      result = await runMutation(async (id) => mutationWithTask(task, id, 5));
    });

    expect(result).not.toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.revision).toBe(5);
    expect(seen[0]?.event_type).toBe("task.created");
  });

  it("on outcome-unknown performs one coalesced task + catalog resync and stays ambiguous", async () => {
    const taskResyncCalls: number[] = [];
    let catalogLoadsBefore = 0;
    let phase: string = "idle";
    let submitMutation!: WorkspaceContextValue["submitMutation"];

    function Probe() {
      const ws = useWorkspace();
      submitMutation = ws.submitMutation;
      phase = Object.values(ws.mutationOperations)[0]?.status ?? "idle";
      useEffect(() => {
        return ws.registerTaskResyncHandler(() => {
          taskResyncCalls.push(1);
        });
      }, [ws]);
      return createElement("span", null, phase);
    }

    mount(createElement(Probe));
    await act(async () => {
      await Promise.resolve();
    });
    catalogLoadsBefore = getCatalog.mock.calls.length;

    await act(async () => {
      const result = await submitMutation(async () => {
        throw new NetworkError("network dropped after send", true, false);
      });
      expect(result.status).toBe("outcome-unknown");
    });

    expect(taskResyncCalls.length).toBe(1);
    expect(getCatalog.mock.calls.length).toBeGreaterThan(catalogLoadsBefore);
    expect(phase).toBe("outcome-unknown");
    expect(container.textContent).toContain("outcome-unknown");
  });

  it("does not fan out a receipt belonging to a different operation", async () => {
    const titles: string[] = [];
    let applyCount = 0;
    let runMutation!: ReturnType<typeof useWorkspace>["runMutation"];

    function Probe() {
      const ws = useWorkspace();
      runMutation = ws.runMutation;
      const [label, setLabel] = useState("");
      useEffect(() => {
        return ws.registerTaskEventHandler((event) => {
          applyCount += 1;
          const task =
            event.snapshot && event.snapshot.resource_type === "task" ? event.snapshot.task : null;
          if (task) {
            setLabel(task.title);
            titles.push(task.title);
          }
        });
      }, [ws]);
      return createElement("span", null, label);
    }

    mount(createElement(Probe));
    await act(async () => {
      await Promise.resolve();
    });

    const task = makeTask({ title: "Once" });
    let response: MutationResponse;

    await act(async () => {
      await runMutation(async (id) => {
        response = mutationWithTask(task, id, 3);
        return response;
      });
    });
    // Second delivery of the same committed event (SSE replay after own fan-out).
    await act(async () => {
      // A different operation's response cannot complete this submission.
      expect(await runMutation(async () => response)).toBeNull();
    });

    expect(applyCount).toBe(1);
    expect(titles.every((t) => t === "Once")).toBe(true);
  });

  function workspace() {
    const captured: { current?: WorkspaceContextValue } = {};
    function Probe() {
      captured.current = useWorkspace();
      return null;
    }
    mount(createElement(Probe));
    return () => captured.current!;
  }

  it.each([true, false])(
    "keeps overlapping receipts independent (first confirmed first: %s)",
    async (forward) => {
      const ws = workspace();
      let releaseA!: () => void;
      let releaseB!: () => void;
      let a!: string;
      let b!: string;
      await act(async () => {
        void ws().submitMutation(
          (id) =>
            new Promise((resolve) => {
              a = id;
              releaseA = () => resolve(mutationWithTask(makeTask({ title: "A" }), id, 5));
            }),
          { successToast: "A saved", undoLabel: "Add A" },
        );
        void ws().submitMutation(
          (id) =>
            new Promise((resolve) => {
              b = id;
              releaseB = () => resolve(mutationWithTask(makeTask({ title: "B" }), id, 6));
            }),
          { successToast: "B saved", undoLabel: "Add B" },
        );
      });
      expect(ws().mutationOperations).toEqual({
        [a]: { status: "pending", canRetry: false },
        [b]: { status: "pending", canRetry: false },
      });
      expect(ws().toasts).toHaveLength(0);
      await act(async () => (forward ? releaseA : releaseB)());
      expect(Object.keys(ws().mutationOperations)).toEqual([forward ? b : a]);
      expect(ws().toasts[0]?.undoOperationId).toBe(forward ? a : b);
      await act(async () => (forward ? releaseB : releaseA)());
      expect(ws().mutationOperations).toEqual({});
      expect(ws().undoStack.map((entry) => entry.operationId)).toEqual([b, a]);
      expect(ws().toasts.map((toast) => toast.message)).toEqual(
        forward ? ["A saved", "B saved"] : ["B saved", "A saved"],
      );
    },
  );

  it("keeps an ambiguous draft through other receipts and reuses the exact key and epoch", async () => {
    const ws = workspace();
    await act(async () => checkpoint?.("owner-a", 1));
    const execute = vi
      .fn<(id: string, epoch?: string) => Promise<MutationResponse>>()
      .mockRejectedValueOnce(new NetworkError("reply lost"))
      .mockImplementationOnce(async (id) =>
        mutationWithTask(makeTask({ title: "Library" }), id, 2),
      );
    let ambiguousId = "";
    await act(async () => {
      const outcome = await ws().submitMutation(execute, {
        replay: true,
        scope: ws().getMutationScope()!,
        undoLabel: "Add task",
        successToast: () => ({
          message: "Added to Upcoming",
          href: "/upcoming",
          hrefLabel: "Show",
        }),
      });
      expect(outcome.status).toBe("outcome-unknown");
      ambiguousId = outcome.operationId;
      await ws().submitMutation(async (id) => mutationWithTask(makeTask(), id, 3), {
        successToast: "Other task added",
      });
      checkpoint?.("owner-a", 3);
    });
    expect(ws().mutationOperations[ambiguousId]).toEqual({
      status: "outcome-unknown",
      canRetry: true,
    });
    expect(ws().toasts.map((toast) => toast.message)).toEqual(["Other task added"]);
    await act(async () => {
      expect((await ws().retryMutation(ambiguousId)).status).toBe("confirmed");
    });
    expect(execute.mock.calls).toEqual([
      [ambiguousId, "owner-a"],
      [ambiguousId, "owner-a"],
    ]);
    expect(ws().mutationOperations[ambiguousId]).toBeUndefined();
    expect(ws().toasts.at(-1)).toMatchObject({
      message: "Added to Upcoming",
      href: "/upcoming",
      hrefLabel: "Show",
      undoOperationId: ambiguousId,
    });
    await act(async () => {
      await ws().retryMutation(ambiguousId);
    });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each(["epoch", "credential", "expiry", "restart"])(
    "blocks replay after %s changes",
    async (reason) => {
      vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
      try {
        const ws = workspace();
        await act(async () => checkpoint?.("owner-a", 1));
        const execute = vi.fn(async () => {
          throw new NetworkError("reply lost");
        });
        let id = "";
        await act(async () => {
          id = (await ws().submitMutation(execute, { replay: true })).operationId;
        });
        await act(async () => {
          if (reason === "epoch") checkpoint?.("owner-b", 2);
          if (reason === "credential") credentialGeneration++;
          if (reason === "expiry") vi.advanceTimersByTime(5 * 60_000);
          if (reason === "restart") ws().enterRestartRequired();
          expect((await ws().retryMutation(id)).status).toBe("outcome-unknown");
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(ws().mutationOperations[id]?.canRetry).not.toBe(true);
        expect(ws().toasts).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([401, 403, 409])(
    "returns a definitive %s refusal to its submitting control",
    async (status) => {
      const ws = workspace();
      const refusal = new ApiError("Refused", {
        status,
        code: "refused",
        requestId: "",
        retryable: false,
      });
      await act(async () => {
        const outcome = await ws().submitMutation(
          async () => {
            throw refusal;
          },
          { successToast: "Saved" },
        );
        expect(outcome).toMatchObject({ status: "rejected", error: refusal });
      });
      expect(ws().toasts).toHaveLength(0);
      expect(ws().mutationOperations).toEqual({});
    },
  );

  it("does not apply an old settings receipt or draft after restart", async () => {
    const ws = workspace();
    await act(async () => {});
    const settings = ws().settings;
    if (!settings) throw new Error("Could not load test settings");
    expect(settings.appearance.theme).toBe("dark");
    let complete!: () => void;
    patchSettings.mockImplementation(
      (_patch: unknown, id: string) =>
        new Promise((resolve) => {
          complete = () =>
            resolve({
              event: { ...mutationWithTask(makeTask(), id).event, event_type: "settings.updated" },
            });
        }),
    );
    let save!: Promise<MutationResponse>;
    await act(async () => {
      save = ws().saveSettings({ appearance: { ...settings.appearance, theme: "light" } });
    });
    expect(Object.values(ws().mutationOperations)[0]?.status).toBe("pending");
    expect(ws().settings?.appearance.theme).toBe("dark");
    await act(async () => ws().enterRestartRequired());
    await act(async () => {
      complete();
      await expect(save).rejects.toThrow("Couldn’t confirm the save");
    });
    expect(ws().settings?.appearance.theme).toBe("dark");
    expect(ws().toasts).toHaveLength(0);
  });

  it("waits for a confirmed zero revision and keeps dismissal when local storage is denied", async () => {
    let release!: (snapshot: CatalogResponse) => void;
    getCatalog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const ws = workspace();
    expect(ws().showGettingStarted).toBe(false);
    await act(async () => {
      release({
        projects: [],
        sections: [],
        tags: [],
        templates: [],
        saved_filters: [],
        revision: 0,
      });
    });
    expect(ws().showGettingStarted).toBe(true);
    const denied = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Denied");
    });
    try {
      act(() => ws().dismissGettingStarted());
      expect(ws().showGettingStarted).toBe(false);
    } finally {
      denied.mockRestore();
    }
  });
});
