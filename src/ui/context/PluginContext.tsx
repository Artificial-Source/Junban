import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from "react";
import {
  executePluginCommand,
  getPluginPanels,
  getPluginViews,
  getStatusBarItems,
  listPluginCommands,
  listPlugins,
  type PluginInfo,
  type PluginCommandInfo,
  type StatusBarItemInfo,
  type PanelInfo,
  type ViewInfo,
} from "../api/plugins.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";

export type PluginResourceStatus = "loading" | "ready" | "error";
export type PluginResourceKey = "plugins" | "commands" | "statusBar" | "panels" | "views";

export interface PluginResourceState {
  status: PluginResourceStatus;
  /** True once at least one successful response has supplied this resource. */
  hasData: boolean;
  /** Privacy-safe failure text for the latest refresh, if any. */
  error: string | null;
}

export type PluginResourceStates = Record<PluginResourceKey, PluginResourceState>;

export interface PluginReconciliationState {
  message: string;
  /** Null while the read-only reconciliation refresh is active. */
  error: string | null;
}

interface PluginContextValue {
  plugins: PluginInfo[];
  commands: PluginCommandInfo[];
  statusBarItems: StatusBarItemInfo[];
  panels: PanelInfo[];
  views: ViewInfo[];
  resourceStates: PluginResourceStates;
  reconciliationState: PluginReconciliationState | null;
  refreshPlugins: () => Promise<void>;
  refreshCommands: () => Promise<void>;
  refreshStatusBar: () => Promise<void>;
  refreshPanels: () => Promise<void>;
  refreshViews: () => Promise<void>;
  reconcileAppliedMutation: (message: string) => Promise<void>;
  retryPluginReconciliation: () => Promise<void>;
  executeCommand: (id: string) => Promise<void>;
}

const INITIAL_RESOURCE_STATES: PluginResourceStates = {
  plugins: { status: "loading", hasData: false, error: null },
  commands: { status: "loading", hasData: false, error: null },
  statusBar: { status: "loading", hasData: false, error: null },
  panels: { status: "loading", hasData: false, error: null },
  views: { status: "loading", hasData: false, error: null },
};

const PluginContext = createContext<PluginContextValue | null>(null);

export function PluginProvider({ children }: { children: React.ReactNode }) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [commands, setCommands] = useState<PluginCommandInfo[]>([]);
  const [statusBarItems, setStatusBarItems] = useState<StatusBarItemInfo[]>([]);
  const [panels, setPanels] = useState<PanelInfo[]>([]);
  const [views, setViews] = useState<ViewInfo[]>([]);
  const [resourceStates, setResourceStates] =
    useState<PluginResourceStates>(INITIAL_RESOURCE_STATES);
  const [reconciliationState, setReconciliationState] = useState<PluginReconciliationState | null>(
    null,
  );
  const mountedRef = useRef(false);
  const reconciliationEpochRef = useRef(0);
  const reconciliationTailRef = useRef<Promise<void>>(Promise.resolve());
  const requestSequences = useRef<Record<PluginResourceKey, number>>({
    plugins: 0,
    commands: 0,
    statusBar: 0,
    panels: 0,
    views: 0,
  });

  const refreshResource = useCallback(
    async <T,>(resource: PluginResourceKey, load: () => Promise<T>, apply: (data: T) => void) => {
      const requestSequence = ++requestSequences.current[resource];
      if (mountedRef.current) {
        setResourceStates((current) => ({
          ...current,
          [resource]: {
            status: "loading",
            hasData: current[resource].hasData,
            error: null,
          },
        }));
      }

      try {
        const data = await load();
        if (mountedRef.current && requestSequences.current[resource] === requestSequence) {
          apply(data);
          setResourceStates((current) => ({
            ...current,
            [resource]: { status: "ready", hasData: true, error: null },
          }));
        }
      } catch (error) {
        const message = sanitizeUrlsInTextForLogging(
          error instanceof Error ? error.message : String(error),
        );
        if (mountedRef.current && requestSequences.current[resource] === requestSequence) {
          setResourceStates((current) => ({
            ...current,
            [resource]: {
              status: "error",
              hasData: current[resource].hasData,
              error: message,
            },
          }));
          recordDiagnostic(
            "plugins",
            "Plugin UI data could not be refreshed; last-known data was retained",
            { resource, error: message },
            "warn",
          );
        }
        throw error;
      }
    },
    [],
  );

  const refreshPlugins = useCallback(
    () => refreshResource("plugins", listPlugins, setPlugins),
    [refreshResource],
  );

  const refreshCommands = useCallback(
    () => refreshResource("commands", listPluginCommands, setCommands),
    [refreshResource],
  );

  const refreshStatusBar = useCallback(
    () => refreshResource("statusBar", getStatusBarItems, setStatusBarItems),
    [refreshResource],
  );

  const refreshPanels = useCallback(
    () => refreshResource("panels", getPluginPanels, setPanels),
    [refreshResource],
  );

  const refreshViews = useCallback(
    () => refreshResource("views", getPluginViews, setViews),
    [refreshResource],
  );

  const refreshAllPluginData = useCallback(async () => {
    // Wait for every resource request to settle before a queued reconciliation
    // starts. Promise.all would release the queue on the first rejection while
    // sibling requests from the older snapshot were still in flight.
    const results = await Promise.allSettled([
      refreshPlugins(),
      refreshViews(),
      refreshPanels(),
      refreshStatusBar(),
      refreshCommands(),
    ]);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) throw failure.reason;
  }, [refreshPlugins, refreshViews, refreshPanels, refreshStatusBar, refreshCommands]);

  const reconcileAppliedMutation = useCallback(
    (message: string): Promise<void> => {
      const epoch = ++reconciliationEpochRef.current;
      setReconciliationState({ message, error: null });

      const operation = reconciliationTailRef.current.then(async () => {
        try {
          await refreshAllPluginData();
          if (mountedRef.current && reconciliationEpochRef.current === epoch) {
            setReconciliationState(null);
          }
        } catch (error) {
          if (!mountedRef.current || reconciliationEpochRef.current !== epoch) return;
          const safeError = sanitizeUrlsInTextForLogging(
            error instanceof Error ? error.message : "Plugin data could not be refreshed",
          );
          setReconciliationState({ message, error: safeError });
          recordDiagnostic(
            "plugins",
            "A plugin mutation applied but UI reconciliation remains pending",
            { error: safeError },
            "warn",
          );
        }
      });

      // Every operation handles its own refresh failure, so the tail remains a
      // fulfilled serialization point for later mutation snapshots.
      reconciliationTailRef.current = operation;
      return operation;
    },
    [refreshAllPluginData],
  );

  const retryPluginReconciliation = useCallback(async () => {
    const message = reconciliationState?.message ?? "Plugin change applied";
    await reconcileAppliedMutation(message);
  }, [reconcileAppliedMutation, reconciliationState?.message]);

  const executeCommand = useCallback(
    async (id: string) => {
      await executePluginCommand(id);
      // Refresh failures reject to the caller while each resource retains its
      // last-known data and exposes a local retry state.
      await Promise.all([refreshStatusBar(), refreshPanels()]);
    },
    [refreshStatusBar, refreshPanels],
  );

  // Initial fetch — request sequences fence StrictMode's development remount.
  useEffect(() => {
    mountedRef.current = true;
    void refreshPlugins().catch(() => undefined);
    void refreshViews().catch(() => undefined);

    const scheduleDeferredFetches = () => {
      void refreshCommands().catch(() => undefined);
      void refreshStatusBar().catch(() => undefined);
      void refreshPanels().catch(() => undefined);
    };

    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
    let didRun = false;

    const runOnce = () => {
      if (didRun) return;
      didRun = true;
      if (timeoutHandle !== null) {
        globalThis.clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      scheduleDeferredFetches();
    };

    timeoutHandle = globalThis.setTimeout(runOnce, 300);

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleHandle = window.requestIdleCallback(runOnce, { timeout: 1500 });
    }

    return () => {
      mountedRef.current = false;
      reconciliationEpochRef.current += 1;
      if (idleHandle !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) {
        globalThis.clearTimeout(timeoutHandle);
      }
    };
  }, [refreshPlugins, refreshCommands, refreshStatusBar, refreshPanels, refreshViews]);

  // Poll status bar and panels every 30s for live data, but pause while hidden.
  useEffect(() => {
    const refreshLiveData = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshStatusBar().catch(() => undefined);
      void refreshPanels().catch(() => undefined);
    };

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) refreshLiveData();
    };

    const interval = setInterval(refreshLiveData, 30000);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [refreshStatusBar, refreshPanels]);

  const value = useMemo(
    () => ({
      plugins,
      commands,
      statusBarItems,
      panels,
      views,
      resourceStates,
      reconciliationState,
      refreshPlugins,
      refreshCommands,
      refreshStatusBar,
      refreshPanels,
      refreshViews,
      reconcileAppliedMutation,
      retryPluginReconciliation,
      executeCommand,
    }),
    [
      plugins,
      commands,
      statusBarItems,
      panels,
      views,
      resourceStates,
      reconciliationState,
      refreshPlugins,
      refreshCommands,
      refreshStatusBar,
      refreshPanels,
      refreshViews,
      reconcileAppliedMutation,
      retryPluginReconciliation,
      executeCommand,
    ],
  );

  return <PluginContext.Provider value={value}>{children}</PluginContext.Provider>;
}

export function usePluginContext() {
  const ctx = useContext(PluginContext);
  if (!ctx) throw new Error("usePluginContext must be used within PluginProvider");
  return ctx;
}
