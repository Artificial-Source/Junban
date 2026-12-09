import { createContext, useContext, type KeyboardEvent, type MouseEvent } from "react";
import type { TaskDto } from "../api/client";

export interface TaskMenuTarget {
  task: TaskDto;
  opener: HTMLElement;
  x: number;
  y: number;
  /** Present where the list can reorder this task; the menu then offers Move up and Move down. */
  move?: (direction: "up" | "down") => void;
  /** "end" puts the menu's right edge at `x`, so it hangs under a button at the end of a row. */
  align?: "end";
}
export const TaskMenuContext = createContext<((target: TaskMenuTarget) => void) | null>(null);
/** The control whose menu is open, so a menu button can report `aria-expanded`. */
export const TaskMenuOpenerContext = createContext<HTMLElement | null>(null);

/** One target for pointer, long press, the Menu key and Shift+F10. */
export function useTaskMenu() {
  const open = useContext(TaskMenuContext);
  return (task: TaskDto, move?: (direction: "up" | "down") => void) => {
    if (!open) return;
    const show = (
      event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
      pointer: boolean,
    ) => {
      const row = event.currentTarget;
      const opener = row.matches("[data-task-focus-control]")
        ? row
        : row.querySelector<HTMLElement>("[data-task-focus-control]");
      if (!opener) return;
      event.preventDefault();
      event.stopPropagation();
      opener.focus({ preventScroll: true });
      const rect = opener.getBoundingClientRect();
      open({
        task,
        opener,
        x: pointer && "clientX" in event ? event.clientX : rect.left,
        y: pointer && "clientY" in event ? event.clientY : rect.bottom,
        move,
      });
    };
    return {
      onContextMenu: (e: MouseEvent<HTMLElement>) =>
        show(e, e.detail !== 0 || e.clientX !== 0 || e.clientY !== 0),
      onKeyDownCapture: (e: KeyboardEvent<HTMLElement>) => {
        if (
          !e.nativeEvent.isComposing &&
          (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
        )
          show(e, false);
      },
    };
  };
}
