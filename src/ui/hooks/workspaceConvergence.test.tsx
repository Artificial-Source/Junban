import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type {
  CommittedEventDto,
  SseEvent,
  TaskDto,
  TaskListParams,
  TaskListResponse,
} from "../api/client";
import { NetworkError } from "../api/client";
import { isOutcomeUnknown } from "./useMutations";
import { WorkspaceProvider, useWorkspace } from "../context/WorkspaceContext";
import { RefreshCoalescer } from "./liveQuery";
import { useTaskQuery } from "./useTaskQuery";
import { useViewTasks } from "./useViewTasks";

const api = vi.hoisted(() => ({
  listTasks: vi.fn<(params: TaskListParams) => Promise<TaskListResponse>>(),
  listen: vi.fn(),
  getCatalog: vi.fn(),
  getSettings: vi.fn(),
}));
vi.mock("../api/client", async (load) => ({
  ...(await load<typeof import("../api/client")>()),
  listTasks: api.listTasks,
  subscribeToEvents: api.listen,
  getCatalog: api.getCatalog,
  getSettings: api.getSettings,
  hasStoredToken: () => true,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  vi.resetAllMocks();
});

function rows(title: string, revision: number, cursor: string | null = null): TaskListResponse {
  const task: TaskDto = {
    id: title,
    title,
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
  };
  return { tasks: [task], revision, as_of_date: "2026-07-23", next_cursor: cursor };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (value: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("a delayed prior project read and page cannot replace the new project", async () => {
  const lateRead = deferred<TaskListResponse>();
  const latePage = deferred<TaskListResponse>();
  let initializesA = true;
  api.listTasks.mockImplementation((params) => {
    if (params.project_id === "b") return Promise.resolve(rows("Project B", 5));
    if (params.cursor) return latePage.promise;
    if (!initializesA) return lateRead.promise;
    initializesA = false;
    return Promise.resolve(rows("Project A", 5, "next"));
  });
  let query!: ReturnType<typeof useTaskQuery>;
  function Harness({ id }: { id: string }) {
    query = useTaskQuery({ view: "project", project_id: id });
    return query.tasks.map((task) => task.title).join(",");
  }
  root = createRoot(host);
  await act(async () => root?.render(createElement(Harness, { id: "a" })));
  expect(host.textContent).toBe("Project A");
  await act(async () => {
    void query.loadMore();
    query.reload();
  });
  await act(async () => root?.render(createElement(Harness, { id: "b" })));
  expect(host.textContent).toBe("Project B");
  await act(async () => {
    lateRead.resolve(rows("Old project A", 50));
    latePage.reject(new Error("Old page failed"));
  });
  expect(host.textContent).toBe("Project B");
  expect(query.error).toBeNull();
});

it("an epoch reset accepts a lower revision and fences reads started in the previous epoch", async () => {
  const oldRead = deferred<TaskListResponse>();
  api.listTasks.mockResolvedValueOnce(rows("Before restore", 50));
  api.listTasks.mockReturnValueOnce(oldRead.promise);
  api.listTasks.mockResolvedValueOnce(rows("After restore", 3));
  let query!: ReturnType<typeof useTaskQuery>;
  function Harness() {
    query = useTaskQuery();
    return query.tasks.map((task) => task.title).join(",");
  }
  root = createRoot(host);
  await act(async () => root?.render(createElement(Harness)));
  await act(async () => query.reload());
  await act(async () => query.requestResync(true));
  expect(host.textContent).toBe("After restore");
  await act(async () => oldRead.resolve(rows("Late old epoch", 51)));
  expect(host.textContent).toBe("After restore");
});

it("runs the newest trailing refresh even if the first snapshot read fails", async () => {
  const current = deferred<void>();
  const coalescer = new RefreshCoalescer();
  const obsolete = vi.fn(async () => undefined);
  const newest = vi.fn(async () => undefined);
  const first = coalescer.run(() => current.promise);
  void coalescer.run(obsolete);
  const trailing = coalescer.run(newest);
  current.reject(new Error("Old read failed"));
  await Promise.all([first, trailing]);
  expect(obsolete).not.toHaveBeenCalled();
  expect(newest).toHaveBeenCalledTimes(1);
});

it("runs one trailing refresh after a burst", async () => {
  const coalescer = new RefreshCoalescer();
  const first = deferred<void>();
  const firstRun = coalescer.run(() => first.promise);
  const refresh = vi.fn(async () => undefined);
  const secondRun = coalescer.run(refresh);
  const thirdRun = coalescer.run(refresh);
  expect(refresh).not.toHaveBeenCalled();

  first.resolve();
  await Promise.all([firstRun, secondRun, thirdRun]);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(coalescer.isInFlight).toBe(false);
});

it("marks retryable network failures, but not cancellation, as outcome-unknown", () => {
  expect(isOutcomeUnknown(new NetworkError("boom", true))).toBe(true);
  expect(isOutcomeUnknown(new NetworkError("aborted", false, true))).toBe(false);
  expect(isOutcomeUnknown(new Error("nope"))).toBe(false);
});

it("a local revision 12 receipt does not skip remote revision 11 and retries leave one subscription", async () => {
  const local = rows("Local", 10);
  const remote = rows("Remote", 10);
  local.tasks.push(remote.tasks[0]!);
  api.listTasks.mockResolvedValue(local);
  api.getCatalog.mockResolvedValue({
    projects: [],
    sections: [],
    tags: [],
    templates: [],
    saved_filters: [],
    revision: 10,
  });
  api.getSettings.mockResolvedValue({
    appearance: {
      theme: "light",
      accent: "#3366ff",
      density: "default",
      font_size: "medium",
      font_family: "system",
      reduced_motion: false,
    },
    date_time: { date_format: "iso", time_format: "h24" },
  });
  let receive!: (event: SseEvent) => Promise<void>;
  let checkpoint!: (epoch: string, revision: number) => void;
  let connected!: () => void;
  let subscriptions = 0;
  api.listen.mockImplementation(
    (onEvent, _onReconnect, _onTerminal, _since, _onResync, options) => {
      receive = onEvent;
      checkpoint = options.onCheckpoint;
      connected = options.onConnected;
      subscriptions += 1;
      return () => {
        subscriptions -= 1;
      };
    },
  );
  let workspace!: ReturnType<typeof useWorkspace>;
  function Harness() {
    workspace = useWorkspace();
    const query = useViewTasks({ status: "pending" });
    return `${workspace.revision}|${query.tasks.map(({ title, dread }) => `${title}:${dread ?? 0}`).join(",")}`;
  }
  function change(task: TaskDto, revision: number, dread: number): CommittedEventDto {
    return {
      event_type: "task.updated",
      operation_id: `op-${revision}`,
      revision,
      occurred_at: task.updated_at,
      affected: { task_ids: [task.id] },
      resync: { tasks: false, catalog: false, settings: false },
      primary: { resource_type: "task", id: task.id },
      snapshot: { resource_type: "task", task: { ...task, revision, dread } },
    };
  }
  root = createRoot(host);
  await act(async () =>
    root?.render(createElement(WorkspaceProvider, { children: createElement(Harness) })),
  );
  await act(async () => checkpoint("epoch-a", 10));
  const localEvent = change(local.tasks[0]!, 12, 3);
  await act(async () => {
    await workspace.runMutation(async (operationId) => {
      localEvent.operation_id = operationId;
      return { event: localEvent };
    });
  });
  expect(workspace.revision).toBe(10);
  const remoteEvent = change(remote.tasks[0]!, 11, 2);
  await act(async () => {
    await receive({ event: "revision", id: "11", data: remoteEvent });
    checkpoint("epoch-a", 11);
    await receive({ event: "revision", id: "12", data: localEvent });
    checkpoint("epoch-a", 12);
  });
  expect(host.textContent).toBe("12|Local:3,Remote:2");
  await act(async () => {
    workspace.retrySync();
  });
  await act(async () => connected());
  await act(async () => {
    workspace.retrySync();
    workspace.retrySync();
  });
  expect(subscriptions).toBe(1);
  expect(api.listen).toHaveBeenCalledTimes(3);
});
