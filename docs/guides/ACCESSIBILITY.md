# Accessibility Testing

Junban uses layered accessibility checks rather than treating one automated scanner as complete proof of accessibility.

## Automated Gate

Run the focused browser gate locally with:

```bash
pnpm exec playwright install chromium # first run only
pnpm test:e2e:accessibility
```

The same spec is part of `pnpm test:e2e:smoke`, so the existing Playwright smoke CI job blocks unexpected violations. The suite uses the locked `@axe-core/playwright` integration, Chromium, the deterministic E2E reset/clock, and WCAG 2.0, 2.1, and 2.2 Level A/AA axe tags.

Current critical surfaces are:

- a dedicated app-shell scan covering the skip link, desktop sidebar, named DnD handles, and navigation outside `#main-content`
- the Inbox `#main-content` region with one deterministic seeded task, native list semantics, keyboard action isolation, focus-revealed controls, and 24px targets
- the mobile navigation drawer on a 320x240 display at 200% zoom (160x120 effective CSS viewport), including scroll reachability of Settings
- Focus Mode at 320x240 and the 160x120 effective 200%-zoom viewport, including viewport containment, no horizontal overflow, vertical scrolling, long-content wrapping, named completed/pending sub-task state, keyboard traversal, and touch activation of Previous/Skip with Exit/Complete still reachable
- mobile Filters & Labels edit/delete actions at 320x240, where the actions are visibly understandable without hover and remain independently named and operable
- a runtime Light/Dark/Nord matrix covering every accent selectable in Appearance and onboarding plus arbitrary valid persisted hex values, semantic foreground/action/hover/focus roles, raw `aria-hidden` decoration, representative buttons/links/selections, every TaskInput preview token, Focus Mode P2/Complete, and an actionable toast; forced-colors mode separately checks real-element outlines on Settings segments, swatches, switches, and plugin toggles with no exceptions
- global OS/app reduced-motion behavior, including finite pulse/shimmer iteration, negligible transitions, and immediate timer-free Task Jar selection
- the task-detail reminder date/time dialog at a 320px-wide, short viewport
- every desktop Settings tab plus the mobile Settings index and Essentials drill-down at 320x240

A complementary static theme test verifies that every essential accent action, on-action, foreground, hover, boundary/selection, and focus role has a fixed fallback outside the relative-color feature query, checks representative fallback contrast mathematically, and prevents runtime accent settings from writing semantic properties inline. The production build runs a second guard against the emitted CSS, proving that Vite/Tailwind minification preserves both the static declarations and each `@supports (color: oklch(from red l c h))` override.

The tests also protect the skip link/main-landmark relationship and route focus, including navigation between two full task routes. The task workflow gate seeds a bright raw-color P2/tagged task and scans its list, Board, Matrix, Task Details, and subtask surfaces with no axe exceptions. It opens both list-inline and task-details subtask title editors from the keyboard, verifies their distinct parent-specific accessible names and real focus, and scans each revealed state. Dedicated state coverage renders all six TaskInput preview tokens, a P2 Focus Mode task and Complete action, and an actionable Redo toast; each surface runs axe with no exceptions and the rendered controls are measured across the complete theme/accent matrix. Focus Mode keyboard coverage uses real focused Exit/Complete/Previous/Skip and portaled Toast controls: native Space remains native, N/P/Escape remain available from Focus Mode buttons, pending completion moves focus before disabling actions, zero-enabled-control traps prevent real Tab/Shift+Tab escape, and nested topmost dialogs retain ownership through deferred settlement. Its responsive workflow additionally runs axe with no findings at the 160x120 effective viewport and directly checks scroll containment, all four action bounds, tab order, and touch activation. Filters & Labels coverage checks disclosure state, explicitly labeled add/update inputs, separate edit/delete actions that are always visible below 640px and on coarse pointers while retaining desktop hover/focus reveal, native destination buttons, Enter/Space navigation, editor cancellation focus, deterministic post-delete focus for first/middle/last/only items, bounded polite mutation status, shared Sidebar **My Views** synchronization only after acknowledged persistence, app-lifetime failure Retry/Edit/Cancel recovery and focus in component tests, and desktop/mobile axe scans with no exceptions. Settings coverage asserts one named `aria-modal` dialog on desktop and mobile, initial focus, containment, Escape/backdrop dismissal, inactive background content, native control state/keyboard behavior, exact desktop/mobile trigger restoration, announced mobile drill-down context, Back focus, and originating-row restoration. Focus trapping, restoration, names, and modal semantics for other dialogs remain covered by focused component tests such as `ConfirmDialog`, `TaskDetailPanel`, and `DatePicker`. Shared Settings-control tests cover label/description association, native radio arrow-key behavior, required toggle names, checked/disabled state, and color radio groups. Forced-failure recovery tests verify that Settings, App, lifecycle, toast, and undo Retry/Dismiss controls are descendants of the exact topmost marked focus trap, remain keyboard reachable through nested Settings/Focus Mode/ConfirmDialog shapes, and return to the global host when no modal is active. Lifecycle overlap tests give each native/persistence notice a generation and require an older Retry save resolve or reject to leave the newest focused retryable notice unchanged, including synchronous A-to-B-to-C replacement in one React batch. Bulk-action component and AppLayout integration tests use real focus for complete, delete, move, and tag: failures return to the exact enabled initiating control, while every applied outcome unmounts the bar and moves focus to a stable remaining task control or the focusable main landmark when deletion leaves no tasks; committed-persistence-pending follows that success path once. Shared post-removal assertions require focus on a stable control or trap fallback in the current scope, or the global app landmark—never `body` or inert background. Pending toast actions disable/guard Action, Dismiss, stack invalidation, and queue replacement; rejection retains the same identity/error/retry. Focus Mode tests similarly lock Complete, Previous, Skip, Escape/Exit, route close, and unmount while completion is unresolved, then distinguish rejection from applied-persistence-pending.

The reminder date/time picker is a labeled modal dialog with a focus trap. It moves focus into the calendar, restores trigger focus after Escape, Apply, or Cancel, and labels month navigation, calendar days, time, timezone, and repeated-time offset choices. When Task Details owns the picker, its portal remains inside that owning `aria-modal` subtree; a context-menu picker instead receives the task row as an explicit return target. Its Apply/Cancel row remains available in a scrollable, viewport-clamped surface at 320px and mobile-landscape heights. A nonexistent daylight-saving wall time is announced as an error and disables Apply; an ambiguous repeated time exposes explicit Earlier/Later choices with deterministic UTC-offset labels. Component tests cover these semantics, focus trapping/restoration, and discard behavior for Cancel, Escape, and outside click.

Reminder timestamps have **absolute-instant semantics**: Junban stores one canonical UTC ISO instant and converts that instant to the host's current local date, time, and offset whenever the editor opens. Changing the operating-system timezone therefore changes the displayed wall time but not the scheduled instant. The UTC offset is only chosen explicitly when a local wall time occurs twice during a daylight-saving transition. Custom due-date Apply results also carry their selected local wall-time fields, so local midnight remains untimed in non-UTC zones and non-midnight selections remain timed without inferring meaning from the serialized UTC suffix.

Automated scans do not replace screen-reader or platform assistive-technology review. The gate now directly exercises representative keyboard, zoom/reflow, contrast, and reduced-motion contracts, but manual review is still required for announcement quality, reading order, and platform behavior. Expand the gate by adding a small deterministic workflow, not by scanning every route in every smoke run.

## Task and Shell Contracts

- Task collections use native `ul`/`li` markup in base, animated, and virtualized paths.
- A non-interactive task-row container owns visual state; a dedicated `Task: {title}` button opens details. Completion, edit, due date, expansion, and reorder are sibling controls with task-specific names.
- Compact icon actions and DnD/New Project handles are at least 24 by 24 CSS pixels. Hover-hidden task actions also become visible through `group-focus-within`.
- Sortable presentation wrappers never receive `tabIndex`, DnD attributes, or keyboard listeners. Keyboard DnD starts only from a named handle while the existing pointer/keyboard sensors remain active.
- The expanded Sidebar owns constrained-height scrolling, and MobileDrawer clamps itself to the dynamic viewport so Workspace/Settings can be reached at high zoom.
- Raw accent, tag, and priority colors are decorative and `aria-hidden`. Accessible text/links, filled actions, hover states, selections, boundaries, and focus indicators use explicit theme-derived semantic tokens with at least 4.5:1 text and 3:1 non-text contrast; forced colors map to system roles.
- Both `.reduce-motion` and `prefers-reduced-motion: reduce` globally reduce durations/delays, force one animation iteration, disable CSS smooth scrolling, switch AI chat auto-scroll to immediate `auto` behavior, and make Task Jar reveal its chosen task without scheduling its JavaScript animation timer.
- Collapsible subtask headers expose `aria-expanded`/`aria-controls`; collapsed controls are removed from the DOM while task data remains retained. Focus Mode presents child tasks as a named native list and includes completed/pending text for assistive technology rather than relying on its circle and line-through.

## Temporary Finding Handling

The gate runs all configured WCAG-tagged axe rules. It does not disable rule classes. A violation is accepted only when its rule, complete axe target, and exact HTML match one singular fingerprint tied to a finding ID and rationale in `tests/e2e/accessibility.spec.ts`. Container fingerprints also match the exact offending child targets and HTML reported in `relatedNodes`.

Every fingerprint must be observed exactly once. A new node cannot replace a remediated node by preserving a shared class fragment or count: the new target is unexpected and the old fingerprint is stale, so both conditions fail the gate. Each scan attaches the complete axe result (including passes, incomplete checks, inapplicable rules, and violations) plus gate classification evidence.

The former **A11Y-001** fingerprints for task-list children, nested task interactions, completion target size, sidebar drag/New Project target size, and accent contrast have been removed after remediation. They were not replaced with broader exceptions: app-shell and Inbox scans now run those rule classes with no known findings.

The automated gate now has no A11Y-001 fingerprint exceptions. The former Settings naming/dialog/contrast nodes and task-list, nested-interaction, target-size, sidebar, and shell contrast nodes were removed only after their exact barriers were remediated. Settings controls expose native selected/checked/disabled state and programmatic names matching visible labels; task collections and controls use valid sibling semantics; semantic accent tokens satisfy the runtime theme matrix.

In CI, Playwright keeps the terminal `list` reporter and also writes an HTML report to `playwright-report/`. With the locked Playwright version, the full axe JSON attachments are embedded in the self-contained `playwright-report/index.html` and linked from each test result. The smoke job uploads that directory as the `playwright-report` artifact even when tests fail; a missing report now fails the artifact-upload step.

Do not add a broad selector, rule disable, impact filter, or baseline snapshot to make a failure pass. Either fix a regression or tie the smallest stable node fingerprint to an already-registered material finding with an owner-approved rationale.

## Adding Coverage

1. Use `setupPage(page)` so authentication, data, settings, and time are deterministic.
2. Wait for lazy content to be visible before scanning.
3. Prefer a stable workflow region with `include` over unrelated background content. For the shell, scan `body` while explicitly excluding the separately scanned main region. Settings scans use `settings-surface` after each lazy tab reports visible content.
4. Call `expectNoUnexpectedAxeViolations()` from `tests/e2e/accessibility.ts`.
5. Add direct semantic/keyboard assertions for behavior axe cannot infer.
6. Run the focused command and the smoke suite when shared Playwright or Vite setup changes.
7. Perform manual assistive-technology review before claiming remediation of a user barrier.
