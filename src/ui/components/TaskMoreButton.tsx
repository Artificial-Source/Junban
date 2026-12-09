import { useContext, useId } from "react";
import { MoreHorizontal } from "lucide-react";
import type { TaskDto } from "../api/client";
import { TaskMenuContext, TaskMenuOpenerContext } from "../hooks/useTaskMenu";

/**
 * Where the pointer can hover, a row's action stays out of the way until the row is hovered or
 * focused. Touch has no hover, so the action is always shown there.
 */
export const ROW_ACTION_REVEAL =
  "opacity-100 md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100";

/**
 * Opens the task's action menu without a right-click, the Menu key or Shift+F10.
 * `revealOnRowHover` is for a row (marked `group`) that has no revealing wrapper of its own.
 */
export function TaskMoreButton({
  task,
  move,
  revealOnRowHover = false,
}: {
  task: TaskDto;
  /** Present where the list can reorder this task; the menu then offers Move up and Move down. */
  move?: (direction: "up" | "down") => void;
  revealOnRowHover?: boolean;
}) {
  const open = useContext(TaskMenuContext);
  const id = useId();
  const expanded = useContext(TaskMenuOpenerContext)?.id === id;
  if (!open) return null;
  return (
    <button
      type="button"
      id={id}
      aria-label={`More actions: ${task.title}`}
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        const opener = event.currentTarget;
        // Safari does not focus a clicked button; the menu returns focus here when it closes.
        opener.focus({ preventScroll: true });
        const rect = opener.getBoundingClientRect();
        open({ task, opener, x: rect.right, y: rect.bottom + 4, move, align: "end" });
      }}
      className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface aria-expanded:bg-surface-tertiary aria-expanded:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        revealOnRowHover
          ? `transition-[color,background-color,opacity] duration-150 ${ROW_ACTION_REVEAL} aria-expanded:opacity-100`
          : "transition-colors"
      }`}
    >
      <MoreHorizontal size={14} aria-hidden="true" />
    </button>
  );
}
