import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

interface ToastProps {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  onDismiss: (id: string) => void;
  duration?: number;
  returnFocusTarget?: HTMLElement | null;
}

export function Toast({
  id,
  message,
  actionLabel,
  onAction,
  onDismiss,
  duration = 5000,
  returnFocusTarget,
}: ToastProps) {
  const toastRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const actionPendingRef = useRef(false);
  const [actionPending, setActionPending] = useState(false);

  useEffect(() => {
    if (returnFocusTarget?.isConnected) {
      returnFocusRef.current = returnFocusTarget;
      return;
    }
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== document.body) {
      returnFocusRef.current = activeElement;
    }
  }, [returnFocusTarget]);

  useEffect(() => {
    if (actionLabel && onAction) return;
    const timer = setTimeout(() => onDismiss(id), duration);
    return () => clearTimeout(timer);
  }, [actionLabel, duration, id, onAction, onDismiss]);

  const dismissFromControl = (
    focusWasInsideToast = toastRef.current?.contains(document.activeElement) ?? false,
  ) => {
    onDismiss(id);
    if (!focusWasInsideToast) return;

    globalThis.setTimeout(() => {
      const returnTarget = returnFocusRef.current;
      const activeElement = document.activeElement;
      const focusNeedsFallback =
        activeElement == null || activeElement === document.body || !activeElement.isConnected;
      if (focusNeedsFallback && returnTarget?.isConnected) {
        returnTarget.focus({ preventScroll: true });
      }
    }, 0);
  };

  const handleAction = async () => {
    if (!onAction || actionPendingRef.current) return;
    actionPendingRef.current = true;
    setActionPending(true);
    const focusWasInsideToast = toastRef.current?.contains(document.activeElement) ?? false;
    try {
      await onAction();
    } finally {
      dismissFromControl(focusWasInsideToast);
    }
  };

  return (
    <div
      ref={toastRef}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      aria-busy={actionPending || undefined}
      data-toast-id={id}
      className="fixed bottom-[calc(var(--height-bottom-nav)+1rem)] md:bottom-16 left-1/2 z-50 flex items-center gap-3 px-4 py-2.5 bg-on-surface text-surface rounded-lg shadow-lg text-sm animate-toast-in"
    >
      <span>{message}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={handleAction}
          disabled={actionPending}
          className="font-medium text-accent hover:text-accent-hover underline disabled:cursor-wait disabled:opacity-60"
        >
          {actionLabel}
        </button>
      )}
      <button
        type="button"
        onClick={() => dismissFromControl()}
        aria-label="Dismiss notification"
        className="ml-1 text-surface/60 hover:text-surface transition-colors"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
