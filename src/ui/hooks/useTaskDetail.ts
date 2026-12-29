/**
 * Task detail data hooks: comments, relations, activity.
 * Each loads lazily when a task detail panel/page is opened.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CommentDto,
  CommentListResponse,
  CommittedEventDto,
  RelationListResponse,
  TaskActivityResponse,
  TaskActivityDto,
  RelationDto,
  TaskDto,
} from "../api/client";
import {
  listComments,
  getTask,
  listRelations,
  listTaskActivity,
  ApiError,
  hasStoredToken,
} from "../api/client";
import { detailRefreshFromEvent } from "../app/detailRefresh";
import { useWorkspace } from "../context/WorkspaceContext";

type LoadState = "idle" | "loading" | "ready" | "error";

type TaskRecord = {
  task: TaskDto | null;
  authorityEpoch: number;
  loading: boolean;
  error: string | null;
};

/** Keep the current editor mounted while an authoritative read is in flight. */
export function useTaskRecord(taskId: string | null) {
  const { registerTaskEventHandler, registerTaskResyncHandler } = useWorkspace();
  const scope = useMemo(
    () => ({
      taskId,
      version: 0,
      request: null as AbortController | null,
      record: {
        task: null,
        authorityEpoch: 0,
        loading: Boolean(taskId),
        error: null,
      } as TaskRecord,
    }),
    [taskId],
  );
  const active = useRef(scope);
  active.current = scope;
  const [visible, setVisible] = useState(() => ({ scope, record: scope.record }));

  const publish = useCallback(
    (record: TaskRecord) => {
      scope.record = record;
      if (active.current === scope) setVisible({ scope, record });
    },
    [scope],
  );

  const reload = useCallback(
    async (resetEpoch = false) => {
      if (!scope.taskId || active.current !== scope) return;
      const version = ++scope.version;
      scope.request?.abort();
      const controller = new AbortController();
      scope.request = controller;
      const current = () => active.current === scope && version === scope.version;
      publish({ ...scope.record, loading: true, error: null });
      try {
        const task = await getTask(scope.taskId, controller.signal);
        if (!current()) return;
        const previous = scope.record.task;
        publish({
          task: resetEpoch || !previous || task.revision >= previous.revision ? task : previous,
          authorityEpoch: scope.record.authorityEpoch + Number(resetEpoch),
          loading: false,
          error: null,
        });
      } catch (error) {
        if (!current()) return;
        if (error instanceof ApiError && error.status === 404) {
          publish({ ...scope.record, task: null, loading: false, error: "Task not found." });
          return;
        }
        publish({ ...scope.record, loading: false, error: "Could not load the task." });
        throw error;
      }
    },
    [publish, scope],
  );

  useLayoutEffect(() => {
    if (!taskId) return;
    void reload().catch(() => undefined);
    const unregisterEvent = registerTaskEventHandler((event) => {
      const change = detailRefreshFromEvent(taskId, event);
      if (change.kind === "refetch") return reload();
      if (change.kind === "snapshot" && (scope.record.task?.revision ?? -1) >= change.task.revision)
        return;
      if (change.kind === "snapshot" || change.kind === "close") {
        scope.version += 1;
        scope.request?.abort();
        publish(
          change.kind === "snapshot"
            ? { ...scope.record, task: change.task, loading: false, error: null }
            : { ...scope.record, task: null, loading: false, error: "Task not found." },
        );
      }
    });
    const unregisterResync = registerTaskResyncHandler(reload);
    return () => {
      scope.version += 1;
      scope.request?.abort();
      unregisterEvent();
      unregisterResync();
    };
  }, [publish, registerTaskEventHandler, registerTaskResyncHandler, reload, scope, taskId]);

  return {
    ...(visible.scope === scope ? visible.record : scope.record),
    retry: () => {
      void reload().catch(() => undefined);
    },
  };
}

interface DetailResource<Response, Data> {
  read: (taskId: string) => Promise<Response>;
  select: (response: Response, taskId: string) => Data;
  changedBy?: (event: CommittedEventDto, taskId: string) => boolean;
  empty: () => Data;
  errorMessage: string;
}

function useDetailResource<Response, Data>(
  taskId: string | null,
  resource: DetailResource<Response, Data>,
) {
  const { registerTaskEventHandler, registerTaskResyncHandler } = useWorkspace();
  const [state, setState] = useState<{ data: Data; loading: LoadState; error: string | null }>(
    () => ({ data: resource.empty(), loading: "idle", error: null }),
  );
  const active = useRef<{ taskId: string; request: number } | null>(null);

  const load = useCallback(
    async (background = false) => {
      const scope = active.current;
      if (!taskId || scope?.taskId !== taskId || !hasStoredToken()) return;
      const request = ++scope.request;
      const current = () => active.current === scope && scope.request === request;
      // Keep active editors mounted while catching up with another client.
      if (!background) setState((prev) => ({ ...prev, loading: "loading", error: null }));
      try {
        const result = await resource.read(taskId);
        if (!current()) return;
        setState({ data: resource.select(result, taskId), loading: "ready", error: null });
      } catch (err) {
        if (!current()) return;
        setState((prev) => ({
          data: prev.data,
          loading: "error",
          error: err instanceof ApiError ? err.message : resource.errorMessage,
        }));
        // Retry transient reads at the same stream checkpoint. A later deletion
        // can already have removed the task by the time we process this event.
        if (background && !(err instanceof ApiError && err.status === 404)) throw err;
      }
    },
    [taskId, resource],
  );

  useLayoutEffect(() => {
    if (!taskId) {
      setState({ data: resource.empty(), loading: "idle", error: null });
      return;
    }
    active.current = { taskId, request: 0 };
    void load();
    const { changedBy } = resource;
    const unregisterEvent =
      changedBy &&
      registerTaskEventHandler((event, provisional) => {
        if (!provisional && changedBy(event, taskId)) {
          return load(true);
        }
      });
    const unregisterResync = registerTaskResyncHandler((resetEpoch) => {
      if (resetEpoch) setState({ data: resource.empty(), loading: "loading", error: null });
      return load(true);
    });
    return () => {
      active.current = null;
      unregisterEvent?.();
      unregisterResync();
    };
  }, [taskId, resource, load, registerTaskEventHandler, registerTaskResyncHandler]);

  const { data, loading, error } = state;
  const reload = useCallback(() => load(), [load]);
  return { ...data, loading, error, reload };
}

const commentsResource: DetailResource<CommentListResponse, { comments: CommentDto[] }> = {
  read: (taskId) => listComments(taskId),
  changedBy: ({ affected }, taskId) =>
    Boolean(affected.comment_ids?.length && affected.task_ids?.includes(taskId)),
  select: ({ comments }) => ({ comments }),
  empty: () => ({ comments: [] }),
  errorMessage: "Could not load comments.",
};

const relationsResource: DetailResource<
  RelationListResponse,
  { blocks: RelationDto[]; blockedBy: RelationDto[] }
> = {
  read: (taskId) => listRelations(taskId),
  changedBy: ({ event_type: type, affected, resync }, taskId) => {
    if (type === "relation.added" || type === "relation.removed") {
      return affected.task_ids?.includes(taskId) ?? false;
    }
    // Cascades name only deleted/restored tasks. The surviving endpoint is
    // unknown, and a bulk event does not distinguish deletion from other edits.
    return (
      resync.tasks &&
      (type === "task.deleted" || type === "task.bulk" || type === "operation.undone")
    );
  },
  select: ({ relations }, taskId) => ({
    blocks: relations.filter((r) => r.from_task_id === taskId),
    blockedBy: relations.filter((r) => r.to_task_id === taskId),
  }),
  empty: () => ({ blocks: [], blockedBy: [] }),
  errorMessage: "Could not load relations.",
};

const activityResource: DetailResource<TaskActivityResponse, { activity: TaskActivityDto[] }> = {
  read: (taskId) => listTaskActivity(taskId),
  select: ({ activity }) => ({ activity }),
  empty: () => ({ activity: [] }),
  errorMessage: "Could not load activity.",
};

export function useComments(taskId: string | null) {
  return useDetailResource(taskId, commentsResource);
}

export function useRelations(taskId: string | null) {
  return useDetailResource(taskId, relationsResource);
}

export function useTaskActivity(taskId: string | null) {
  return useDetailResource(taskId, activityResource);
}
