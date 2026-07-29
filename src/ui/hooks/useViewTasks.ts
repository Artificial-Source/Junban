/**
 * View-scoped task query hook integrated with the workspace SSE fan-out.
 * Registers with the workspace to receive task events and resync signals.
 * Uses the existing useTaskQuery for keyset pagination and monotonic snapshots.
 */
import { useEffect, useMemo } from "react";
import type { TaskListParams, TaskDto } from "../api/client";
import { useTaskQuery } from "./useTaskQuery";
import { useWorkspace } from "../context/WorkspaceContext";

export function useViewTasks(params?: TaskListParams): {
  tasks: TaskDto[];
  revision: number;
  asOfDate: string | null;
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  reload: () => void;
  loadMore: () => Promise<void>;
} {
  const { registerTaskEventHandler, registerTaskResyncHandler } = useWorkspace();
  const query = useTaskQuery(params);

  // Register event handler for SSE fan-out.
  useEffect(() => {
    const unregister = registerTaskEventHandler((event) => {
      query.applyEvent(event);
    });
    return unregister;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registerTaskEventHandler]);

  // Register resync handler.
  useEffect(() => {
    const unregister = registerTaskResyncHandler(() => {
      query.requestResync();
    });
    return unregister;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registerTaskResyncHandler]);

  return useMemo(
    () => ({
      tasks: query.tasks,
      revision: query.revision,
      asOfDate: query.asOfDate,
      nextCursor: query.nextCursor,
      loading: query.loading,
      loadingMore: query.loadingMore,
      error: query.error,
      reload: query.reload,
      loadMore: query.loadMore,
    }),
    [query],
  );
}
