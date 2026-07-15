import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const RecoveryNoticeHostContext = createContext<HTMLElement | null>(null);

const FOCUSABLE_SELECTOR =
  'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

function isActiveTrap(element: HTMLElement): boolean {
  if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function effectiveZIndex(element: HTMLElement): number {
  let current: HTMLElement | null = element;
  let value = 0;
  while (current) {
    const candidate = Number.parseInt(window.getComputedStyle(current).zIndex, 10);
    if (Number.isFinite(candidate)) value = Math.max(value, candidate);
    current = current.parentElement;
  }
  return value;
}

/**
 * Returns the exact active keyboard scope. Descendants beat their ancestors;
 * unrelated traps use their effective stacking level and then DOM order.
 */
export function findTopmostFocusTrap(): HTMLElement | null {
  const traps = Array.from(
    document.querySelectorAll<HTMLElement>('[data-focus-trap-active="true"]'),
  ).filter(isActiveTrap);

  return traps.reduce<HTMLElement | null>((topmost, candidate) => {
    if (!topmost) return candidate;
    if (topmost.contains(candidate)) return candidate;
    if (candidate.contains(topmost)) return topmost;
    return effectiveZIndex(candidate) >= effectiveZIndex(topmost) ? candidate : topmost;
  }, null);
}

function isStableFocusTarget(element: HTMLElement, scope?: HTMLElement): boolean {
  if (!element.isConnected || element === document.body) return false;
  if (scope && !scope.contains(element)) return false;
  if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function focusFirstStableTarget(candidates: HTMLElement[], scope?: HTMLElement): boolean {
  for (const candidate of candidates) {
    if (!isStableFocusTarget(candidate, scope)) continue;
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) return true;
  }
  return false;
}

/**
 * Repairs focus after a recovery control is removed. The current topmost trap
 * always wins over an earlier origin, preventing focus from escaping to an
 * inert background. With no trap, a still-valid origin is restored only when
 * removal left focus without a usable destination.
 */
export function focusAfterRecoveryNoticeRemoval(returnFocusTarget?: HTMLElement | null): void {
  globalThis.setTimeout(() => {
    const activeElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const activeTrap = findTopmostFocusTrap();

    if (activeTrap) {
      if (activeElement && isStableFocusTarget(activeElement, activeTrap)) return;

      const candidates = Array.from(
        activeTrap.querySelectorAll<HTMLElement>(
          `[data-recovery-focus-fallback], [data-autofocus], ${FOCUSABLE_SELECTOR}`,
        ),
      );
      const focusedChild = focusFirstStableTarget(
        candidates.filter((candidate) => !candidate.closest("[data-recovery-notice-host]")),
        activeTrap,
      );
      if (!focusedChild) focusFirstStableTarget([activeTrap], activeTrap);
      return;
    }

    if (activeElement && isStableFocusTarget(activeElement)) return;
    if (returnFocusTarget && focusFirstStableTarget([returnFocusTarget])) {
      return;
    }

    const globalCandidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-recovery-focus-fallback], #main-content, ${FOCUSABLE_SELECTOR}`,
      ),
    );
    focusFirstStableTarget(
      globalCandidates.filter((candidate) => !candidate.closest("[data-recovery-notice-host]")),
    );
  }, 0);
}

/**
 * Owns one process-wide recovery notice host and moves that same node into the
 * topmost active focus trap. This keeps actionable alerts in the exact keyboard
 * scope without duplicating them; with no trap, the host is global under <body>.
 */
export function RecoveryNoticeProvider({ children }: { children: ReactNode }) {
  const [host] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    const element = document.createElement("div");
    element.dataset.recoveryNoticeHost = "true";
    element.className =
      "pointer-events-none fixed inset-x-4 top-4 z-[100] mx-auto flex max-w-3xl flex-col gap-2";
    return element;
  });

  useEffect(() => {
    if (!host || !document.body) return;

    const placeHost = () => {
      const owner = findTopmostFocusTrap() ?? document.body;
      if (host.parentElement !== owner) owner.append(host);
    };

    placeHost();
    const observer = new MutationObserver(placeHost);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "data-focus-trap-active", "hidden", "style", "class"],
    });

    return () => {
      observer.disconnect();
      host.remove();
    };
  }, [host]);

  return (
    <RecoveryNoticeHostContext.Provider value={host}>{children}</RecoveryNoticeHostContext.Provider>
  );
}

/** Render one notice into the shared focus-owned host. */
export function RecoveryNoticePortal({ children }: { children: ReactNode }) {
  const host = useContext(RecoveryNoticeHostContext);
  return host ? createPortal(children, host) : children;
}
