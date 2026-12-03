/**
 * P2-FE-009: own mutation responses fan through task handlers; outcome-unknown resyncs.
 */
import { act, createElement, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse, CommittedEventDto, MutationResponse, TaskDto } from "../api/client";
import { ApiError, NetworkError, type SseTerminalError } from "../api/client";
import type { WorkspaceContextValue } from "./WorkspaceContext";
import { WorkspaceProvider, useFormDraft, useWorkspace } from "./WorkspaceContext";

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
let checkpoint: ((epoch: string, revision: number) => void) | undefined;
let sampleEpoch: ((epoch: string) => void) | undefined;
let connected: (() => void) | undefined;
let commitEvent: ((event: CommittedEventDto, epoch: string) => void) | undefined;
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
      options: {
        onCheckpoint?: typeof checkpoint;
        onEpoch?: typeof sampleEpoch;
        onConnected?: typeof connected;
        onCommit?: typeof commitEvent;
      },
    ) => {
      checkpoint = options.onCheckpoint;
      sampleEpoch = options.onEpoch;
      connected = options.onConnected;
      commitEvent = options.onCommit;
      return () => {
        checkpoint = undefined;
        sampleEpoch = undefined;
        connected = undefined;
        commitEvent = undefined;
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

  it.each(["another session", "this session"])(
    "clears old edits and late file reads once when %s restores the workspace",
    async (source) => {
      let change!: (value: string) => void;
      let ws!: WorkspaceContextValue;
      function Editor({ name }: { name: string }) {
        ws = useWorkspace();
        const [text, setText] = useFormDraft(name, "");
        change = setText;
        return createElement("p", null, text);
      }
      const open = (name: string) => mount(createElement(Editor, { key: name, name }));
      open("detail");
      await act(async () => {
        change("Old description");
        sampleEpoch?.("original");
        checkpoint?.("original", 12);
        connected?.();
      });
      open("import");
      act(() => change("Old file"));
      const finishRead = change;
      const oldSubmit = ws.submitMutation;
      act(() => sampleEpoch?.("original"));
      expect(container.textContent).toBe("Old file");
      act(() => {
        if (source === "another session") {
          sampleEpoch?.("restored");
          checkpoint?.("restored", 1);
        } else ws.enterRestartRequired("Restart Junban.", true);
      });
      act(() => finishRead("Stale preview"));
      expect(container.textContent).toBe("");
      open("detail");
      expect(container.textContent).toBe("");
      const write = vi.fn();
      expect((await oldSubmit(write)).status).toBe("rejected");
      expect(write).not.toHaveBeenCalled();
      const notices = [...ws.toasts.map((toast) => toast.message), ws.restartReason ?? ""];
      expect(
        notices.filter((text) =>
          text.includes("Your data was restored; unsaved changes were cleared."),
        ),
      ).toHaveLength(1);
    },
  );

  it("keeps unfinished saves ahead of abandoned edits without retaining every visited form", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      type Draft = { text: string; saving?: boolean };
      let change!: (next: Draft | null) => void;
      function Editor({ name }: { name: string }) {
        const [draft, setDraft] = useFormDraft<Draft | null>(name, null, (d) => !!d?.saving);
        change = setDraft;
        return createElement("p", null, draft?.text);
      }
      const open = (name: string) => mount(createElement(Editor, { key: name, name }));
      open("sending");
      await act(async () => change({ text: "Still sending", saving: true }));
      for (let i = 0; i < 40; i++) {
        open(`project-${i}`);
        act(() => change({ text: `Abandoned ${i}` }));
      }
      open("project-0");
      expect(container.textContent).toBe("");
      open("project-38");
      expect(container.textContent).toBe("Abandoned 38");
      act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(container.textContent).toBe("Abandoned 38");
      open("project-39");
      expect(container.textContent).toBe("");
      open("sending");
      expect(container.textContent).toBe("Still sending");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a new save before sending rather than evicting an existing retry", async () => {
    const ws = workspace();
    await act(async () => {
      checkpoint?.("original", 0);
      connected?.();
    });
    let oldest!: string;
    let canConfirm = false;
    const send = vi.fn(async (id: string) => {
      if (!canConfirm) throw new NetworkError("Reply lost");
      return mutationWithTask(makeTask(), id);
    });
    await act(async () => {
      for (let i = 0; i < 32; i++) {
        const result = await ws().submitMutation(send, { replay: true });
        oldest ??= result.operationId;
      }
      const refused = await ws().submitMutation(send, { replay: true });
      expect(refused.status).toBe("rejected");
      expect(send).toHaveBeenCalledTimes(32);
      canConfirm = true;
      expect((await ws().retryMutation(oldest)).status).toBe("confirmed");
      expect((await ws().submitMutation(send, { replay: true })).status).toBe("confirmed");
    });
    expect(send.mock.calls[32]?.[0]).toBe(oldest);
  });

  it("keeps a pending draft with its eventual retry key when the user changes views", async () => {
    type Draft = { text: string; retry: string | null };
    let type!: (text: string) => void;
    let save!: () => Promise<void>;
    let loseReply!: () => void;
    function Composer({ view }: { view: string }) {
      const ws = useWorkspace();
      const [draft, setDraft] = useFormDraft<Draft>(view, { text: "", retry: null });
      type = (text) => setDraft({ text, retry: null });
      save = async () => {
        const outcome = await ws.submitMutation(
          () =>
            new Promise((_, reject) => {
              loseReply = () => reject(new NetworkError("Lost reply"));
            }),
          { replay: true },
        );
        if (outcome.status === "outcome-unknown")
          setDraft((prev) => ({ ...prev, retry: outcome.operationId }));
      };
      return createElement(
        "p",
        null,
        draft.text,
        draft.retry && ws.mutationOperations[draft.retry]?.canRetry ? " — Retry" : "",
      );
    }
    mount(createElement(Composer, { view: "today" }));
    await act(async () => {
      checkpoint?.("owner-a", 1);
      connected?.();
      type("Book a room");
    });
    let sent!: Promise<void>;
    await act(async () => {
      sent = save();
    });
    mount(createElement(Composer, { key: "inbox", view: "inbox" }));
    act(() => type("Keep this separate"));
    await act(async () => {
      loseReply();
      await sent;
    });
    expect(container.textContent).toBe("Keep this separate");
    mount(createElement(Composer, { view: "today" }));
    expect(container.textContent).toBe("Book a room — Retry");
  });

  it.each([true, false])(
    "accepts a matching stream confirmation once (reply already lost: %s)",
    async (lost) => {
      const ws = workspace();
      await act(async () => {
        checkpoint?.("owner-a", 1);
        connected?.();
      });
      let id!: string;
      let drop!: () => void;
      const write = vi.fn(
        (operationId: string) =>
          new Promise<MutationResponse>((_, reject) => {
            id = operationId;
            drop = () => reject(new NetworkError("Reply lost"));
          }),
      );
      let status = "";
      await act(async () => {
        void ws()
          .submitMutation(write, { replay: true, undoLabel: "Add task", successToast: "Added" })
          .then((outcome) => {
            status = outcome.status;
          });
      });
      if (lost) await act(async () => drop());
      const event = mutationWithTask(makeTask(), id, 2).event;
      await act(async () => {
        commitEvent?.({ ...event, operation_id: "someone-else" }, "owner-a");
        commitEvent?.(event, "other-epoch");
      });
      expect(ws().canUndo).toBe(false);
      await act(async () => {
        commitEvent?.(event, "owner-a");
        commitEvent?.(event, "owner-a");
      });
      if (lost) {
        expect(ws().mutationOperations[id]).toMatchObject({ status: "confirmed" });
        expect((await ws().retryMutation(id)).status).toBe("confirmed");
      } else {
        expect(status).toBe("confirmed");
        await act(async () => drop());
      }
      expect(write).toHaveBeenCalledOnce();
      expect(ws().undoStack.map((entry) => entry.operationId)).toEqual([id]);
      expect(ws().toasts.map((toast) => toast.message)).toEqual(["Added"]);
    },
  );

  it("does not offer a retry for a save sent before the stream first opened", async () => {
    const ws = workspace();
    await act(async () => checkpoint?.("owner-a", 1));
    const write = vi.fn(async () => {
      throw new NetworkError("Reply lost");
    });
    const onExpired = vi.fn();
    let id = "";
    await act(async () => {
      id = (await ws().submitMutation(write, { replay: true, onExpired })).operationId;
    });
    await act(async () => connected?.());
    expect(ws().mutationOperations[id]?.canRetry).toBe(false);
    expect((await ws().retryMutation(id)).status).toBe("outcome-unknown");
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith(id, "owner-a");
    expect(onExpired.mock.calls).toEqual([[id]]);
  });

  it("keeps an ambiguous draft through other receipts and reuses the exact key and epoch", async () => {
    const ws = workspace();
    await act(async () => {
      checkpoint?.("owner-a", 1);
      connected?.();
    });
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
        await act(async () => {
          checkpoint?.("owner-a", 1);
          connected?.();
        });
        const execute = vi.fn(async () => {
          throw new NetworkError("reply lost");
        });
        let id = "";
        const onExpired = vi.fn();
        await act(async () => {
          id = (await ws().submitMutation(execute, { replay: true, onExpired })).operationId;
        });
        await act(async () => {
          if (reason === "epoch") checkpoint?.("owner-b", 2);
          if (reason === "credential") credentialGeneration++;
          if (reason === "expiry") vi.advanceTimersByTime(5 * 60_000);
          if (reason === "restart") ws().enterRestartRequired("Restart Junban.");
          expect((await ws().retryMutation(id)).status).toBe("outcome-unknown");
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(ws().mutationOperations[id]?.canRetry).not.toBe(true);
        if (reason === "expiry" || reason === "credential") {
          expect(onExpired.mock.calls).toEqual([[id]]);
        }
        expect(ws().toasts.some((toast) => toast.kind === "success")).toBe(false);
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
    const rejected = expect(save).rejects.toThrow("Couldn’t confirm the save");
    await act(async () => ws().enterRestartRequired("Restart Junban."));
    await act(async () => {
      complete();
      await rejected;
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
        project_progress: [],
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
