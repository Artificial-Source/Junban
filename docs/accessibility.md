# Accessibility

Junban preserves the approved interface, including its accessibility behavior. Apply these requirements to changes that affect the UI.

## Requirements

- Keyboard-only use must remain viable for implemented flows.
- Focus visibility must remain clear.
- Support light, dark, and Nord themes without losing contrast expectations from the approved design.
- Honor reduced-motion and forced-colors where the approved UI already does.
- Interactive controls need accessible names and roles; do not remove semantics while porting components.
- Modal dialogs and drawers trap Tab and Shift+Tab focus, close on Escape, restore the opener focus when closed, and make the complete background shell inert to keyboard and assistive technology while open.
- Shell isolation follows an actually rendered blocking layer rather than selection state; toast live regions remain outside isolation so status announcements and Undo stay available over dialogs.
- Screen-reader-meaningful labels, headings, and live updates stay intact for ported views.
- Search and palette use labelled dialog/listbox semantics with one interactive surface per option.
- In an eligible task row, Space or Ctrl/Cmd+Space toggles that row; Shift+Space selects a range. Enter opens the task. List and board movement have keyboard paths. Bulk Move/Tag menus support arrows, Home, End, Escape and return focus to the trigger.
- A task row's actions menu opens from its **More actions** button as well as right-click, the Menu key and Shift+F10. The button is always shown on touch screens and appears on hover or focus elsewhere; it reports whether its menu is open, and closing the menu returns focus to it.
- After a Board or Matrix move-menu choice, focus follows the card to its Move button in the destination lane unless the user has already interacted elsewhere.
- The bulk bar is a named region and pending mutations expose busy/status feedback.
- Global shortcuts leave editing, text selection and active input composition to the browser; keyboard help shows the current platform binding. Opening an overlay, leaving the window, entering an editor, or pressing Escape cancels a partially entered chord.
- On phones, Inbox, Today, Add task, Upcoming and Menu remain usable above the safe area, even when a notification is on screen. The drawer and desktop rail expose the same More views links and available review actions.
- Task confirmations name the saved action and link to its destination when needed. A timed notification pauses while it contains keyboard focus or the pointer; leaving both resumes the remaining time. An unconfirmed save stays next to its draft and never presents an unrelated receipt as success.

## Validation posture

- Representative desktop and mobile scenes run axe with zero serious/critical findings, plus structural tests for skip navigation, narrow viewports, task-entry keyboard behavior, full-shell modal isolation/focus restoration, platform shortcuts, list/board keyboard movement, bulk selection, and menu keyboard behavior.
- Visible design changes, including spacing or control chrome that affect accessibility, require explicit user approval.

## Ownership

Frontend changes that affect behavior, semantics, or visuals need the frontend/accessibility review checkpoint described in [`../PLANS.md`](../PLANS.md).
