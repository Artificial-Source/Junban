/**
 * Toast notifications with live-region semantics.
 * Auto-dismiss after a configurable timeout, except errors; manual dismiss always available.
 * An identical toast refreshes the one on screen instead of stacking, and at most MAX_TOASTS show.
 * Optional action (e.g. Smart Nudge Dismiss) uses the inverted legacy surface.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, AlertCircle, Info, X, Undo2 } from "lucide-react";

export type ToastKind = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastEntry {
  id: string;
  kind: ToastKind;
  message: string;
  /** How many times this exact toast was raised while it was on screen. */
  count: number;
  undoOperationId?: string | null;
  /** Optional primary action (e.g. Dismiss for nudges). */
  action?: ToastAction | null;
  /** Optional href rendered as a link beside the message. */
  href?: string | null;
  hrefLabel?: string | null;
  /**
   * Auto-dismiss ms; null disables auto-dismiss. Default 4000, 8000 while Undo is offered, and
   * null for errors.
   */
  durationMs?: number | null;
  /** Inverted surface used by Smart Nudge / legacy action toasts. */
  inverted?: boolean;
}

const DEFAULT_DURATION_MS = 4000;
// Undo has to be read and reached before it goes; touch devices have no Ctrl+Z to fall back on.
const UNDO_DURATION_MS = 8000;
/** Advice that is only true for a moment ("wait for the workspace to connect") is not an error to keep. */
export const GUIDANCE_DURATION_MS = 6000;
/** A stack taller than this covers the page, and the older entries have been seen. */
export const MAX_TOASTS = 3;

let nextToastId = 0;

export type ShowToastOptions = {
  undoOperationId?: string | null;
  action?: ToastAction | null;
  href?: string | null;
  hrefLabel?: string | null;
  durationMs?: number | null;
  inverted?: boolean;
};

function sameToast(a: ToastEntry, kind: ToastKind, message: string, options: ShowToastOptions) {
  return (
    a.kind === kind &&
    a.message === message &&
    (a.undoOperationId ?? null) === (options.undoOperationId ?? null) &&
    (a.href ?? null) === (options.href ?? null) &&
    (a.action?.label ?? null) === (options.action?.label ?? null)
  );
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  // `show` must hand back the id of the toast that ends up on screen, so it reads the list directly.
  const current = useRef<ToastEntry[]>([]);
  const commit = useCallback((next: ToastEntry[]) => {
    current.current = next;
    setToasts(next);
  }, []);

  const dismiss = useCallback(
    (id: string) => commit(current.current.filter((t) => t.id !== id)),
    [commit],
  );

  const show = useCallback(
    (kind: ToastKind, message: string, options?: string | null | ShowToastOptions) => {
      const normalized: ShowToastOptions =
        typeof options === "string" || options === null || options === undefined
          ? { undoOperationId: options }
          : options;
      const existing = current.current.find((t) => sameToast(t, kind, message, normalized));
      const entry: ToastEntry = {
        id: existing?.id ?? `toast-${++nextToastId}`,
        kind,
        message,
        count: (existing?.count ?? 0) + 1,
        undoOperationId: normalized.undoOperationId,
        action: normalized.action,
        href: normalized.href,
        hrefLabel: normalized.hrefLabel,
        durationMs: normalized.durationMs,
        inverted: normalized.inverted,
      };
      const next = existing
        ? current.current.map((t) => (t === existing ? entry : t))
        : [...current.current, entry];
      commit(next.slice(-MAX_TOASTS));
      return entry.id;
    },
    [commit],
  );

  return { toasts, show, dismiss };
}

export type ToastContainerProps = {
  toasts: ToastEntry[];
  onDismiss: (id: string) => void;
  onUndo?: (operationId: string) => void;
  onFollowHref?: (href: string) => void;
};

export function ToastContainer({ toasts, onDismiss, onUndo, onFollowHref }: ToastContainerProps) {
  function renderToast(toast: ToastEntry) {
    return (
      <ToastItem
        key={toast.id}
        toast={toast}
        onDismiss={onDismiss}
        onUndo={onUndo}
        onFollowHref={onFollowHref}
      />
    );
  }
  return (
    <div className="toast-stack pointer-events-none fixed bottom-[calc(var(--height-bottom-nav)+var(--junban-safe-area-bottom)+.5rem)] left-1/2 z-[60] flex w-full max-w-md -translate-x-1/2 flex-col items-center gap-2 px-4 md:bottom-16">
      <div
        className="flex w-full flex-col items-center gap-2"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {toasts.filter((toast) => !toast.action).map(renderToast)}
      </div>
      {toasts.filter((toast) => toast.action).map(renderToast)}
    </div>
  );
}

function ToastItem({
  toast,
  onDismiss,
  onUndo,
  onFollowHref,
}: {
  toast: ToastEntry;
  onDismiss: (id: string) => void;
  onUndo?: (operationId: string) => void;
  onFollowHref?: (href: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  // An error stays until dismissed: nobody should lose the reason something failed to a timer.
  const lifetime =
    toast.durationMs !== undefined
      ? toast.durationMs
      : toast.kind === "error"
        ? null
        : toast.undoOperationId
          ? UNDO_DURATION_MS
          : DEFAULT_DURATION_MS;
  const remaining = useRef(lifetime);
  const raised = useRef(toast.count);
  const inverted = Boolean(toast.inverted || toast.action);

  useEffect(() => {
    // Raised again while visible: the same message gets its full time back.
    if (raised.current !== toast.count) {
      raised.current = toast.count;
      remaining.current = lifetime;
    }
    if (remaining.current === null || paused) return;
    const started = performance.now();
    const timer = setTimeout(() => onDismiss(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, (remaining.current ?? 0) - (performance.now() - started));
    };
  }, [toast.id, toast.count, lifetime, paused, onDismiss]);

  const Icon =
    toast.kind === "success" ? CheckCircle2 : toast.kind === "error" ? AlertCircle : Info;
  const iconColor =
    toast.kind === "success"
      ? "text-(color:--text-color-success)"
      : toast.kind === "error"
        ? "text-(color:--text-color-error)"
        : "text-on-surface-muted";

  return (
    <div
      role={toast.action ? "alert" : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      className={
        inverted
          ? "pointer-events-auto flex w-auto flex-wrap items-center gap-x-3 rounded-lg bg-on-surface px-4 py-2.5 text-sm text-surface shadow-lg animate-toast-in"
          : "pointer-events-auto flex w-full flex-wrap items-center gap-x-2 rounded-lg border border-border bg-surface px-4 py-2 shadow-lg animate-toast-in"
      }
    >
      {!inverted && <Icon size={16} className={`flex-shrink-0 ${iconColor}`} aria-hidden="true" />}
      <span
        className={`min-w-0 flex-1 wrap-break-word text-sm ${inverted ? "text-surface" : "text-on-surface"}`}
      >
        {toast.message}
        {toast.count > 1 && (
          <span className="ml-1.5 text-xs tabular-nums opacity-70">×{toast.count}</span>
        )}
      </span>
      {toast.href && (
        <a
          href={toast.href}
          onClick={(event) => {
            if (
              !onFollowHref ||
              !toast.href ||
              event.defaultPrevented ||
              event.button !== 0 ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            onFollowHref(toast.href);
          }}
          className="inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium text-accent-foreground underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
        >
          {toast.hrefLabel ?? "Open"}
        </a>
      )}
      {toast.undoOperationId && onUndo && (
        <button
          type="button"
          onClick={() => {
            onUndo(toast.undoOperationId!);
            onDismiss(toast.id);
          }}
          className="flex min-h-11 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-action/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
        >
          <Undo2 size={12} aria-hidden="true" />
          Undo
        </button>
      )}
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}
          className="min-h-11 rounded border border-surface px-2 py-0.5 font-medium text-surface underline transition-colors hover:bg-surface hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface md:min-h-8"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className={
          inverted
            ? "ml-1 flex size-11 items-center justify-center rounded text-surface transition-colors hover:bg-surface hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface md:size-auto md:p-1"
            : "flex size-11 shrink-0 items-center justify-center rounded-md text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:size-auto md:p-1"
        }
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
