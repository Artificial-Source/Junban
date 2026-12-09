# Accessibility visual fixes: before and after

**Status: proposal awaiting owner approval.** These changes alter the approved look slightly, so they ship only once approved.

Each change is the smallest visible step that meets the WCAG 2.2 AA contrast or target-size threshold for findings 1, 3, 5, 6, 7, 8 and 10 of the accessibility audit.

## What changes

| Finding                          | Change                                                                                                                                                                                                                                               | Screens                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1. Priority labels               | P1–P4 text uses a darker shade of the same hue per theme (at least 4.5:1 on every surface and on its own tint). Dots and borders keep the original colour.                                                                                           | `capture-p2-*`, `detail-*`, `calendar-day-*`                       |
| 3. Timeblocking without dragging | A visible "Add slot" button sits beside "Add block". Each sidebar task has a visible "Add to the schedule" button, and its title is a real button. "Enter Focus Mode" in the task dialog is a visible icon button.                                   | `timeblocking-*`, `detail-*`                                       |
| 5. Switches                      | The off track gets a 3:1 outline and a grey knob; the on knob uses the accent's label colour. Both states stay visible in forced colors.                                                                                                             | `toggles-*`, `forced-appearance`                                   |
| 6. Selection                     | Multi-selected rows get a 2px accent outline. In forced colors, checked segmented options keep an outline.                                                                                                                                           | `selected-*`, `forced-selected`, `forced-appearance`               |
| 7. Small targets                 | Icon buttons that were 12–20px are 24px (slot task controls, chat history and message actions, task dialog clear buttons, tag delete, search clear). Calendar month rows are 20px with a 4px gap.                                                    | `timeblocking-*`, `calendar-month-*`                               |
| 8. Drag alternatives             | The task menu offers Move up and Move down where the list can be reordered, and each move is announced. The Matrix move button is always visible on phones.                                                                                          | `context-menu`, `matrix-phone`                                     |
| 10. Other text contrast          | Labels on red fills use a per-theme colour (dark text in dark and Nord), with a matching hover fill. Out-of-month day numbers and completed month-view tasks are no longer faded. Auto-schedule uses theme tokens instead of following the OS theme. | `replan-*`, `replan-hover-*`, `calendar-month-*`, `timeblocking-*` |

## Screenshots

Each `before-<name>.png` is `origin/main` and each `after-<name>.png` is this branch, captured from release builds (`junban-server --release` plus `vite build`) in headless Chromium at 1280×800, or 390×844 with touch for `matrix-phone`. The seeded data is the same for both.

| Scene                              | Before                               | After                               |
| ---------------------------------- | ------------------------------------ | ----------------------------------- |
| Capture preview with "p2", light   | ![](before-capture-p2-light.png)     | ![](after-capture-p2-light.png)     |
| Capture preview with "p2", dark    | ![](before-capture-p2-dark.png)      | ![](after-capture-p2-dark.png)      |
| Capture preview with "p2", Nord    | ![](before-capture-p2-nord.png)      | ![](after-capture-p2-nord.png)      |
| Task dialog, light                 | ![](before-detail-light.png)         | ![](after-detail-light.png)         |
| Task dialog, dark                  | ![](before-detail-dark.png)          | ![](after-detail-dark.png)          |
| Task dialog, Nord                  | ![](before-detail-nord.png)          | ![](after-detail-nord.png)          |
| Switches, light                    | ![](before-toggles-light.png)        | ![](after-toggles-light.png)        |
| Switches, dark                     | ![](before-toggles-dark.png)         | ![](after-toggles-dark.png)         |
| Switches, Nord                     | ![](before-toggles-nord.png)         | ![](after-toggles-nord.png)         |
| Selected rows, light               | ![](before-selected-light.png)       | ![](after-selected-light.png)       |
| Selected rows, dark                | ![](before-selected-dark.png)        | ![](after-selected-dark.png)        |
| Selected rows, Nord                | ![](before-selected-nord.png)        | ![](after-selected-nord.png)        |
| Selected rows, forced colors       | ![](before-forced-selected.png)      | ![](after-forced-selected.png)      |
| Appearance settings, forced colors | ![](before-forced-appearance.png)    | ![](after-forced-appearance.png)    |
| Calendar day, light                | ![](before-calendar-day-light.png)   | ![](after-calendar-day-light.png)   |
| Calendar day, dark                 | ![](before-calendar-day-dark.png)    | ![](after-calendar-day-dark.png)    |
| Calendar day, Nord                 | ![](before-calendar-day-nord.png)    | ![](after-calendar-day-nord.png)    |
| Calendar month, light              | ![](before-calendar-month-light.png) | ![](after-calendar-month-light.png) |
| Calendar month, dark               | ![](before-calendar-month-dark.png)  | ![](after-calendar-month-dark.png)  |
| Calendar month, Nord               | ![](before-calendar-month-nord.png)  | ![](after-calendar-month-nord.png)  |
| Timeblocking, light                | ![](before-timeblocking-light.png)   | ![](after-timeblocking-light.png)   |
| Timeblocking, dark                 | ![](before-timeblocking-dark.png)    | ![](after-timeblocking-dark.png)    |
| Timeblocking, Nord                 | ![](before-timeblocking-nord.png)    | ![](after-timeblocking-nord.png)    |
| Replan actions, light              | ![](before-replan-light.png)         | ![](after-replan-light.png)         |
| Replan actions, dark               | ![](before-replan-dark.png)          | ![](after-replan-dark.png)          |
| Replan actions, Nord               | ![](before-replan-nord.png)          | ![](after-replan-nord.png)          |
| Replan Delete hovered, light       | ![](before-replan-hover-light.png)   | ![](after-replan-hover-light.png)   |
| Replan Delete hovered, dark        | ![](before-replan-hover-dark.png)    | ![](after-replan-hover-dark.png)    |
| Replan Delete hovered, Nord        | ![](before-replan-hover-nord.png)    | ![](after-replan-hover-nord.png)    |
| Task menu in a project             | ![](before-context-menu.png)         | ![](after-context-menu.png)         |
| Matrix on a phone                  | ![](before-matrix-phone.png)         | ![](after-matrix-phone.png)         |

## Checks that guard these changes

- `tests/unit/theme-contrast.test.ts` computes the priority label, error label and off-switch ratios from the theme files.
- `tests/e2e/kitchen-sink-axe.spec.ts` runs axe with the WCAG 2.2 AA rules over a seeded scene (priorities, tags, subtasks, a bulk selection, a typed "p2", the task dialog, Calendar month and a filled Timeblocking slot) in light, dark and Nord, failing on moderate or worse findings.
- `tests/e2e/rc-forced-colors.spec.ts` checks selected rows, checked segments and both switch states in forced colors.
- `tests/e2e/rc-timeblocking.spec.ts` checks the visible scheduling buttons and keyboard opening of a sidebar task.
- `src/ui/components/TaskList.reorder.test.tsx` checks the Move up and Move down menu items and their announcements.
