# Accessibility

Junban preserves the approved interface, including its accessibility behavior. Apply these requirements to changes that affect the UI.

## Requirements

- Keyboard-only use must remain viable for implemented flows.
- Focus visibility must remain clear.
- Support light, dark, and Nord themes without losing contrast expectations from the approved design. In every theme, text including priority labels and labels on error fills reaches 4.5:1, and switch outlines and knobs reach 3:1.
- Honor reduced-motion and forced-colors where the approved UI already does. In forced colors, selected task rows, checked segmented options and switch states stay distinguishable.
- Pointer targets are at least 24px, or spaced so a 24px circle around each does not overlap its neighbours. Actions that are otherwise revealed on hover stay visible on touch layouts.
- Interactive controls need accessible names and roles; do not remove semantics while porting components.
- Modal dialogs and drawers trap Tab and Shift+Tab focus, close on Escape, and restore the opener focus when closed.
- Shell-level layers (mobile drawer, Quick Add, Search, command palette, project editor, task detail, Plan My Day, End of Day, Weekly Review, Focus Mode and Settings) also make the rest of the shell inert to keyboard and assistive technology. Isolation follows an actually rendered blocking layer rather than selection state. Toast live regions stay outside this isolation, so status announcements and Undo remain available over these layers.
- Dialogs rendered inside a view (confirmations in Project, Filters & Labels and Templates, the Timeblocking block editor and replan dialogs) do not make the shell inert; they rely on `aria-modal` and the Tab trap. Native modal dialogs opened with `showModal()` (task context menu, Extract tasks, Task Jar, Timeblocking schedule review) make everything else inert, including toasts, so a toast's Undo cannot be reached until that dialog closes.
- Pages that take over the main area set a page title in the form "Page - Junban" and label `<main>` with the page's `h1`.
- Single-key shortcuts that belong to one surface act only while that surface has focus. On Timeblocking, the number keys, T, arrows, Enter and Delete work once the schedule (or a block in it) is focused; Ctrl/Cmd+C, D and V keep working from anywhere in the view.
- Screen-reader-meaningful labels, headings, and live updates stay intact for ported views.
- Information shown only as colour is also in the accessible name: task priority ("priority 1"), colour swatch names, and completed subtasks. AI chat announces each finished reply once through a polite log, never the streamed tokens.
- Search and palette use labelled dialog/listbox semantics with one interactive surface per option.
- In an eligible task row, Space or Ctrl/Cmd+Space toggles that row; Shift+Space selects a range. Enter opens the task. List and board movement have keyboard paths, and a reorderable list also offers Move up and Move down in the task menu; each confirmed move is announced. Bulk Move/Tag menus support arrows, Home, End, Escape and return focus to the trigger.
- A task row's actions menu opens from its **More actions** button as well as right-click, the Menu key and Shift+F10. The button is always shown on touch screens and appears on hover or focus elsewhere; it reports whether its menu is open, and closing the menu returns focus to it.
- Timeblocking offers visible buttons, not only dragging, to add a slot and to schedule a sidebar task, and each sidebar task opens from the keyboard.
- After a Board or Matrix move-menu choice, focus follows the card to its Move button in the destination lane unless the user has already interacted elsewhere.
- The bulk bar is a named region and pending mutations expose busy/status feedback.
- Global shortcuts leave editing, text selection and active input composition to the browser; keyboard help shows the current platform binding. Opening an overlay, leaving the window, entering an editor, or pressing Escape cancels a partially entered chord.
- On phones, Inbox, Today, Add task, Upcoming and Menu remain usable above the safe area, even when a notification is on screen. The drawer and desktop rail expose the same More views links and available review actions.
- Task confirmations name the saved action and link to its destination when needed. A timed notification pauses while it contains keyboard focus or the pointer; leaving both resumes the remaining time. An unconfirmed save stays next to its draft and never presents an unrelated receipt as success.

## Validation posture

- Representative desktop and mobile scenes run axe with zero serious/critical findings, plus structural tests for skip navigation, narrow viewports, task-entry keyboard behavior, full-shell modal isolation/focus restoration, platform shortcuts, list/board keyboard movement, bulk selection, and menu keyboard behavior.
- A seeded scene with priorities, tags, a project, subtasks, a bulk selection, a typed priority, an open task dialog, Calendar month and a filled Timeblocking slot runs axe in light, dark and Nord with the WCAG 2.2 AA rules, failing on moderate or worse findings. Its Label in Name rule stays off until the known mismatched names in the sidebar and task dialog are renamed.
- Visible design changes, including spacing or control chrome that affect accessibility, require explicit user approval.

## Ownership

Frontend changes that affect behavior, semantics, or visuals need the frontend/accessibility review checkpoint described in [planning and review](planning-and-review.md).
