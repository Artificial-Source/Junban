import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { desktop, isDesktop } from "./bridge";
import { useDesktopStatus } from "./DesktopStatus";

const buttonClass =
  "grid h-8 min-w-9 place-items-center px-2 text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:opacity-50";

const resizeGrips = [
  ["resizeNorth", "inset-x-2 top-0 h-1 cursor-n-resize"],
  ["resizeNorthEast", "right-0 top-0 size-2 cursor-ne-resize"],
  ["resizeEast", "inset-y-2 right-0 w-1 cursor-e-resize"],
  ["resizeSouthEast", "bottom-0 right-0 size-2 cursor-se-resize"],
  ["resizeSouth", "inset-x-2 bottom-0 h-1 cursor-s-resize"],
  ["resizeSouthWest", "bottom-0 left-0 size-2 cursor-sw-resize"],
  ["resizeWest", "inset-y-2 left-0 w-1 cursor-w-resize"],
  ["resizeNorthWest", "left-0 top-0 size-2 cursor-nw-resize"],
] as const;

const dragThreshold = 4;

type WindowAction = Parameters<typeof desktop.windowAction>[0];

type FrameProps = { children: ReactNode; showSkipLink: boolean };

function NativeWindowFrame({ children, showSkipLink }: FrameProps) {
  const platform = useDesktopStatus()?.status?.platform;
  const customFrame = platform === "linux" || platform === "windows";
  const [maximized, setMaximized] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stateRevision = useRef(0);
  const pendingDrag = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!customFrame) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      try {
        const stop = await desktop.onWindowState((next) => {
          if (disposed) return;
          stateRevision.current++;
          setMaximized(next);
        });
        if (disposed) {
          stop();
          return;
        }
        unsubscribe = stop;
        const revision = stateRevision.current;
        const next = await desktop.windowAction("state");
        if (!disposed && stateRevision.current === revision) setMaximized(next);
      } catch (err) {
        if (!disposed)
          setError(err instanceof Error ? err.message : "Could not read the window state.");
      }
    })();
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [customFrame]);

  async function act(action: WindowAction) {
    setError(null);
    const revision = stateRevision.current;
    try {
      const next = await desktop.windowAction(action);
      if (action === "toggleMaximize" && revision === stateRevision.current) setMaximized(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the window.");
    }
  }

  const maximizeLabel = maximized ? "Restore window" : "Maximize window";
  return (
    <div className="relative flex h-dvh flex-col bg-surface">
      {showSkipLink && (
        <a
          href="#main-content"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById("main-content")?.focus();
          }}
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[90] focus:rounded-lg focus:bg-accent-action focus:px-4 focus:py-2 focus:text-sm focus:text-on-accent-action"
        >
          Skip to main content
        </a>
      )}
      <header
        aria-label="Junban window controls"
        data-desktop-titlebar
        className="relative z-[70] flex h-(--desktop-titlebar-height) shrink-0 items-center border-b border-border bg-surface-secondary text-on-surface"
      >
        <div
          className={`flex h-full min-w-0 flex-1 touch-none items-center gap-1.5 select-none ${customFrame ? "pl-3" : "pl-20"}`}
          onPointerDown={(event) => {
            if (!platform || !event.isPrimary || event.button !== 0) return;
            const { pointerId, clientX: x, clientY: y } = event;
            event.currentTarget.setPointerCapture(pointerId);
            pendingDrag.current = { pointerId, x, y };
          }}
          onPointerMove={(event) => {
            const start = pendingDrag.current;
            if (!start || start.pointerId !== event.pointerId || !(event.buttons & 1)) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (dx * dx + dy * dy < dragThreshold * dragThreshold) return;
            pendingDrag.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
            // The OS takes over the pointer here, so don't call it for a click.
            void act("drag");
          }}
          onLostPointerCapture={(event) => {
            if (pendingDrag.current?.pointerId === event.pointerId) pendingDrag.current = null;
          }}
          onDoubleClick={(event) => {
            if (platform && event.button === 0) void act("toggleMaximize");
          }}
        >
          <img
            src="/images/logo.svg"
            alt=""
            draggable={false}
            className="pointer-events-none size-4"
          />
          <span className="pointer-events-none truncate text-xs font-semibold">Junban</span>
        </div>
        <button type="button" className={`${buttonClass} text-xs`} onClick={() => void act("quit")}>
          Quit Junban
        </button>
        {customFrame && (
          <>
            <button
              type="button"
              aria-label="Minimize window"
              title="Minimize window"
              className={buttonClass}
              onClick={() => void act("minimize")}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={maximizeLabel}
              title={maximizeLabel}
              className={buttonClass}
              onClick={() => void act("toggleMaximize")}
            >
              {maximized ? (
                <Copy size={12} aria-hidden="true" />
              ) : (
                <Square size={12} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              aria-label="Close window"
              title="Close window"
              className={buttonClass}
              onClick={() => void act("close")}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </>
        )}
      </header>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-1 text-xs text-error">
          {error}
        </p>
      )}
      <div className="min-h-0 flex-1 contain-layout [--desktop-workspace-height:100%]">
        {children}
      </div>
      {customFrame &&
        maximized === false &&
        resizeGrips.map(([action, className]) => (
          <div
            key={action}
            aria-hidden="true"
            className={`absolute z-[80] ${className}`}
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              void act(action);
            }}
          />
        ))}
    </div>
  );
}

export function DesktopWindowFrame(props: FrameProps) {
  return isDesktop() ? <NativeWindowFrame {...props} /> : props.children;
}
