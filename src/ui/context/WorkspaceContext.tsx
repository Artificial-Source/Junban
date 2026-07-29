/**
 * WorkspaceContext: one app-level data hub.
 * Owns the catalog, the SSE subscription, task query fan-out, mutations,
 * undo stack, and toast feedback. Components consume via useWorkspace().
 *
 * No external state-management library — plain React context + hooks.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { CatalogResponse, CommittedEventDto, MutationResponse } from "../api/client";
import { hasStoredToken } from "../api/client";
import { useCatalog } from "../hooks/useCatalog";
import { useMutations, type MutationPhase } from "../hooks/useMutations";
import { useToasts, type ToastEntry } from "../components/Toast";
import { useSseSubscription } from "../hooks/useSseSubscription";

// Undo stack: session-limited, 50 entries max (per context map rule).
const MAX_UNDO_STACK = 50;

interface UndoEntry {
  operationId: string;
  label: string;
}

export interface WorkspaceContextValue {
  // Catalog
  catalog: CatalogResponse | null;
  catalogLoading: boolean;
  catalogError: string | null;
  refreshCatalog: () => void;

  // Mutations
  mutationPhase: MutationPhase;
  mutationError: string | null;

  // Undo
  undoStack: UndoEntry[];
  canUndo: boolean;
  undo: () => Promise<void>;

  // Toasts
  toasts: ToastEntry[];
  showToast: (
    kind: "success" | "error" | "info",
    message: string,
    undoOperationId?: string | null,
  ) => void;
  dismissToast: (id: string) => void;

  // SSE
  sseError: string | null;

  // Task event fan-out registration
  registerTaskEventHandler: (handler: (event: CommittedEventDto) => void) => () => void;
  registerTaskResyncHandler: (handler: () => void) => () => void;

  // Run a mutation with full tracking
  runMutation: (
    execute: (operationId: string) => Promise<MutationResponse>,
    options?: {
      successToast?: string;
      undoLabel?: string;
      onOutcomeUnknown?: (operationId: string) => void | Promise<void>;
    },
  ) => Promise<MutationResponse | null>;

  // Revision tracking
  revision: number;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const {
    catalog,
    loading: catalogLoading,
    error: catalogError,
    refresh: refreshCatalog,
    applyEvent: applyCatalogEventFn,
    requestResync: requestCatalogResync,
  } = useCatalog();

  const { phase: mutationPhase, error: mutationError, run: runRaw, undo: undoRaw } = useMutations();
  const { toasts, show: showToast, dismiss: dismissToast } = useToasts();

  const [sseError, setSseError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);

  // Task event handler registry — views register/unregister as they mount.
  const taskEventHandlersRef = useRef(new Set<(event: CommittedEventDto) => void>());
  const taskResyncHandlersRef = useRef(new Set<() => void>());

  const registerTaskEventHandler = useCallback((handler: (event: CommittedEventDto) => void) => {
    taskEventHandlersRef.current.add(handler);
    return () => {
      taskEventHandlersRef.current.delete(handler);
    };
  }, []);

  const registerTaskResyncHandler = useCallback((handler: () => void) => {
    taskResyncHandlersRef.current.add(handler);
    return () => {
      taskResyncHandlersRef.current.delete(handler);
    };
  }, []);

  const onTaskEvent = useCallback((event: CommittedEventDto) => {
    setRevision((prev) => Math.max(prev, event.revision));
    for (const handler of taskEventHandlersRef.current) {
      handler(event);
    }
  }, []);

  const onCatalogEvent = useCallback(
    (event: CommittedEventDto) => {
      setRevision((prev) => Math.max(prev, event.revision));
      applyCatalogEventFn(event);
    },
    [applyCatalogEventFn],
  );

  const onTaskResync = useCallback(() => {
    for (const handler of taskResyncHandlersRef.current) {
      handler();
    }
  }, []);

  const onCatalogResync = useCallback(() => {
    requestCatalogResync();
  }, [requestCatalogResync]);

  const onReconnect = useCallback(() => {
    // On reconnect, SSE client sends Last-Event-ID for catch-up.
    // If catch-up fails, the server sends sync.resync_required which triggers onTaskResync/onCatalogResync.
    // Also force a catalog refresh as a safety net.
    requestCatalogResync();
  }, [requestCatalogResync]);

  const onTerminalError = useCallback((message: string) => {
    setSseError(message);
  }, []);

  // SSE is enabled once we have a token and catalog has loaded at least once.
  const sseEnabled = hasStoredToken();

  useSseSubscription(
    { onTaskEvent, onCatalogEvent, onTaskResync, onCatalogResync, onReconnect, onTerminalError },
    revision,
    sseEnabled,
  );

  /** Fan a committed event through task handlers, then catalog — same path as SSE. */
  const applyOwnCommittedEvent = useCallback(
    (event: CommittedEventDto) => {
      setRevision((prev) => Math.max(prev, event.revision));
      for (const handler of taskEventHandlersRef.current) {
        handler(event);
      }
      if (event.resync.catalog) {
        requestCatalogResync();
      } else {
        applyCatalogEventFn(event);
      }
    },
    [applyCatalogEventFn, requestCatalogResync],
  );

  /** One coalesced task + catalog resync after ambiguous network failure. */
  const resyncAfterOutcomeUnknown = useCallback(() => {
    for (const handler of taskResyncHandlersRef.current) {
      handler();
    }
    requestCatalogResync();
  }, [requestCatalogResync]);

  const runMutation = useCallback(
    async (
      execute: (operationId: string) => Promise<MutationResponse>,
      options?: {
        successToast?: string;
        undoLabel?: string;
        onOutcomeUnknown?: (operationId: string) => void | Promise<void>;
      },
    ): Promise<MutationResponse | null> => {
      const result = await runRaw(execute, {
        onOutcomeUnknown: async (operationId) => {
          // Default: force authoritative task + catalog convergence. Keep the
          // mutation phase as outcome-unknown (no invented optimistic state).
          resyncAfterOutcomeUnknown();
          await options?.onOutcomeUnknown?.(operationId);
        },
      });

      if (result) {
        // Track undo if label provided.
        if (options?.undoLabel) {
          setUndoStack((prev) => {
            const entry: UndoEntry = {
              operationId: result.event.operation_id,
              label: options.undoLabel!,
            };
            return [entry, ...prev].slice(0, MAX_UNDO_STACK);
          });
        }

        // Show success toast if requested.
        if (options?.successToast) {
          showToast(
            "success",
            options.successToast,
            options?.undoLabel ? result.event.operation_id : undefined,
          );
        }

        // Own mutation responses converge through the same handlers as SSE.
        // Monotonic revision checks make a later SSE replay of the same event harmless.
        applyOwnCommittedEvent(result.event);
      }

      return result;
    },
    [runRaw, showToast, applyOwnCommittedEvent, resyncAfterOutcomeUnknown],
  );

  const undo = useCallback(async (): Promise<void> => {
    if (undoStack.length === 0) return;
    const entry = undoStack[0]!;
    const result = await undoRaw(entry.operationId, {
      onOutcomeUnknown: async () => {
        resyncAfterOutcomeUnknown();
      },
    });
    if (result) {
      setUndoStack((prev) => prev.slice(1));
      showToast("info", `Undone: ${entry.label}`);
      applyOwnCommittedEvent(result.event);
    }
  }, [undoStack, undoRaw, showToast, applyOwnCommittedEvent, resyncAfterOutcomeUnknown]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      catalog,
      catalogLoading,
      catalogError,
      refreshCatalog,
      mutationPhase,
      mutationError,
      undoStack,
      canUndo: undoStack.length > 0,
      undo,
      toasts,
      showToast,
      dismissToast,
      sseError,
      registerTaskEventHandler,
      registerTaskResyncHandler,
      runMutation,
      revision,
    }),
    [
      catalog,
      catalogLoading,
      catalogError,
      refreshCatalog,
      mutationPhase,
      mutationError,
      undoStack,
      undo,
      toasts,
      showToast,
      dismissToast,
      sseError,
      registerTaskEventHandler,
      registerTaskResyncHandler,
      runMutation,
      revision,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within WorkspaceProvider");
  }
  return ctx;
}
