import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const RecoveryNoticeHostContext = createContext<HTMLElement | null>(null);

function isActiveTrap(element: HTMLElement): boolean {
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false;
  return !element.parentElement?.closest('[hidden], [aria-hidden="true"]');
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
function findTopmostFocusTrap(): HTMLElement | null {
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
