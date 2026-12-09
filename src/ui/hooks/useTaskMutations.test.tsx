/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client";
import type { CatalogResponse, MutationResponse, QuickEntryDto, TagDto } from "../api/client";
import { useTaskMutations } from "./useTaskMutations";
import { useMutations } from "./useMutations";
import { TaskInput } from "../components/TaskInput";
import { FormDraftProvider } from "../context/FormDrafts";

const runMutation = vi.fn();
const submitMutation = vi.fn();
const retryMutation = vi.fn();
const forgetMutation = vi.fn();
const refreshCatalog = vi.fn();
const createTaskApi = vi.fn();
const createTagApi = vi.fn();
const getCatalog = vi.fn();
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
    refreshCatalog: () => refreshCatalog(),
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
    parseQuickEntry: async () => quickEntry(),
    createTask: (...args: unknown[]) => createTaskApi(...args),
    createTag: (...args: unknown[]) => createTagApi(...args),
    getCatalog: (...args: unknown[]) => getCatalog(...args),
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

function makeTag(id: string, name: string): TagDto {
  return {
    id,
    name,
    color: "#8a2be2",
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
  };
}

function makeProject(id: string, name: string) {
  return {
    id,
    name,
    color: "#000000",
    favorite: false,
    archived: false,
    sort_order: 0,
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
    view: "list" as const,
  };
}

function quickEntry(partial: Partial<QuickEntryDto> = {}): QuickEntryDto {
  return {
    title: "Buy milk",
    someday: false,
    tag_names: [],
    ...partial,
  };
}

function tagMutation(tag: TagDto): MutationResponse {
  return {
    event: {
      operation_id: "op-tag",
      revision: 2,
      occurred_at: "2026-07-28T00:00:00Z",
      event_type: "tag.created",
      affected: { tag_ids: [tag.id] },
      resync: { tasks: false, catalog: false, settings: false },
      snapshot: { resource_type: "tag", tag },
    },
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
    refreshCatalog.mockReset();
    createTaskApi.mockReset();
    createTagApi.mockReset();
    getCatalog.mockReset();
    uncompleteTaskApi.mockReset();
    createTaskApi.mockImplementation(async (_: unknown, operationId: string) => {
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
        createTaskApi.mockRejectedValueOnce(new NetworkError("Lost reply"));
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
        const id = createTaskApi.mock.calls[0]![1];
        act(() => root.render(<InboxRoute open={false} />));
        act(() => live!.acceptCommit({ ...taskMutation().event, operation_id: id }, "epoch-1"));
        await act(async () => vi.advanceTimersByTimeAsync(60_000 + 1));
        act(() => root.render(<InboxRoute open />));
        expect(field().value).toBe("");
        expect(container.textContent).not.toContain("Check your list");
        await act(async () => {
          submit();
        });
        expect(createTaskApi).toHaveBeenCalledTimes(1);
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

  it("includes resolved existing tag and project IDs and preserves scalars", async () => {
    catalogState = makeCatalog({
      tags: [makeTag("tag-1", "Groceries")],
      projects: [makeProject("proj-1", "Home")],
    });
    // Remount so the hook sees the updated catalog closure.
    act(() => {
      root.render(
        createElement(() => {
          api = useTaskMutations();
          return null;
        }),
      );
    });

    await act(async () => {
      const outcome = await api
        .prepareCapture(
          quickEntry({
            title: "Buy milk",
            priority: 2,
            due_date: "2026-07-29",
            someday: false,
            estimated_minutes: 15,
            dread: 3,
            recurrence_rule: "weekly",
            tag_names: ["groceries"],
            project_name: "home",
          }),
          { description: "from-view" },
          null,
          null,
        )
        .save();
      expect(outcome.status).toBe("confirmed");
    });

    expect(createTagApi).not.toHaveBeenCalled();
    expect(createTaskApi).toHaveBeenCalledTimes(1);
    const [body] = createTaskApi.mock.calls[0] as [Record<string, unknown>, string];
    expect(body).toMatchObject({
      title: "Buy milk",
      priority: 2,
      due_date: "2026-07-29",
      estimated_minutes: 15,
      dread: 3,
      recurrence_rule: "weekly",
      description: "from-view",
      tag_ids: ["tag-1"],
      project_id: "proj-1",
    });
  });

  it("creates a missing tag through the catalog mutation API then uses its ID", async () => {
    catalogState = makeCatalog({ tags: [] });
    act(() => {
      root.render(
        createElement(() => {
          api = useTaskMutations();
          return null;
        }),
      );
    });
    const created = makeTag("tag-new", "errands");

    createTagApi.mockImplementation(async (_: unknown, operationId: string) => {
      const result = tagMutation(created);
      result.event.operation_id = operationId;
      return result;
    });

    await act(async () => {
      await api.prepareCapture(quickEntry({ tag_names: ["errands"] }), {}, null, null).save();
    });

    expect(createTagApi).toHaveBeenCalledWith(
      { name: "errands", color: "#8a2be2" },
      "operation-1",
      "epoch-1",
    );
    const [body] = createTaskApi.mock.calls[0] as [Record<string, unknown>, string];
    expect(body.tag_ids).toEqual(["tag-new"]);
  });

  it("re-resolves after a failed concurrent tag create instead of inventing a duplicate", async () => {
    catalogState = makeCatalog({ tags: [] });
    act(() => {
      root.render(
        createElement(() => {
          api = useTaskMutations();
          return null;
        }),
      );
    });
    const raced = makeTag("tag-raced", "shared");

    createTagApi.mockRejectedValueOnce(
      new ApiError("tag already exists", {
        status: 409,
        code: "conflict",
        retryable: false,
        requestId: "test",
      }),
    );
    getCatalog.mockResolvedValue(makeCatalog({ tags: [raced], revision: 9 }));

    await act(async () => {
      await api.prepareCapture(quickEntry({ tag_names: ["shared"] }), {}, null, null).save();
    });

    expect(createTagApi).toHaveBeenCalledTimes(1);
    expect(getCatalog).toHaveBeenCalled();
    expect(refreshCatalog).toHaveBeenCalled();
    const [body] = createTaskApi.mock.calls[0] as [Record<string, unknown>, string];
    expect(body.tag_ids).toEqual(["tag-raced"]);
  });

  it("rejects unknown or ambiguous projects without creating a task", async () => {
    catalogState = makeCatalog({
      projects: [makeProject("p1", "Work"), makeProject("p2", "work")],
    });
    act(() => {
      root.render(
        createElement(() => {
          api = useTaskMutations();
          return null;
        }),
      );
    });

    const ambiguous = await api
      .prepareCapture(quickEntry({ project_name: "Work" }), {}, null, null)
      .save();
    expect(ambiguous).toMatchObject({
      status: "rejected",
      error: expect.objectContaining({ message: expect.stringMatching(/Ambiguous project/) }),
    });
    expect(createTaskApi).not.toHaveBeenCalled();

    catalogState = makeCatalog({ projects: [] });
    act(() => {
      root.render(
        createElement(() => {
          api = useTaskMutations();
          return null;
        }),
      );
    });
    const missing = await api
      .prepareCapture(quickEntry({ project_name: "Missing" }), {}, null, null)
      .save();
    expect(missing).toMatchObject({
      status: "rejected",
      error: expect.objectContaining({ message: expect.stringMatching(/Unknown project/) }),
    });
    expect(createTaskApi).not.toHaveBeenCalled();
  });

  it("uses the same tag key and frozen task body after reply loss", async () => {
    createTagApi.mockRejectedValueOnce(new NetworkError("tag response lost"));
    createTagApi.mockImplementation(async (_: unknown, operationId: string) => {
      const result = tagMutation(makeTag("tag-1", "errands"));
      result.event.operation_id = operationId;
      return result;
    });
    createTaskApi.mockRejectedValueOnce(new NetworkError("task response lost"));
    const frozen = api.prepareCapture(
      quickEntry({ tag_names: ["errands"] }),
      {},
      { name: "inbox" },
      null,
    );
    expect(await frozen.save()).toEqual({ status: "unconfirmed", operationId: "operation-1" });
    expect(createTaskApi).not.toHaveBeenCalled();
    expect(await frozen.save()).toEqual({ status: "unconfirmed", operationId: "operation-2" });
    expect(await frozen.save()).toEqual({ status: "confirmed" });
    expect(createTagApi.mock.calls[0]).toEqual(createTagApi.mock.calls[1]);
    expect(createTaskApi.mock.calls[0]).toEqual(createTaskApi.mock.calls[1]);
    expect(createTaskApi.mock.calls[0]?.[0]).toMatchObject({ tag_ids: ["tag-1"] });
    expect(submitMutation).toHaveBeenCalledTimes(2);
  });
});
