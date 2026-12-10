/**
 * Task detail data hooks: comments, relations, activity.
 * Each loads lazily when a task detail panel/page is opened.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CommentDto,
  CommentListResponse,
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
  empty: () => Data;
  errorMessage: string;
}

function useDetailResource<Response, Data>(
  taskId: string | null,
  resource: DetailResource<Response, Data>,
) {
  const [state, setState] = useState<{ data: Data; loading: LoadState; error: string | null }>(
    () => ({ data: resource.empty(), loading: "idle", error: null }),
  );
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!taskId || !hasStoredToken()) return;
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: "loading", error: null }));
    try {
      const result = await resource.read(taskId);
      if (requestIdRef.current !== requestId) return;
      setState({ data: resource.select(result, taskId), loading: "ready", error: null });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState((prev) => ({
        data: prev.data,
        loading: "error",
        error: err instanceof ApiError ? err.message : resource.errorMessage,
      }));
    }
  }, [taskId, resource]);

  useEffect(() => {
    if (taskId) void load();
    else setState({ data: resource.empty(), loading: "idle", error: null });
  }, [taskId, resource, load]);

  const { data, loading, error } = state;
  return { ...data, loading, error, reload: load };
}

const commentsResource: DetailResource<CommentListResponse, { comments: CommentDto[] }> = {
  read: (taskId) => listComments(taskId),
  select: ({ comments }) => ({ comments }),
  empty: () => ({ comments: [] }),
  errorMessage: "Could not load comments.",
};

const relationsResource: DetailResource<
  RelationListResponse,
  { blocks: RelationDto[]; blockedBy: RelationDto[] }
> = {
  read: (taskId) => listRelations(taskId),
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
