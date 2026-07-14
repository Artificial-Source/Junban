import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  focusAfterRecoveryNoticeRemoval,
  RecoveryNoticePortal,
} from "../context/RecoveryNoticeContext.js";

function boundedActionError(error: unknown): string {
  const raw =
    error instanceof Error && error.message ? error.message : "The action could not be completed.";
  const detail = raw.length > 160 ? `${raw.slice(0, 157)}…` : raw;
  return `${detail} Try again.`;
}

interface ToastProps {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  onDismiss: (id: string) => void;
  onActionPendingChange?: (id: string, pending: boolean) => void;
  duration?: number;
  returnFocusTarget?: HTMLElement | null;
}

export function Toast({
  id,
  message,
  actionLabel,
  onAction,
  onDismiss,
  onActionPendingChange,
  duration = 5000,
  returnFocusTarget,
}: ToastProps) {
  const toastRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const actionPendingRef = useRef(false);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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

  const dismissFromControl = useCallback(
    (focusWasInsideToast = toastRef.current?.contains(document.activeElement) ?? false) => {
      if (actionPendingRef.current) return;
      onDismiss(id);
      if (focusWasInsideToast) {
        focusAfterRecoveryNoticeRemoval(returnFocusRef.current);
      }
    },
    [id, onDismiss],
  );

  useEffect(() => {
    if (actionLabel && onAction) return;
    const timer = setTimeout(() => dismissFromControl(), duration);
    return () => clearTimeout(timer);
  }, [actionLabel, dismissFromControl, duration, onAction]);

  const handleAction = async () => {
    if (!onAction || actionPendingRef.current) return;
    actionPendingRef.current = true;
    setActionPending(true);
    onActionPendingChange?.(id, true);
    setActionError(null);
    const focusWasInsideToast = toastRef.current?.contains(document.activeElement) ?? false;
    try {
      await onAction();
      actionPendingRef.current = false;
      setActionPending(false);
      onActionPendingChange?.(id, false);
      dismissFromControl(focusWasInsideToast);
    } catch (error) {
      actionPendingRef.current = false;
      setActionPending(false);
      onActionPendingChange?.(id, false);
      setActionError(boundedActionError(error));
      requestAnimationFrame(() => {
        toastRef.current
          ?.querySelector<HTMLButtonElement>("[data-toast-action]")
          ?.focus({ preventScroll: true });
      });
    }
  };

  return (
    <RecoveryNoticePortal>
      <div
        ref={toastRef}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        aria-busy={actionPending || undefined}
        data-toast-id={id}
        className="pointer-events-auto fixed bottom-[calc(var(--height-bottom-nav)+1rem)] left-1/2 z-50 flex items-center gap-3 rounded-lg bg-on-surface px-4 py-2.5 text-sm text-surface shadow-lg animate-toast-in md:bottom-16"
      >
        <span>{message}</span>
        {actionError && (
          <span className="max-w-64 text-xs font-medium text-surface">{actionError}</span>
        )}
        {actionLabel && onAction && (
          <button
            type="button"
            data-toast-action
            onClick={() => void handleAction()}
            disabled={actionPending}
            className="rounded border border-surface px-1.5 py-0.5 font-medium text-surface underline transition-colors hover:bg-surface hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface disabled:cursor-wait disabled:opacity-60"
          >
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          onClick={() => dismissFromControl()}
          aria-label="Dismiss notification"
          disabled={actionPending}
          className="ml-1 rounded text-surface transition-colors hover:bg-surface hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface disabled:cursor-wait disabled:opacity-60"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </RecoveryNoticePortal>
  );
}
