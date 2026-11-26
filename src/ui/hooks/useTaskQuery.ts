/**
 * View-scoped task query with keyset pagination and monotonic SSE convergence.
 * Never fetches the full task table — pages are capped at 100.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommittedEventDto, TaskDto, TaskListParams } from "../api/client";
import {
  ApiError,
  TASK_PAGE_LIMIT,
  hasStoredToken,
  listTasks,
  shouldPatchTaskFromEvent,
  taskFromCommittedEvent,
} from "../api/client";
import { nextStateFromRevisionSnapshot, RefreshCoalescer, stableQueryKey } from "./liveQuery";

export type { TaskDto, TaskListParams };

export interface TaskQueryState {
  tasks: TaskDto[];
  revision: number;
  asOfDate: string | null;
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

export function formatQueryError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "An unexpected error occurred";
}

/**
 * Choose whether an authoritative list snapshot may replace local state.
 * Equal revisions are allowed so a snapshot can confirm a mutation at the same head.
 */
export function nextStateFromListSnapshot(
  currentRevision: number,
  snapshot: { revision: number; tasks: TaskDto[]; as_of_date: string; next_cursor?: string | null },
): {
  revision: number;
  tasks: TaskDto[];
  as_of_date: string;
  next_cursor: string | null;
} | null {
  const next = nextStateFromRevisionSnapshot(currentRevision, {
    revision: snapshot.revision,
    value: snapshot,
  });
  if (!next) return null;
  return {
    revision: next.value.revision,
    tasks: next.value.tasks,
    as_of_date: next.value.as_of_date,
    next_cursor: next.value.next_cursor ?? null,
  };
}

/** Insert or replace a task by id so duplicate create/update deliveries stay idempotent. */
export function upsertTaskById(tasks: TaskDto[], task: TaskDto): TaskDto[] {
  const index = tasks.findIndex((candidate) => candidate.id === task.id);
  if (index === -1) {
    return [...tasks, task];
  }
  if (tasks[index] === task) {
    return tasks;
  }
  const next = tasks.slice();
  next[index] = task;
  return next;
}

/** Remove a task by id; no-op when the id is already absent. */
export function removeTaskById(tasks: TaskDto[], taskId: string): TaskDto[] {
  const next = tasks.filter((task) => task.id !== taskId);
  return next.length === tasks.length ? tasks : next;
}

export function removeTasksByIds(tasks: TaskDto[], taskIds: string[] | undefined): TaskDto[] {
  if (!taskIds || taskIds.length === 0) return tasks;
  const drop = new Set(taskIds);
  const next = tasks.filter((task) => !drop.has(task.id));
  return next.length === tasks.length ? tasks : next;
}

function sameTagIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const ids = new Set(left);
  if (ids.size !== right.length) return false;
  return right.every((id) => ids.has(id));
}

/**
 * Fields that can change whether a task belongs in a view/filter query.
 * When any of these differ we refuse a blind upsert and ask for one coalesced refresh
 * instead of re-implementing server query semantics in the client.
 */
export function viewMembershipFieldsChanged(previous: TaskDto, next: TaskDto): boolean {
  return (
    // Title/description participate in free-text search; sort_order owns the
    // default list position. Refresh rather than retaining a stale query row.
    previous.title !== next.title ||
    previous.description !== next.description ||
    previous.sort_order !== next.sort_order ||
    previous.status !== next.status ||
    previous.project_id !== next.project_id ||
    previous.section_id !== next.section_id ||
    previous.parent_id !== next.parent_id ||
    previous.someday !== next.someday ||
    previous.due_date !== next.due_date ||
    previous.completed_at !== next.completed_at ||
    previous.priority !== next.priority ||
    !sameTagIds(previous.tag_ids, next.tag_ids)
  );
}

function normalizeParams(params: TaskListParams | undefined): TaskListParams {
  return {
    ...params,
    limit: Math.min(params?.limit ?? TASK_PAGE_LIMIT, TASK_PAGE_LIMIT),
  };
}

export function applyTaskEventToList(
  tasks: TaskDto[],
  revision: number,
  event: CommittedEventDto,
): { tasks: TaskDto[]; revision: number; needsRefresh: boolean } {
  if (event.revision < revision) {
    return { tasks, revision, needsRefresh: false };
  }

  if (event.event_type === "task.deleted") {
    return {
      tasks: removeTasksByIds(tasks, event.affected.task_ids),
      revision: event.revision,
      needsRefresh: event.resync.tasks,
    };
  }

  if (event.resync.tasks) {
    return { tasks, revision, needsRefresh: true };
  }

  if (!shouldPatchTaskFromEvent(event)) {
    return {
      tasks,
      revision: Math.max(revision, event.revision),
      needsRefresh: false,
    };
  }

  const task = taskFromCommittedEvent(event);
  if (!task) {
    return {
      tasks,
      revision: Math.max(revision, event.revision),
      needsRefresh: false,
    };
  }

  const index = tasks.findIndex((item) => item.id === task.id);
  if (index === -1) {
    // Create/restore/template/move-in: membership is server-owned — one coalesced refresh.
    return { tasks, revision: event.revision, needsRefresh: true };
  }

  if (viewMembershipFieldsChanged(tasks[index]!, task)) {
    // Status/project/due/etc. may drop or keep the row; do not guess — refresh the query.
    return { tasks, revision: event.revision, needsRefresh: true };
  }

  return {
    tasks: upsertTaskById(tasks, task),
    revision: event.revision,
    needsRefresh: false,
  };
}

export function useTaskQuery(params?: TaskListParams): TaskQueryState & {
  reload: () => void;
  loadMore: () => Promise<void>;
  applyEvent: (event: CommittedEventDto, provisional?: boolean) => void | Promise<void>;
  requestResync: (resetEpoch?: boolean) => Promise<void>;
  replaceTasks: (tasks: TaskDto[], revision: number) => void;
} {
  const key = stableQueryKey(params as Record<string, unknown> | undefined);
  const scope = useMemo(
    () => ({
      params: normalizeParams(params),
      epoch: 0,
      coalescer: new RefreshCoalescer(),
      state: emptyView(),
      pageRun: 0,
      pageCount: 1,
      loaded: false,
    }),
    // Object identity of params is deliberately ignored.
    [key], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const active = useRef(scope);
  active.current = scope;
  const [rendered, setRendered] = useState(() => ({ scope, state: scope.state }));

  const publish = useCallback(
    (updates: Partial<TaskQueryState>) => {
      if (active.current !== scope) return;
      scope.state = { ...scope.state, ...updates };
      setRendered({ scope, state: scope.state });
    },
    [scope],
  );

  const requestResync = useCallback(
    (resetEpoch = false) => {
      if (active.current !== scope) return Promise.resolve();
      if (resetEpoch) {
        scope.epoch += 1;
        scope.pageRun += 1;
        scope.loaded = false;
        scope.coalescer = new RefreshCoalescer();
        publish(emptyView());
      }
      const epoch = scope.epoch;
      const current = () => active.current === scope && scope.epoch === epoch;
      return scope.coalescer.run(async () => {
        if (!current()) return;
        try {
          if (!hasStoredToken()) return;
          const { cursor: _cursor, ...query } = scope.params;
          let snapshot = await listTasks(query);
          const asOfDate = snapshot.as_of_date;
          let revision = snapshot.revision;
          const entries = new Map(snapshot.tasks.map((task) => [task.id, task]));
          for (
            let index = 1;
            current() && index < scope.pageCount && snapshot.next_cursor;
            index++
          ) {
            snapshot = await listTasks({ ...query, cursor: snapshot.next_cursor });
            if (!current()) return;
            if (snapshot.as_of_date !== asOfDate) {
              scope.pageCount = 1;
              // Keyset pages from different civil windows cannot be merged.
              snapshot = await listTasks(query);
              revision = snapshot.revision;
              entries.clear();
              for (const task of snapshot.tasks) entries.set(task.id, task);
              break;
            }
            for (const task of snapshot.tasks) entries.set(task.id, task);
          }
          if (!current() || revision < scope.state.revision) return;
          scope.pageRun += 1;
          scope.loaded = true;
          publish({
            tasks: [...entries.values()],
            revision,
            asOfDate: snapshot.as_of_date,
            nextCursor: snapshot.next_cursor ?? null,
            loadingMore: false,
            error: null,
          });
        } catch (err) {
          if (!current()) return;
          publish({ error: formatQueryError(err) });
          throw err;
        } finally {
          if (current()) publish({ loading: false });
        }
      });
    },
    [publish, scope],
  );

  const reload = useCallback(() => {
    if (!scope.loaded) publish({ loading: true, error: null });
    void requestResync().catch(() => {
      // The view owns ordinary errors; stream-driven resync is strict.
    });
  }, [publish, requestResync, scope]);

  useEffect(() => {
    reload();
    return () => {
      scope.epoch += 1;
      scope.pageRun += 1;
      scope.coalescer = new RefreshCoalescer();
    };
  }, [reload, scope]);

  const loadMore = useCallback(async () => {
    const { nextCursor, loadingMore } = scope.state;
    if (active.current !== scope || !nextCursor || loadingMore || !hasStoredToken()) return;
    const run = ++scope.pageRun;
    const current = () => active.current === scope && scope.pageRun === run;
    publish({ loadingMore: true, error: null });
    try {
      const snapshot = await listTasks({ ...scope.params, cursor: nextCursor });
      if (!current()) return;
      if (
        snapshot.revision < scope.state.revision ||
        snapshot.as_of_date !== scope.state.asOfDate
      ) {
        await requestResync();
        return;
      }
      const entries = new Map(scope.state.tasks.map((task) => [task.id, task]));
      for (const task of snapshot.tasks) entries.set(task.id, task);
      scope.pageCount += 1;
      // A page is a partial snapshot, not proof that previously loaded rows
      // include everything committed through the page's revision.
      publish({ tasks: [...entries.values()], nextCursor: snapshot.next_cursor ?? null });
    } catch (err) {
      if (current()) publish({ error: formatQueryError(err) });
    } finally {
      if (current()) publish({ loadingMore: false });
    }
  }, [publish, requestResync, scope]);

  const applyEvent = useCallback(
    (event: CommittedEventDto, provisional = false) => {
      if (active.current !== scope) return;
      const { tasks, revision } = scope.state;
      if (event.revision <= revision) return;
      if (provisional) {
        if (
          event.resync.tasks ||
          event.affected.task_ids?.length ||
          taskFromCommittedEvent(event)
        ) {
          reload();
        }
        return;
      }
      const result = applyTaskEventToList(tasks, revision, event);
      if (result.needsRefresh || !scope.loaded) return requestResync();
      publish({ tasks: result.tasks, revision: result.revision });
    },
    [publish, reload, requestResync, scope],
  );

  const replaceTasks = useCallback(
    (tasks: TaskDto[], revision: number) => {
      if (revision < scope.state.revision) return;
      scope.loaded = true;
      publish({ tasks, revision });
    },
    [publish, scope],
  );

  return {
    ...(rendered.scope === scope ? rendered.state : scope.state),
    reload,
    loadMore,
    applyEvent,
    requestResync,
    replaceTasks,
  };
}

function emptyView(): TaskQueryState {
  return {
    tasks: [],
    revision: 0,
    asOfDate: null,
    nextCursor: null,
    loading: true,
    loadingMore: false,
    error: null,
  };
}
