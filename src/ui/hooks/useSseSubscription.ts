/**
 * App-level SSE subscription hook.
 * Opens one authenticated SSE stream and fans out events to task/catalog hooks.
 * Coalesces reconnect reloads so no hook opens its own stream.
 */
import { useEffect, useRef } from "react";
import { subscribeToEvents, hasStoredToken, type CommittedEventDto } from "../api/client";

export interface SseFanOut {
  onTaskEvent: (event: CommittedEventDto) => void | Promise<void>;
  onCommit: (event: CommittedEventDto, epoch: string) => void;
  onCatalogEvent: (event: CommittedEventDto) => void | Promise<void>;
  onSettingsEvent?: (event: CommittedEventDto) => void | Promise<void>;
  onTaskResync: (resetEpoch: boolean) => void | Promise<void>;
  onCatalogResync: (resetEpoch: boolean) => void | Promise<void>;
  onSettingsResync?: (resetEpoch: boolean) => void | Promise<void>;
  onReconnect: () => void;
  onConnected: () => void;
  onEpoch: (epoch: string) => void;
  onCheckpoint: (epoch: string, revision: number) => void;
  onTerminalError: (message: string) => void;
}

export function useSseSubscription(fanOut: SseFanOut, attempt: number, enabled: boolean): void {
  const fanOutRef = useRef(fanOut);
  fanOutRef.current = fanOut;

  useEffect(() => {
    if (!enabled || !hasStoredToken()) return;
    return subscribeToEvents(
      async ({ data }) => {
        const fan = fanOutRef.current;
        await Promise.all([
          fan.onTaskEvent(data),
          fan.onCatalogEvent(data),
          fan.onSettingsEvent?.(data),
        ]);
      },
      () => fanOutRef.current.onReconnect(),
      (error) => fanOutRef.current.onTerminalError(error.message),
      0,
      async (scope, reason) => {
        const reset = reason === "event_reset_required" || reason === "stream_restarted";
        const fan = fanOutRef.current;
        await Promise.all([
          scope.tasks ? fan.onTaskResync(reset) : undefined,
          scope.catalog ? fan.onCatalogResync(reset) : undefined,
          scope.settings ? fan.onSettingsResync?.(reset) : undefined,
        ]);
      },
      {
        resyncOnStart: true,
        onConnected: () => fanOutRef.current.onConnected(),
        onEpoch: (epoch) => fanOutRef.current.onEpoch(epoch),
        onCommit: (event, epoch) => fanOutRef.current.onCommit(event, epoch),
        onCheckpoint: (epoch, revision) => fanOutRef.current.onCheckpoint(epoch, revision),
      },
    );
  }, [attempt, enabled]);
}
