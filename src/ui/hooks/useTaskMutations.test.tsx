/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "../api/client";
import type { CatalogResponse, MutationResponse } from "../api/client";
import { useTaskMutations } from "./useTaskMutations";
import { useMutations } from "./useMutations";
import { TaskInput } from "../components/TaskInput";
import { FormDraftProvider } from "../context/FormDrafts";

const runMutation = vi.fn();
const submitMutation = vi.fn();
const retryMutation = vi.fn();
const forgetMutation = vi.fn();
const captureTaskApi = vi.fn();
const uncompleteTaskApi = vi.fn();
const showToast = vi.fn();

let catalogState: CatalogResponse | null = null;
let live: ReturnType<typeof useMutations> | null = null;

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    runMutation: (...args: unknown[]) => runMutation(...args),
    submitMutation: (...args: unknown[]) => submitMutation(...args),
    retryMutation: (...args: unknown[]) => retryMutation(...args),
    forgetMutation: (...args: unknown[]) => forgetMutation(...args),
    getMutationScope: () => "live-workspace",
    catalog: catalogState,
    showToast: (...args: unknown[]) => showToast(...args),
    ...(live && {
      submitMutation: live.run,
      retryMutation: live.retry,
      forgetMutation: live.forget,
      getMutationScope: live.getScope,
      mutationOperations: live.operations,
    }),
  }),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    parseQuickEntry: async () => ({ title: "Buy milk", someday: false, tag_names: [] }),
    captureTask: (...args: unknown[]) => captureTaskApi(...args),
    uncompleteTask: (...args: unknown[]) => uncompleteTaskApi(...args),
  };
});

function makeCatalog(partial: Partial<CatalogResponse> = {}): CatalogResponse {
  return {
    revision: 1,
    projects: [],
    project_progress: [],
    sections: [],
    tags: [],
    templates: [],
    saved_filters: [],
    ...partial,
  };
}

function taskMutation(): MutationResponse {
  return {
    event: {
      operation_id: "op-task",
      revision: 3,
      occurred_at: "2026-07-28T00:00:00Z",
      event_type: "task.created",
      affected: { task_ids: ["task-1"] },
      resync: { tasks: false, catalog: false, settings: false },
      snapshot: {
        resource_type: "task",
        task: {
          id: "task-1",
          title: "Buy milk",
          description: "",
          status: "pending",
          someday: false,
          tag_ids: [],
          sort_order: 0,
          revision: 3,
          created_at: "2026-07-28T00:00:00Z",
          updated_at: "2026-07-28T00:00:00Z",
        },
      },
    },
  };
}

describe("useTaskMutations", () => {
  let container: HTMLDivElement;
  let root: Root;
  let api: ReturnType<typeof useTaskMutations>;

  beforeEach(() => {
    live = null;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    runMutation.mockReset();
    let sequence = 0;
    submitMutation
      .mockReset()
      .mockImplementation(
        async (execute: (operationId: string, epoch: string) => Promise<MutationResponse>) => {
          const operationId = `operation-${++sequence}`;
          try {
            return {
              status: "confirmed",
              operationId,
              receipt: await execute(operationId, "epoch-1"),
            };
          } catch (error) {
            if (error instanceof NetworkError) {
              retryMutation.mockImplementationOnce(async (id: string) => {
                expect(id).toBe(operationId);
                return {
                  status: "confirmed",
                  operationId,
                  receipt: await execute(operationId, "epoch-1"),
                };
              });
              return { status: "outcome-unknown", operationId };
            }
            return { status: "rejected", operationId, error };
          }
        },
      );
    retryMutation.mockReset();
    forgetMutation.mockReset();
    captureTaskApi.mockReset();
    uncompleteTaskApi.mockReset();
    captureTaskApi.mockImplementation(async (_: unknown, operationId: string) => {
      const result = taskMutation();
      result.event.operation_id = operationId;
      return result;
    });
    showToast.mockReset();
    catalogState = makeCatalog();
    api = undefined as unknown as ReturnType<typeof useTaskMutations>;

    function Probe() {
      api = useTaskMutations();
      return null;
    }
    act(() => {
      root.render(createElement(Probe));
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it.each([true, false])(
    "does not offer to add a confirmed task again after leaving Inbox beyond the retry window (replay available: %s)",
    async (streamOpened) => {
      vi.useFakeTimers();
      try {
        function InboxRoute({ open }: { open: boolean }) {
          live = useMutations(() => ({
            credential: 1,
            epoch: "epoch-1",
            accepting: true,
            streamOpened,
          }));
          return (
            <FormDraftProvider>
              {open && <TaskInput origin={{ name: "inbox" }} />}
            </FormDraftProvider>
          );
        }
        captureTaskApi.mockRejectedValueOnce(new NetworkError("Lost reply"));
        act(() => root.render(<InboxRoute open />));
        const field = () => container.querySelector("input")!;
        const submit = () =>
          container
            .querySelector("form")!
            .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            field(),
            "Buy milk",
          );
          field().dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => {
          submit();
        });
        expect(field().readOnly).toBe(streamOpened);
        expect(field().value).toBe("Buy milk");
        await act(async () => vi.advanceTimersByTimeAsync(4 * 60_000));
        const id = captureTaskApi.mock.calls[0]![1];
        act(() => root.render(<InboxRoute open={false} />));
        act(() => live!.acceptCommit({ ...taskMutation().event, operation_id: id }, "epoch-1"));
        await act(async () => vi.advanceTimersByTimeAsync(60_000 + 1));
        act(() => root.render(<InboxRoute open />));
        expect(field().value).toBe("");
        expect(container.textContent).not.toContain("Check your list");
        await act(async () => {
          submit();
        });
        expect(captureTaskApi).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("reports source-only recurrence reversal without claiming an exact undo", async () => {
    runMutation.mockImplementation(async (execute: (opId: string) => Promise<MutationResponse>) =>
      execute("op-uncomplete"),
    );
    uncompleteTaskApi.mockResolvedValue({
      ...taskMutation(),
      uncomplete_outcome: "source_only",
    } satisfies MutationResponse);

    await act(async () => {
      await api.uncompleteTask("task-1");
    });

    expect(showToast).toHaveBeenCalledWith("info", "Task reopened. Recurring changes were kept.");
  });

  it("retries a lost capture reply with the same key and text, never as a second save", async () => {
    captureTaskApi.mockRejectedValueOnce(new NetworkError("reply lost"));
    const request = { input: "Pick up keys #errands", expected_as_of_date: "2026-07-28" };
    const capture = api.prepareCapture(request, { name: "inbox" }, "2026-07-28");
    expect(await capture.save()).toEqual({ status: "unconfirmed", operationId: "operation-1" });
    expect(await capture.save()).toEqual({ status: "confirmed" });
    expect(captureTaskApi.mock.calls).toEqual([
      [request, "operation-1", "epoch-1"],
      [request, "operation-1", "epoch-1"],
    ]);
    expect(submitMutation).toHaveBeenCalledTimes(1);
  });
});
