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

export interface CommentsState {
  comments: CommentDto[];
  loading: LoadState;
  error: string | null;
}

export function useComments(taskId: string | null) {
  const [state, setState] = useState<CommentsState>({
    comments: [],
    loading: "idle",
    error: null,
  });
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!taskId || !hasStoredToken()) return;
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: "loading", error: null }));
    try {
      const result: CommentListResponse = await listComments(taskId);
      if (requestIdRef.current !== requestId) return;
      setState({ comments: result.comments, loading: "ready", error: null });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState((prev) => ({
        comments: prev.comments,
        loading: "error",
        error: err instanceof ApiError ? err.message : "Could not load comments.",
      }));
    }
  }, [taskId]);

  useEffect(() => {
    if (taskId) void load();
    else setState({ comments: [], loading: "idle", error: null });
  }, [taskId, load]);

  return { ...state, reload: load };
}

export interface RelationsState {
  blocks: RelationDto[];
  blockedBy: RelationDto[];
  loading: LoadState;
  error: string | null;
}

export function useRelations(taskId: string | null) {
  const [state, setState] = useState<RelationsState>({
    blocks: [],
    blockedBy: [],
    loading: "idle",
    error: null,
  });
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!taskId || !hasStoredToken()) return;
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: "loading", error: null }));
    try {
      const result: RelationListResponse = await listRelations(taskId);
      if (requestIdRef.current !== requestId) return;
      setState({
        blocks: result.relations.filter((r) => r.from_task_id === taskId),
        blockedBy: result.relations.filter((r) => r.to_task_id === taskId),
        loading: "ready",
        error: null,
      });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState((prev) => ({
        blocks: prev.blocks,
        blockedBy: prev.blockedBy,
        loading: "error",
        error: err instanceof ApiError ? err.message : "Could not load relations.",
      }));
    }
  }, [taskId]);

  useEffect(() => {
    if (taskId) void load();
    else setState({ blocks: [], blockedBy: [], loading: "idle", error: null });
  }, [taskId, load]);

  return { ...state, reload: load };
}

export interface ActivityState {
  activity: TaskActivityDto[];
  loading: LoadState;
  error: string | null;
}

export function useTaskActivity(taskId: string | null) {
  const [state, setState] = useState<ActivityState>({
    activity: [],
    loading: "idle",
    error: null,
  });
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!taskId || !hasStoredToken()) return;
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: "loading", error: null }));
    try {
      const result: TaskActivityResponse = await listTaskActivity(taskId);
      if (requestIdRef.current !== requestId) return;
      setState({ activity: result.activity, loading: "ready", error: null });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState((prev) => ({
        activity: prev.activity,
        loading: "error",
        error: err instanceof ApiError ? err.message : "Could not load activity.",
      }));
    }
  }, [taskId]);

  useEffect(() => {
    if (taskId) void load();
    else setState({ activity: [], loading: "idle", error: null });
  }, [taskId, load]);

  return { ...state, reload: load };
}
