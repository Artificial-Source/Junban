export const TASK_FOCUS_CONTROL = "[data-task-focus-control]";

/**
 * The row's focus control for whatever has focus inside `root`: the control itself, a control
 * nested in it, or any other control of the same row (the ⋯ button, for instance). Null when the
 * focus is not inside exactly one task row.
 */
export function currentTaskRow(root: HTMLElement, active: Element | null): Element | null {
  if (!active || active === root || !root.contains(active)) return null;
  const own = active.closest(TASK_FOCUS_CONTROL);
  if (own) return own;
  for (let el = active.parentElement; el && el !== root; el = el.parentElement) {
    const rows = el.querySelectorAll(TASK_FOCUS_CONTROL);
    if (rows.length) return rows.length === 1 ? rows[0]! : null;
  }
  return null;
}
