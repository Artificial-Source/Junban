import { useCallback, useLayoutEffect, useRef } from "react";

/** The receipt and the refreshed list that mounts a moved card can arrive in either order. */
export function useMenuMoveFocus<Destination>(
  tasks: readonly { id: string }[],
  move: (taskId: string, destination: Destination) => Promise<boolean>,
  buttonId: (taskId: string, destination: Destination) => string,
) {
  const pending = useRef<{
    taskId: string;
    destinationId: string;
    confirmed: boolean;
    listeners: AbortController;
  } | null>(null);

  const cancel = useCallback(() => {
    pending.current?.listeners.abort();
    pending.current = null;
  }, []);

  const focusIfReady = useCallback(() => {
    if (!pending.current?.confirmed) return;
    const button = document.getElementById(pending.current.destinationId);
    if (!button) return;
    cancel();
    button.focus();
  }, [cancel]);

  useLayoutEffect(() => cancel, [cancel]);
  useLayoutEffect(() => {
    const request = pending.current;
    if (!request) return;
    if (tasks.some((task) => task.id === request.taskId)) focusIfReady();
    else cancel();
  });

  return async (taskId: string, destination: Destination) => {
    cancel();
    const request = {
      taskId,
      destinationId: buttonId(taskId, destination),
      confirmed: false,
      listeners: new AbortController(),
    };
    pending.current = request;
    // A later interaction owns focus, even if its control subsequently unmounts.
    const options = { capture: true, signal: request.listeners.signal };
    document.addEventListener("keydown", cancel, options);
    document.addEventListener("pointerdown", cancel, options);
    document.addEventListener(
      "focusin",
      (event) => {
        if (event.target !== document.body && event.target !== document.documentElement) cancel();
      },
      options,
    );
    try {
      request.confirmed = await move(taskId, destination);
      return request.confirmed;
    } finally {
      if (pending.current === request) {
        if (request.confirmed) focusIfReady();
        else cancel();
      }
    }
  };
}
