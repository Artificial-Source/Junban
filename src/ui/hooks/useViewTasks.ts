/**
 * View-scoped task query hook integrated with the workspace SSE fan-out.
 * Registers with the workspace to receive task events and resync signals.
 * Uses the existing useTaskQuery for keyset pagination and monotonic snapshots.
 *
 * Subscriptions are replaced when the query identity changes (e.g. Project A → B).
 */
import { useLayoutEffect } from "react";
import { useTaskQuery } from "./useTaskQuery";
import { useWorkspace } from "../context/WorkspaceContext";

export function useViewTasks(params?: Parameters<typeof useTaskQuery>[0]) {
  const { registerTaskEventHandler, registerTaskResyncHandler } = useWorkspace();
  const query = useTaskQuery(params);
  const { applyEvent, requestResync } = query;

  useLayoutEffect(
    () => registerTaskEventHandler(applyEvent),
    [applyEvent, registerTaskEventHandler],
  );
  useLayoutEffect(
    () => registerTaskResyncHandler(requestResync),
    [requestResync, registerTaskResyncHandler],
  );

  const {
    tasks,
    revision,
    asOfDate,
    completedToday,
    nextCursor,
    loading,
    loadingMore,
    error,
    reload,
    loadMore,
  } = query;
  return {
    tasks,
    revision,
    asOfDate,
    completedToday,
    nextCursor,
    loading,
    loadingMore,
    error,
    reload,
    loadMore,
  };
}
