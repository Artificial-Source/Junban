import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { UndoManager } from "../../core/undo.js";

export interface ToastInfo {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  returnFocusTarget?: HTMLElement | null;
  /** Present only for a redo action bound to one exact undo stack entry. */
  undoToken?: number;
}

interface UndoContextValue {
  undoManager: UndoManager;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  toast: ToastInfo | null;
  dismissToast: (id: string) => void;
  setToastActionPending: (id: string, pending: boolean) => void;
  /** Enqueues synchronously and returns the stable ID after React accepts the queue update. */
  showToast: (
    message: string,
    action?: { label: string; onClick: () => void | Promise<void> },
  ) => string;
}

const UndoContext = createContext<UndoContextValue | null>(null);

export function UndoProvider({ children }: { children: ReactNode }) {
  const [undoManager] = useState(() => new UndoManager());
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [toastQueue, setToastQueue] = useState<ToastInfo[]>([]);
  const nextToastId = useRef(0);
  const pendingToastIds = useRef(new Set<string>());

  // Subscribe to undo manager changes and discard any redo toast whose exact entry is no longer valid.
  useEffect(() => {
    return undoManager.subscribe(() => {
      setCanUndo(undoManager.canUndo());
      setCanRedo(undoManager.canRedo());
      const currentRedoToken = undoManager.peekRedo()?.token;
      setToastQueue((current) =>
        current.filter(
          (queuedToast) =>
            pendingToastIds.current.has(queuedToast.id) ||
            queuedToast.undoToken === undefined ||
            queuedToast.undoToken === currentRedoToken,
        ),
      );
    });
  }, [undoManager]);

  const enqueueToast = useCallback(
    (
      message: string,
      action?: { label: string; onClick: () => void | Promise<void> },
      undoToken?: number,
    ): string => {
      const id = `toast-${++nextToastId.current}`;
      const activeElement = document.activeElement;
      const returnFocusTarget =
        activeElement instanceof HTMLElement && activeElement !== document.body
          ? activeElement
          : null;
      const nextToast: ToastInfo = {
        id,
        message,
        actionLabel: action?.label,
        onAction: action?.onClick,
        returnFocusTarget,
        undoToken,
      };
      setToastQueue((current) => {
        if (undoToken === undefined) return [...current, nextToast];

        const firstUndoIndex = current.findIndex(
          (queuedToast) =>
            queuedToast.undoToken !== undefined && !pendingToastIds.current.has(queuedToast.id),
        );
        if (firstUndoIndex === -1) return [...current, nextToast];

        return current.flatMap((queuedToast, index) => {
          if (queuedToast.undoToken === undefined) return [queuedToast];
          return index === firstUndoIndex ? [nextToast] : [];
        });
      });
      return id;
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    if (pendingToastIds.current.has(id)) return;
    setToastQueue((current) => current.filter((queuedToast) => queuedToast.id !== id));
  }, []);

  const setToastActionPending = useCallback((id: string, pending: boolean) => {
    if (pending) pendingToastIds.current.add(id);
    else pendingToastIds.current.delete(id);
  }, []);

  const showToast = useCallback(
    (message: string, action?: { label: string; onClick: () => void | Promise<void> }) =>
      enqueueToast(message, action),
    [enqueueToast],
  );

  const undo = useCallback(async () => {
    const entry = await undoManager.undoWithToken();
    if (entry && undoManager.peekRedo()?.token === entry.token) {
      enqueueToast(
        `Undone: ${entry.action.description}`,
        {
          label: "Redo",
          onClick: async () => {
            const redoneEntry = await undoManager.redoWithToken(entry.token);
            if (!redoneEntry) throw new Error("This redo action is no longer available.");
            enqueueToast(`Redone: ${redoneEntry.action.description}`);
          },
        },
        entry.token,
      );
    }
  }, [enqueueToast, undoManager]);

  const redo = useCallback(async () => {
    const entry = await undoManager.redoWithToken();
    if (entry) {
      enqueueToast(`Redone: ${entry.action.description}`);
    }
  }, [enqueueToast, undoManager]);

  const toast = toastQueue[0] ?? null;
  const value = useMemo(
    () => ({
      undoManager,
      undo,
      redo,
      canUndo,
      canRedo,
      toast,
      dismissToast,
      setToastActionPending,
      showToast,
    }),
    [
      undoManager,
      undo,
      redo,
      canUndo,
      canRedo,
      toast,
      dismissToast,
      setToastActionPending,
      showToast,
    ],
  );

  return <UndoContext.Provider value={value}>{children}</UndoContext.Provider>;
}

export function useUndoContext(): UndoContextValue {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error("useUndoContext must be used within UndoProvider");
  return ctx;
}
