import { useEffect } from "react";

/** Request the browser's native leave prompt only while owned work is unresolved. */
export function useBeforeUnloadGuard(pending: boolean): void {
  useEffect(() => {
    if (!pending) return;

    const preventUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      // Required by browsers that still use the legacy returnValue signal.
      event.returnValue = true;
    };

    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [pending]);
}
