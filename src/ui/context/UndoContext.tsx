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
}

interface UndoContextValue {
  undoManager: UndoManager;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  toast: ToastInfo | null;
  dismissToast: () => void;
  showToast: (
    message: string,
    action?: { label: string; onClick: () => void | Promise<void> },
  ) => void;
}

const UndoContext = createContext<UndoContextValue | null>(null);

export function UndoProvider({ children }: { children: ReactNode }) {
  const [undoManager] = useState(() => new UndoManager());
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [toastQueue, setToastQueue] = useState<ToastInfo[]>([]);
  const nextToastId = useRef(0);

  // Subscribe to undo manager changes
  useEffect(() => {
    return undoManager.subscribe(() => {
      setCanUndo(undoManager.canUndo());
      setCanRedo(undoManager.canRedo());
    });
  }, [undoManager]);

  const enqueueToast = useCallback(
    (message: string, action?: { label: string; onClick: () => void | Promise<void> }) => {
      const id = `toast-${++nextToastId.current}`;
      const activeElement = document.activeElement;
      const returnFocusTarget =
        activeElement instanceof HTMLElement && activeElement !== document.body
          ? activeElement
          : null;
      setToastQueue((current) => [
        ...current,
        {
          id,
          message,
          actionLabel: action?.label,
          onAction: action?.onClick,
          returnFocusTarget,
        },
      ]);
    },
    [],
  );

  const dismissToast = useCallback(() => {
    setToastQueue((current) => current.slice(1));
  }, []);

  const showToast = useCallback(
    (message: string, action?: { label: string; onClick: () => void | Promise<void> }) => {
      enqueueToast(message, action);
    },
    [enqueueToast],
  );

  const undo = useCallback(async () => {
    const action = await undoManager.undo();
    if (action) {
      enqueueToast(`Undone: ${action.description}`, {
        label: "Redo",
        onClick: () => undoManager.redo().then(() => undefined),
      });
    }
  }, [enqueueToast, undoManager]);

  const redo = useCallback(async () => {
    const action = await undoManager.redo();
    if (action) {
      enqueueToast(`Redone: ${action.description}`);
    }
  }, [enqueueToast, undoManager]);

  const toast = toastQueue[0] ?? null;
  const value = useMemo(
    () => ({ undoManager, undo, redo, canUndo, canRedo, toast, dismissToast, showToast }),
    [undoManager, undo, redo, canUndo, canRedo, toast, dismissToast, showToast],
  );

  return <UndoContext.Provider value={value}>{children}</UndoContext.Provider>;
}

export function useUndoContext(): UndoContextValue {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error("useUndoContext must be used within UndoProvider");
  return ctx;
}
