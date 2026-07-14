import { useEffect, useRef } from "react";
import { findTopmostFocusTrap } from "../context/RecoveryNoticeContext.js";

const FOCUSABLE_SELECTOR =
  'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

export function useFocusTrap(
  containerRef: React.RefObject<HTMLElement | null>,
  active: boolean,
  returnFocusTarget?: HTMLElement | null,
  returnFocusRef?: React.RefObject<HTMLElement | null>,
) {
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active || !containerRef.current) return;

    // Prefer an explicit trigger when the element that currently owns focus is about to unmount.
    previousFocusRef.current =
      returnFocusTarget ??
      returnFocusRef?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    // Mark the exact keyboard scope so recovery controls and parent traps can
    // target the active trap rather than an outer dialog/backdrop.
    const container = containerRef.current;
    container.dataset.focusTrapActive = "true";

    // The container is a stable programmatic fallback when all child controls
    // are disabled or removed during an asynchronous operation.
    const addedFallbackTabIndex = !container.hasAttribute("tabindex");
    if (addedFallbackTabIndex) container.tabIndex = -1;

    const autofocusTarget = container.querySelector<HTMLElement>("[data-autofocus]");
    const initialFocusable =
      (autofocusTarget?.matches(FOCUSABLE_SELECTOR) ? autofocusTarget : null) ??
      container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
      container;
    initialFocusable.focus({ preventScroll: true });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || findTopmostFocusTrap() !== container) return;

      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;

      // If focus was moved outside the modal programmatically, or currently
      // rests on the fallback itself, Tab returns it to the appropriate edge.
      if (
        activeElement === container ||
        !(activeElement instanceof Node) ||
        !container.contains(activeElement)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey && activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      delete container.dataset.focusTrapActive;
      if (addedFallbackTabIndex) container.removeAttribute("tabindex");
      // Restore focus only while the original target remains part of the document.
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef, returnFocusRef, returnFocusTarget]);
}
