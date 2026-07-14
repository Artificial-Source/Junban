import { useEffect, useRef } from "react";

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

    // Focus the first focusable child
    const initialFocusable =
      container.querySelector<HTMLElement>("[data-autofocus]") ??
      container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    initialFocusable?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;

      // A nested active trap owns focus while it is present. Its own trap
      // handles both normal cycling and any programmatic escape without the
      // parent trap moving focus back into the underlying dialog.
      if (container.querySelector('[data-focus-trap-active="true"]')) return;

      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;

      // If focus was moved outside the modal programmatically, the next Tab
      // returns it to the appropriate edge rather than allowing focus to stay
      // in the inert background.
      if (!(activeElement instanceof Node) || !container.contains(activeElement)) {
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
      // Restore focus only while the original target remains part of the document.
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef, returnFocusRef, returnFocusTarget]);
}
