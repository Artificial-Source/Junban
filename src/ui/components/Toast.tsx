import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface ToastProps {
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  onDismiss: () => void;
  duration?: number;
  returnFocusTarget?: HTMLElement | null;
}

export function Toast({
  message,
  actionLabel,
  onAction,
  onDismiss,
  duration = 5000,
  returnFocusTarget,
}: ToastProps) {
  const toastRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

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
    const timer = setTimeout(onDismiss, duration);
    return () => clearTimeout(timer);
  }, [actionLabel, duration, onAction, onDismiss]);

  const dismissFromControl = () => {
    const focusWasInsideToast = toastRef.current?.contains(document.activeElement) ?? false;
    onDismiss();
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
    try {
      await onAction?.();
    } finally {
      dismissFromControl();
    }
  };

  return (
    <div
      ref={toastRef}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      className="fixed bottom-[calc(var(--height-bottom-nav)+1rem)] md:bottom-16 left-1/2 z-50 flex items-center gap-3 px-4 py-2.5 bg-on-surface text-surface rounded-lg shadow-lg text-sm animate-toast-in"
    >
      <span>{message}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={handleAction}
          className="font-medium text-accent hover:text-accent-hover underline"
        >
          {actionLabel}
        </button>
      )}
      <button
        type="button"
        onClick={dismissFromControl}
        aria-label="Dismiss notification"
        className="ml-1 text-surface/60 hover:text-surface transition-colors"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
