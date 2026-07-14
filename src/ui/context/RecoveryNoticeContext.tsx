import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const RecoveryNoticeHostContext = createContext<HTMLElement | null>(null);

function isActiveModal(element: HTMLElement): boolean {
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false;
  return !element.parentElement?.closest('[hidden], [aria-hidden="true"]');
}

function numericZIndex(element: HTMLElement): number {
  const value = Number.parseInt(window.getComputedStyle(element).zIndex, 10);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Returns the active modal that owns keyboard focus. Descendants beat their
 * ancestors; unrelated modal siblings use z-index and then DOM order.
 */
function findTopmostModal(): HTMLElement | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'),
  ).filter(isActiveModal);

  return dialogs.reduce<HTMLElement | null>((topmost, candidate) => {
    if (!topmost) return candidate;
    if (topmost.contains(candidate)) return candidate;
    if (candidate.contains(topmost)) return topmost;
    return numericZIndex(candidate) >= numericZIndex(topmost) ? candidate : topmost;
  }, null);
}

/**
 * Owns one process-wide recovery notice host and moves that same node into the
 * topmost active modal. This keeps actionable alerts in the active focus trap
 * without duplicating them; with no modal, the host is global under <body>.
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
      const owner = findTopmostModal() ?? document.body;
      if (host.parentElement !== owner) owner.append(host);
    };

    placeHost();
    const observer = new MutationObserver(placeHost);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "aria-modal", "hidden", "role", "style", "class"],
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
