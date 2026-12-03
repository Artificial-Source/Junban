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
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AppSettingsResponse,
  CatalogResponse,
  CommittedEventDto,
  MutationResponse,
  PatchSettingsRequest,
} from "../api/client";
import {
  getCredentialGeneration,
  getSettings,
  hasStoredToken,
  NetworkError,
  patchSettings,
  undoOperation,
} from "../api/client";
import { useCatalog } from "../hooks/useCatalog";
import {
  useMutations,
  formatMutationError,
  UNCONFIRMED_SAVE,
  type ExecuteMutation,
  type MutationOperation,
  type MutationOutcome,
  type MutationScope,
} from "../hooks/useMutations";
import type { LiveUpdatesState } from "../components/LiveUpdatesBanner";
import { useToasts, type ShowToastOptions, type ToastEntry } from "../components/Toast";
import { useSseSubscription } from "../hooks/useSseSubscription";
import { RefreshCoalescer } from "../hooks/liveQuery";
import { setConfirmedDateTimePreferences } from "../lib/dateTimePreferences";
import { applyAppearance } from "../themes/manager";
import { FormDraftProvider } from "./FormDrafts";

export { useFormDraft } from "./FormDrafts";

// Session undo/redo stacks: 50 entries max (per context map rule).
// Server undo-of-undo is redo. Order history by owner revision, not reply arrival.
const MAX_HISTORY_STACK = 50;
const GETTING_STARTED_DISMISSED = "junban.getting-started.v1.dismissed";

function gettingStartedDismissed(): boolean {
  try {
    return localStorage.getItem(GETTING_STARTED_DISMISSED) === "1";
  } catch {
    return false;
  }
}

interface HistoryEntry {
  operationId: string;
  label: string;
  revision: number;
}

type TaskEventHandler = (event: CommittedEventDto, provisional?: boolean) => void | Promise<void>;
type TaskResyncHandler = (resetEpoch?: boolean) => void | Promise<void>;

type MutationNotice = { message: string; href?: string; hrefLabel?: string };
type MutationOptions = {
  successToast?: string | ((receipt: MutationResponse) => MutationNotice);
  undoLabel?: string;
  replay?: boolean;
  scope?: MutationScope;
  onConfirmed?: (receipt: MutationResponse) => void;
  onExpired?: (operationId: string) => void;
  onOutcomeUnknown?: (operationId: string) => void | Promise<void>;
};

function addHistory(entries: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  const at = entries.findIndex((other) => other.revision < entry.revision);
  const index = at < 0 ? entries.length : at;
  return [...entries.slice(0, index), entry, ...entries.slice(index)].slice(0, MAX_HISTORY_STACK);
}

export interface WorkspaceContextValue {
  // Catalog
  catalog: CatalogResponse | null;
  catalogLoading: boolean;
  catalogError: string | null;
  refreshCatalog: () => void;

  pristineWorkspace: boolean;
  showGettingStarted: boolean;
  dismissGettingStarted: () => void;

  // A late stream confirmation remains available for a returning form within its retry window.
  mutationOperations: Readonly<Record<string, MutationOperation>>;
  getMutationScope: () => MutationScope | null;
  retryMutation: (operationId: string) => Promise<MutationOutcome>;
  forgetMutation: (operationId: string) => void;

  // Undo / redo
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  canUndo: boolean;
  canRedo: boolean;
  /** Undo latest, or a specific source operation (toast Undo). */
  undo: (sourceOperationId?: string) => Promise<void>;
  redo: () => Promise<void>;

  // Toasts
  toasts: ToastEntry[];
  showToast: (
    kind: "success" | "error" | "info",
    message: string,
    options?: string | null | ShowToastOptions,
  ) => string;
  dismissToast: (id: string) => void;

  // SSE
  liveUpdates: LiveUpdatesState;
  retrySync: () => void;
  /**
   * After authoritative restore cutover (`restart_required: true`), suppress
   * realtime terminal errors and disconnect the subscription until reload.
   * The server is fail-closed; retry banners would contradict DataTab status.
   */
  enterRestartRequired: (reason: string, restored?: boolean) => void;
  restartReason: string | null;
  restartRequired: boolean;

  // Task event fan-out registration
  registerTaskEventHandler: (handler: TaskEventHandler) => () => void;
  registerTaskResyncHandler: (handler: TaskResyncHandler) => () => void;
  refreshTaskViews: () => Promise<void>;

  submitMutation: (execute: ExecuteMutation, options?: MutationOptions) => Promise<MutationOutcome>;
  runMutation: (
    execute: ExecuteMutation,
    options?: MutationOptions,
  ) => Promise<MutationResponse | null>;

  // Settings (Phase 4)
  settings: AppSettingsResponse | null;
  settingsLoading: boolean;
  settingsError: string | null;
  refreshSettings: () => Promise<void>;
  /** Persists a settings patch. Throws ApiError on validation/server failure. */
  saveSettings: (patch: PatchSettingsRequest) => Promise<MutationResponse>;

  // Revision tracking
  revision: number;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const RESTORED_NOTICE = "Your data was restored; unsaved changes were cleared.";

function changesProjectProgress(event: CommittedEventDto): boolean {
  return (
    (event.event_type.startsWith("task.") && event.event_type !== "task.reordered") ||
    event.event_type === "template.applied" ||
    event.event_type === "import.applied" ||
    (event.event_type === "operation.undone" &&
      (event.resync.tasks || Boolean(event.affected.task_ids?.length)))
  );
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const {
    catalog,
    initialRevision: initialCatalogRevision,
    loading: catalogLoading,
    error: catalogError,
    refresh: refreshCatalog,
    applyEvent: applyCatalogEventFn,
    requestResync: requestCatalogResync,
  } = useCatalog();

  const pristineWorkspace = initialCatalogRevision === 0;
  const [dismissedGettingStarted, setDismissedGettingStarted] = useState(gettingStartedDismissed);
  const dismissGettingStarted = useCallback(() => {
    setDismissedGettingStarted(true);
    try {
      localStorage.setItem(GETTING_STARTED_DISMISSED, "1");
    } catch {
      // Dismissal is still effective in this visit.
    }
  }, []);
  const { toasts, show: showToast, dismiss: dismissToast } = useToasts();
  const [draftGeneration, setDraftGeneration] = useState(0);
  const currentGeneration = useRef(0);
  const resetDrafts = useCallback(() => {
    setDraftGeneration(++currentGeneration.current);
  }, []);

  const [liveUpdates, setLiveUpdates] = useState<LiveUpdatesState>("connected");
  const reconnecting = useRef(false);
  const [syncAttempt, setSyncAttempt] = useState(0);
  const streamEpoch = useRef<string | null>(null);
  const streamOpened = useRef(false);
  const settingsEpoch = useRef(0);
  const settingsRefresh = useRef(new RefreshCoalescer());
  // Ref is the race-safe gate: terminal SSE callbacks can fire before React re-renders.
  const restartRequiredRef = useRef(false);
  const [restartReason, setRestartReason] = useState<string | null>(null);
  const restartRequired = restartReason !== null;
  const getMutationAuthority = useCallback(
    () => ({
      accepting:
        draftGeneration === currentGeneration.current &&
        hasStoredToken() &&
        !restartRequiredRef.current,
      credential: getCredentialGeneration(),
      epoch: streamEpoch.current,
      streamOpened: streamOpened.current,
    }),
    [draftGeneration],
  );
  const {
    operations: mutationOperations,
    run: runRaw,
    retry: retryRaw,
    forget: forgetMutation,
    invalidateReplay,
    acceptCommit,
    getScope: getMutationScope,
  } = useMutations(getMutationAuthority);
  const [revision, setRevision] = useState(0);
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const [settings, setSettings] = useState<AppSettingsResponse | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  // Refs keep toast/keyboard handlers on the latest stacks without stale closures.
  const undoStackRef = useRef(undoStack);
  const redoStackRef = useRef(redoStack);
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;
  const historyInFlight = useRef(new Set<string>());
  const unknownHistory = useRef(new Set<string>());
  const latestEdit = useRef(0);
  const invalidateRedo = useCallback((revision: number) => {
    latestEdit.current = Math.max(latestEdit.current, revision);
    setRedoStack((prev) =>
      prev.some((entry) => entry.revision < revision)
        ? prev.filter((entry) => entry.revision >= revision)
        : prev,
    );
  }, []);

  // Task event handler registry — views register/unregister as they mount.
  const taskEventHandlersRef = useRef(new Set<TaskEventHandler>());
  const taskResyncHandlersRef = useRef(new Set<TaskResyncHandler>());

  const applySettingsPayload = useCallback((next: AppSettingsResponse) => {
    setSettings(next);
    // Immutable visual fixtures own their explicit theme/appearance presentation.
    // Normal runtime still applies only the server-confirmed payload.
    if (!__JUNBAN_QA__ || !new URLSearchParams(window.location.search).has("visual-fixture")) {
      applyAppearance(next.appearance);
    }
    setConfirmedDateTimePreferences({
      dateFormat: next.date_time.date_format,
      timeFormat: next.date_time.time_format,
    });
  }, []);

  const refreshSettingsStrict = useCallback(
    async (resetEpoch = false) => {
      if (!hasStoredToken()) return;
      if (resetEpoch) {
        settingsEpoch.current += 1;
        settingsRefresh.current = new RefreshCoalescer();
      }
      const epoch = settingsEpoch.current;
      await settingsRefresh.current.run(async () => {
        setSettingsLoading(true);
        setSettingsError(null);
        try {
          const next = await getSettings();
          if (epoch === settingsEpoch.current) applySettingsPayload(next);
        } catch (error) {
          if (epoch !== settingsEpoch.current) return;
          setSettingsError(error instanceof Error ? error.message : "Could not load settings");
          throw error;
        } finally {
          if (epoch === settingsEpoch.current) setSettingsLoading(false);
        }
      });
    },
    [applySettingsPayload],
  );

  const refreshSettings = useCallback(async () => {
    try {
      await refreshSettingsStrict();
    } catch {
      // Ordinary refreshes expose errors in state; event-reset handling uses strict refresh.
    }
  }, [refreshSettingsStrict]);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  const registerTaskEventHandler = useCallback((handler: TaskEventHandler) => {
    taskEventHandlersRef.current.add(handler);
    return () => {
      taskEventHandlersRef.current.delete(handler);
    };
  }, []);

  const registerTaskResyncHandler = useCallback((handler: TaskResyncHandler) => {
    taskResyncHandlersRef.current.add(handler);
    return () => {
      taskResyncHandlersRef.current.delete(handler);
    };
  }, []);

  const onTaskEvent = useCallback(async (event: CommittedEventDto) => {
    await Promise.all([...taskEventHandlersRef.current].map((handler) => handler(event)));
  }, []);

  const onTaskResync = useCallback(async (resetEpoch = false) => {
    await Promise.all([...taskResyncHandlersRef.current].map((handler) => handler(resetEpoch)));
  }, []);

  const onSettingsEvent = useCallback(
    (event: CommittedEventDto) => {
      if (event.event_type === "settings.updated" || event.resync.settings) {
        return refreshSettingsStrict();
      }
    },
    [refreshSettingsStrict],
  );

  const onReconnect = useCallback(() => {
    if (!restartRequiredRef.current && !reconnecting.current) setLiveUpdates("paused");
  }, []);

  const onConnected = useCallback(() => {
    streamOpened.current = true;
    reconnecting.current = false;
    if (!restartRequiredRef.current) setLiveUpdates("connected");
  }, []);

  const observeEpoch = useCallback(
    (epoch: string) => {
      if (restartRequiredRef.current) return;
      if (streamEpoch.current && streamEpoch.current !== epoch) {
        streamOpened.current = false;
        latestEdit.current = 0;
        invalidateReplay();
        unknownHistory.current.clear();
        setUndoStack([]);
        setRedoStack([]);
        resetDrafts();
        showToast("info", RESTORED_NOTICE);
      }
      streamEpoch.current = epoch;
    },
    [invalidateReplay, resetDrafts, showToast],
  );

  const onCheckpoint = useCallback(
    (epoch: string, nextRevision: number) => {
      observeEpoch(epoch);
      setRevision(nextRevision);
    },
    [observeEpoch],
  );

  const retrySync = useCallback(() => {
    if (restartRequiredRef.current || reconnecting.current) return;
    reconnecting.current = true;
    setLiveUpdates("reconnecting");
    setSyncAttempt((attempt) => attempt + 1);
  }, []);

  const onTerminalError = useCallback(() => {
    reconnecting.current = false;
    if (!restartRequiredRef.current && hasStoredToken()) setLiveUpdates("paused");
  }, []);

  const enterRestartRequired = useCallback(
    (reason: string, restored = false) => {
      if (restartRequiredRef.current) return;
      restartRequiredRef.current = true;
      setUndoStack([]);
      setRedoStack([]);
      invalidateReplay();
      resetDrafts();
      setRestartReason(restored ? `${reason} ${RESTORED_NOTICE}` : reason);
      setLiveUpdates("connected");
    },
    [invalidateReplay, resetDrafts],
  );

  // SSE is enabled once we have a token; disabled after restore restart-required cutover.
  const sseEnabled = hasStoredToken() && !restartRequired;
  const hasProjects = Boolean(catalog?.projects.length);
  const onCatalogEvent = useCallback(
    (event: CommittedEventDto) =>
      hasProjects && changesProjectProgress(event)
        ? requestCatalogResync()
        : applyCatalogEventFn(event),
    [hasProjects, requestCatalogResync, applyCatalogEventFn],
  );

  useSseSubscription(
    {
      onTaskEvent,
      onCommit: acceptCommit,
      onEpoch: observeEpoch,
      onCatalogEvent,
      onSettingsEvent,
      onTaskResync,
      onCatalogResync: requestCatalogResync,
      onSettingsResync: refreshSettingsStrict,
      onReconnect,
      onConnected,
      onCheckpoint,
      onTerminalError,
    },
    syncAttempt,
    sseEnabled,
  );

  /** Receipts may refresh visible resources, but only the stream advances its checkpoint. */
  const applyOwnCommittedEvent = useCallback(
    (event: CommittedEventDto) => {
      for (const handler of taskEventHandlersRef.current) {
        void Promise.resolve(handler(event, true)).catch(() => undefined);
      }
      if (
        event.resync.catalog ||
        (hasProjects && changesProjectProgress(event)) ||
        event.affected.project_ids?.length ||
        event.affected.section_ids?.length ||
        event.affected.tag_ids?.length ||
        event.affected.template_ids?.length ||
        event.affected.saved_filter_ids?.length
      ) {
        void requestCatalogResync().catch(() => undefined);
      }
      if (event.event_type === "settings.updated" || event.resync.settings) {
        void refreshSettings();
      }
    },
    [hasProjects, requestCatalogResync, refreshSettings],
  );

  /** One coalesced task + catalog resync after ambiguous network failure. */
  const resyncAfterOutcomeUnknown = useCallback(() => {
    void onTaskResync().catch(() => undefined);
    void requestCatalogResync().catch(() => undefined);
  }, [onTaskResync, requestCatalogResync]);

  const saveSettings = useCallback(
    async (patch: PatchSettingsRequest): Promise<MutationResponse> => {
      const outcome = await runRaw((operationId) => patchSettings(patch, operationId), {
        onConfirmed: ({ event }, fromStream) => {
          invalidateRedo(event.revision);
          if (!fromStream) applyOwnCommittedEvent(event);
        },
        onOutcomeUnknown: () => {
          resyncAfterOutcomeUnknown();
          void refreshSettings();
        },
      });
      if (outcome.status === "rejected") throw outcome.error;
      if (outcome.status === "outcome-unknown") throw new NetworkError(UNCONFIRMED_SAVE, false);
      // Appearance is applied from confirmed settings, never from the user's draft.
      await refreshSettings();
      return outcome.receipt;
    },
    [applyOwnCommittedEvent, invalidateRedo, refreshSettings, resyncAfterOutcomeUnknown, runRaw],
  );

  const submitMutation = useCallback(
    (execute: ExecuteMutation, options?: MutationOptions): Promise<MutationOutcome> =>
      runRaw(execute, {
        replay: options?.replay,
        scope: options?.scope,
        onExpired: options?.onExpired,
        onOutcomeUnknown: (operationId) => {
          resyncAfterOutcomeUnknown();
          void options?.onOutcomeUnknown?.(operationId);
        },
        onConfirmed: (receipt, fromStream) => {
          const { event } = receipt;
          invalidateRedo(event.revision);
          const label = options?.undoLabel;
          if (label) {
            setUndoStack((prev) =>
              addHistory(prev, {
                operationId: event.operation_id,
                revision: event.revision,
                label,
              }),
            );
          }
          if (event.event_type === "task.created" && pristineWorkspace) dismissGettingStarted();

          const notice =
            typeof options?.successToast === "function"
              ? options.successToast(receipt)
              : options?.successToast
                ? { message: options.successToast }
                : null;
          if (notice) {
            showToast("success", notice.message, {
              href: notice.href,
              hrefLabel: notice.hrefLabel,
              undoOperationId: label ? event.operation_id : undefined,
            });
          }
          if (!fromStream) applyOwnCommittedEvent(event);
          options?.onConfirmed?.(receipt);
        },
      }),
    [
      applyOwnCommittedEvent,
      dismissGettingStarted,
      invalidateRedo,
      pristineWorkspace,
      resyncAfterOutcomeUnknown,
      runRaw,
      showToast,
    ],
  );

  const retryMutation = useCallback(
    (operationId: string) => retryRaw(operationId, resyncAfterOutcomeUnknown),
    [retryRaw, resyncAfterOutcomeUnknown],
  );

  const runMutation = useCallback(
    async (
      execute: ExecuteMutation,
      options?: MutationOptions,
    ): Promise<MutationResponse | null> => {
      const outcome = await submitMutation(execute, options);
      if (outcome.status === "confirmed") return outcome.receipt;
      if (!getMutationAuthority().accepting) return null;
      if (options?.undoLabel && !options.onOutcomeUnknown) {
        showToast(
          "error",
          `${options.undoLabel}: ${
            outcome.status === "rejected" ? formatMutationError(outcome.error) : UNCONFIRMED_SAVE
          }`,
          { durationMs: outcome.status === "outcome-unknown" ? null : undefined },
        );
      }
      return null;
    },
    [getMutationAuthority, showToast, submitMutation],
  );

  const changeHistory = useCallback(
    async (direction: "undo" | "redo", targetId?: string) => {
      const undoing = direction === "undo";
      const stack = undoing ? undoStackRef.current : redoStackRef.current;
      const entry = targetId ? stack.find((item) => item.operationId === targetId) : stack[0];
      if (!entry || historyInFlight.current.has(entry.operationId)) return;
      const { operationId: sourceId, label } = entry;
      const verb = undoing ? "Undo" : "Redo";
      if (unknownHistory.current.has(sourceId)) {
        showToast("error", `${verb} ${label}: ${UNCONFIRMED_SAVE}`);
        return;
      }
      historyInFlight.current.add(sourceId);
      let outcome: MutationOutcome;
      try {
        outcome = await runRaw(
          (operationId, epoch) => undoOperation(sourceId, operationId, epoch),
          {
            scope: getMutationScope() ?? undefined,
            onOutcomeUnknown: resyncAfterOutcomeUnknown,
            onConfirmed: ({ event }, fromStream) => {
              unknownHistory.current.delete(sourceId);
              const from = undoing ? setUndoStack : setRedoStack;
              const to = undoing ? setRedoStack : setUndoStack;
              from((prev) => prev.filter((item) => item.operationId !== sourceId));
              if (!undoing || event.revision > latestEdit.current) {
                to((prev) =>
                  addHistory(prev, {
                    operationId: event.operation_id,
                    revision: event.revision,
                    label,
                  }),
                );
              }
              showToast("info", `${undoing ? "Undone" : "Redone"}: ${label}`);
              if (!fromStream) applyOwnCommittedEvent(event);
            },
          },
        );
      } finally {
        historyInFlight.current.delete(sourceId);
      }
      if (outcome.status !== "confirmed" && getMutationAuthority().accepting) {
        if (outcome.status === "outcome-unknown") {
          for (const id of unknownHistory.current) {
            if (
              !undoStackRef.current.some((item) => item.operationId === id) &&
              !redoStackRef.current.some((item) => item.operationId === id)
            )
              unknownHistory.current.delete(id);
          }
          unknownHistory.current.add(sourceId);
        }
        showToast(
          "error",
          `${verb} ${label}: ${
            outcome.status === "rejected" ? formatMutationError(outcome.error) : UNCONFIRMED_SAVE
          }`,
          { durationMs: outcome.status === "outcome-unknown" ? null : undefined },
        );
      }
    },
    [
      applyOwnCommittedEvent,
      getMutationAuthority,
      getMutationScope,
      resyncAfterOutcomeUnknown,
      runRaw,
      showToast,
    ],
  );

  const undo = useCallback(
    (sourceOperationId?: string) => changeHistory("undo", sourceOperationId),
    [changeHistory],
  );
  const redo = useCallback(() => changeHistory("redo"), [changeHistory]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      catalog,
      catalogLoading,
      catalogError,
      refreshCatalog,
      pristineWorkspace,
      showGettingStarted: pristineWorkspace && !dismissedGettingStarted,
      dismissGettingStarted,
      mutationOperations,
      getMutationScope,
      retryMutation,
      forgetMutation,
      undoStack,
      redoStack,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      undo,
      redo,
      toasts,
      showToast,
      dismissToast,
      liveUpdates,
      retrySync,
      enterRestartRequired,
      restartRequired,
      restartReason,
      registerTaskEventHandler,
      registerTaskResyncHandler,
      refreshTaskViews: onTaskResync,
      runMutation,
      submitMutation,
      settings,
      settingsLoading,
      settingsError,
      refreshSettings,
      saveSettings,
      revision,
    }),
    [
      catalog,
      catalogLoading,
      catalogError,
      refreshCatalog,
      pristineWorkspace,
      dismissedGettingStarted,
      dismissGettingStarted,
      mutationOperations,
      getMutationScope,
      retryMutation,
      forgetMutation,
      undoStack,
      redoStack,
      undo,
      redo,
      toasts,
      showToast,
      dismissToast,
      liveUpdates,
      retrySync,
      enterRestartRequired,
      restartRequired,
      restartReason,
      registerTaskEventHandler,
      registerTaskResyncHandler,
      onTaskResync,
      runMutation,
      submitMutation,
      settings,
      settingsLoading,
      settingsError,
      refreshSettings,
      saveSettings,
      revision,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      <FormDraftProvider key={draftGeneration}>{children}</FormDraftProvider>
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within WorkspaceProvider");
  }
  return ctx;
}
