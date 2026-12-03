/**
 * App-level plugin contribution state.
 * Loads server-confirmed contributions; drops them on stale/revoke/health events.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { subscribeControlEvents } from "../api/client";
import { RefreshCoalescer } from "../hooks/liveQuery";
import { fenceFromContribution, isStaleAuthorityError } from "./parsers";
import { createPluginOperationId } from "./operation-id";
import * as transport from "./transport";
import type {
  CommandValue,
  PluginContribution,
  PluginInvocationResult,
  RenderedContribution,
  ScalarNamedValue,
} from "./types";

export type PluginContextValue = {
  contributions: PluginContribution[];
  loading: boolean;
  error: string | null;
  refreshContributions: () => Promise<void>;
  /** Rediscover authority without unmounting surfaces with unchanged fences. */
  invalidateContributions: () => Promise<void>;
  invokeCommand: (
    contribution: PluginContribution,
    values?: CommandValue[],
  ) => Promise<PluginInvocationResult>;
  renderSurface: (
    contribution: PluginContribution,
    signal?: AbortSignal,
  ) => Promise<RenderedContribution | null>;
  invokeAction: (
    contribution: PluginContribution,
    actionId: string,
    values?: ScalarNamedValue[],
  ) => Promise<void>;
  surfaceVersions: ReadonlyMap<string | null, number>;
  watchSurface: () => () => void;
  handlePluginEvent: (eventType: string) => void;
};

const PluginContext = createContext<PluginContextValue | null>(null);

const EMPTY_PLUGIN_CONTEXT: PluginContextValue = Object.freeze({
  contributions: Object.freeze([]) as unknown as PluginContribution[],
  loading: false,
  error: null,
  refreshContributions: async () => undefined,
  invalidateContributions: async () => undefined,
  invokeCommand: async () => {
    throw new Error("Plugin commands are unavailable.");
  },
  renderSurface: async () => null,
  surfaceVersions: new Map(),
  watchSurface: () => () => undefined,
  invokeAction: async () => undefined,
  handlePluginEvent: () => undefined,
});

export function contributionKey(
  contribution: Pick<
    PluginContribution,
    "pluginId" | "localId" | "packageGeneration" | "activationEpoch" | "hostSessionId"
  >,
): string {
  return JSON.stringify([
    contribution.pluginId,
    contribution.localId,
    contribution.packageGeneration,
    contribution.activationEpoch,
    contribution.hostSessionId,
  ]);
}

function assertRenderAuthority(receipt: RenderedContribution, contribution: PluginContribution) {
  if (
    contributionKey({ ...receipt, localId: receipt.surfaceId }) !== contributionKey(contribution)
  ) {
    throw new Error("This plugin surface is no longer current. Reload it to continue.");
  }
}

export function invocationProblem(result: PluginInvocationResult): string | null {
  if (result.status === "completed") return null;
  if (result.status === "cancelled") return "The plugin cancelled the request. You can try again.";
  return `The plugin did not complete the request${result.rejection ? ` (${result.rejection})` : ""}. Check the inputs and try again.`;
}

export function PluginProvider({
  children,
  enabled = true,
}: {
  children: ReactNode;
  enabled?: boolean;
}) {
  const [contributions, setContributions] = useState<PluginContribution[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [surfaceVersions, setSurfaceVersions] = useState<ReadonlyMap<string | null, number>>(
    new Map(),
  );
  const [watchCount, setWatchCount] = useState(0);
  const refreshQueue = useRef(new RefreshCoalescer());
  const refreshVersion = useRef(0);
  const watchSurface = useCallback(() => {
    setWatchCount((count) => count + 1);
    return () => setWatchCount((count) => count - 1);
  }, []);
  const invalidateSurface = useCallback((pluginId: string | null) => {
    setSurfaceVersions((previous) => {
      const next = pluginId === null ? new Map<string | null, number>() : new Map(previous);
      next.set(pluginId, (previous.get(pluginId) ?? 0) + 1);
      return next;
    });
  }, []);

  const refreshContributions = useCallback(() => {
    if (!enabled) return Promise.resolve();
    const version = ++refreshVersion.current;
    return refreshQueue.current.run(async () => {
      if (version !== refreshVersion.current) return;
      setLoading(true);
      try {
        const list = await transport.listContributions();
        // A later authority change supersedes an already in-flight snapshot.
        if (version !== refreshVersion.current) return;
        setContributions(list);
        setError(null);
      } catch (err) {
        if (version !== refreshVersion.current) return;
        setError(err instanceof Error ? err.message : "Failed to load plugin contributions");
        if (isStaleAuthorityError(err)) setContributions([]);
      } finally {
        if (version === refreshVersion.current) setLoading(false);
      }
    });
  }, [enabled]);

  useEffect(() => {
    if (enabled) void refreshContributions();
    else {
      setContributions([]);
      setLoading(false);
    }
    return () => {
      ++refreshVersion.current;
    };
  }, [enabled, refreshContributions]);

  const watchEvents = enabled && watchCount > 0;
  useEffect(() => {
    if (!watchEvents) return;
    return subscribeControlEvents("/api/v1/plugins/contributions/events", (payload) => {
      if (!payload || typeof payload !== "object" || !("plugin_id" in payload)) return;
      const pluginId = payload.plugin_id;
      if (pluginId === null) {
        // Connect/lag may have missed additions, removals, or authority changes.
        void refreshContributions();
        invalidateSurface(null);
      } else if (typeof pluginId === "string") {
        invalidateSurface(pluginId);
      }
    });
  }, [watchEvents, invalidateSurface, refreshContributions]);

  const refreshOnStale = useCallback(
    (err: unknown) => {
      // Keep identities while rediscovering. If the server reports the same
      // fence, the requesting surface stays failed rather than retrying in a loop.
      if (isStaleAuthorityError(err)) void refreshContributions();
    },
    [refreshContributions],
  );

  const invokeCommand = useCallback(
    async (contribution: PluginContribution, values: CommandValue[] = []) => {
      if (contribution.kind !== "command") throw new Error("Plugin contribution is not a command.");
      try {
        const result = await transport.invokeCommand(
          contribution.pluginId,
          contribution.localId,
          fenceFromContribution(contribution),
          values,
          { operationId: createPluginOperationId() },
        );
        if (result.status === "completed") invalidateSurface(contribution.pluginId);
        return result;
      } catch (err) {
        refreshOnStale(err);
        throw err;
      }
    },
    [invalidateSurface, refreshOnStale],
  );

  const renderSurface = useCallback(
    async (contribution: PluginContribution, signal?: AbortSignal) => {
      try {
        const result = await transport.renderSurface(
          contribution.pluginId,
          contribution.localId,
          fenceFromContribution(contribution),
          { signal },
        );
        assertRenderAuthority(result, contribution);
        return result;
      } catch (err) {
        if (!signal?.aborted) refreshOnStale(err);
        throw err;
      }
    },
    [refreshOnStale],
  );

  const invokeAction = useCallback(
    async (contribution: PluginContribution, actionId: string, values: ScalarNamedValue[] = []) => {
      try {
        const result = await transport.invokeSurfaceAction(
          contribution.pluginId,
          contribution.localId,
          actionId,
          fenceFromContribution(contribution),
          values,
          { operationId: createPluginOperationId() },
        );
        const problem = invocationProblem(result);
        if (problem) throw new Error(problem);
        invalidateSurface(contribution.pluginId);
      } catch (err) {
        refreshOnStale(err);
        throw err;
      }
    },
    [invalidateSurface, refreshOnStale],
  );

  const handlePluginEvent = useCallback(
    (eventType: string) => {
      if (eventType.startsWith("plugin.")) void refreshContributions();
    },
    [refreshContributions],
  );
  const value = useMemo<PluginContextValue>(
    () => ({
      contributions,
      loading,
      error,
      refreshContributions,
      invalidateContributions: refreshContributions,
      invokeCommand,
      renderSurface,
      invokeAction,
      surfaceVersions,
      watchSurface,
      handlePluginEvent,
    }),
    [
      contributions,
      loading,
      error,
      refreshContributions,
      surfaceVersions,
      watchSurface,
      invokeCommand,
      renderSurface,
      invokeAction,
      handlePluginEvent,
    ],
  );

  return <PluginContext.Provider value={value}>{children}</PluginContext.Provider>;
}

export function usePlugins(): PluginContextValue {
  const ctx = useContext(PluginContext);
  if (!ctx) {
    // Safe no-op fallback when provider is absent (tests / early shell).
    return EMPTY_PLUGIN_CONTEXT;
  }
  return ctx;
}

/** Partition contributions by kind/location for chrome slots. */
export function partitionContributions(contributions: PluginContribution[]) {
  const commands = contributions.filter((c) => c.kind === "command");
  const views = contributions.filter((c) => c.kind === "view");
  const panels = contributions.filter((c) => c.kind === "panel");
  const statuses = contributions.filter((c) => c.kind === "status");
  const navViews = views.filter(
    (c) => c.location === "navigation" || c.location === "tools" || c.location === "workspace",
  );
  const sidebarPanels = panels.filter(
    (c) => !c.location || c.location === "sidebar" || c.location === "workspace",
  );
  return { commands, views, panels, statuses, navViews, sidebarPanels };
}
