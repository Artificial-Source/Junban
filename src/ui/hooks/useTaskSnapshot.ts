import { useEffect, useRef, useState } from "react";
import { ApiError, type TaskDto } from "../api/client";
import { taskFromCommittedEvent } from "../api/events";
import { useWorkspace } from "../context/WorkspaceContext";
import { RefreshCoalescer } from "./liveQuery";

interface TaskSnapshot {
  revision: number;
  tasks: TaskDto[];
}

/** Refresh a complete, server-selected task set. Even a task outside it can move into it. */
export function useTaskSnapshot(
  read: () => Promise<TaskSnapshot>,
  fallbackError: string,
  day?: string,
) {
  const { registerTaskEventHandler, registerTaskResyncHandler } = useWorkspace();
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const retry = useRef<() => void>(null);

  useEffect(() => {
    // Navigation starts a new scope. Old reads must never publish into it.
    const reads = new RefreshCoalescer();
    let active = true;
    // A reconnect may reset revision bounds without replacing the visible controls.
    let loaded = false;
    let applied = -1;
    let requested = 0;
    let resync = false;

    const load = async () => {
      if (!active || (!resync && applied >= requested)) return;
      resync = false;
      if (!loaded) setLoading(true);
      setError(null);
      try {
        const snapshot = await read();
        if (!active || resync || snapshot.revision < Math.max(requested, applied)) return;
        applied = snapshot.revision;
        loaded = true;
        setTasks(snapshot.tasks);
      } catch (caught) {
        if (!active || resync) return;
        setError(caught instanceof ApiError ? caught.message : fallbackError);
        // The server cannot return this range. A larger workspace must still
        // receive changes that can bring the view back below the limit.
        if (
          caught instanceof ApiError &&
          caught.status === 422 &&
          caught.code === "result_limit_exceeded"
        ) {
          setTasks([]);
          return;
        }
        if (!loaded) setTasks([]);
        throw caught;
      } finally {
        if (active) setLoading(false);
      }
    };

    // Local errors are presented by the view. Stream events and resyncs must reject
    // on failure so the stream cannot advance past a missing snapshot.
    const reload = () => void reads.run(load).catch(() => undefined);
    retry.current = () => {
      resync = true;
      reload();
    };
    reload();
    const unsubscribe = registerTaskEventHandler((event, provisional) => {
      if (event.revision <= applied) return;
      if (!event.resync.tasks && !event.affected.task_ids?.length && !taskFromCommittedEvent(event))
        return;
      requested = Math.max(requested, event.revision);
      if (provisional) return reload();
      return reads.run(load);
    });
    const unsubscribeResync = registerTaskResyncHandler((resetEpoch) => {
      if (resetEpoch) {
        applied = -1;
        requested = 0;
      }
      resync = true;
      return reads.run(load);
    });
    return () => {
      active = false;
      unsubscribe();
      unsubscribeResync();
    };
  }, [read, fallbackError, day, registerTaskEventHandler, registerTaskResyncHandler]);

  return { tasks, setTasks, loading, error, retry: () => retry.current?.() };
}
