# Frontend Views Reference

This document describes the view layer under `src/ui/views/`. It focuses on responsibilities, routing shape, and composition boundaries rather than exact line counts or implementation inventories.

## What Counts As A View

In Junban, a view is a screen-level component responsible for composing existing UI building blocks into a routed experience.

Views usually:

- receive filtered app data and action callbacks
- choose the right layout for a feature
- coordinate feature-level subcomponents
- avoid owning core business rules directly

Most reusable UI pieces should still live in `src/ui/components/` or `src/ui/views/<feature>/` helpers rather than inside a giant route component.

## Main View Areas

The view layer currently includes:

- task-list and planning views
- project-specific views
- calendar views
- settings surfaces
- AI and plugin-owned view surfaces
- lightweight utility views such as quick capture, which is created lazily in the Tauri shell when the global quick-capture shortcut is used

## Localization readiness

`src/ui/i18n/` provides the current lightweight localization foundation: message keys, `t()` lookups, `Intl` date/plural helpers, persisted locale selection, and a pseudo-locale for expansion testing. The migrated UI slices are mobile navigation (`BottomNavBar`) plus command/search placeholders and empty-state strings; new or substantially changed view-facing strings should either use this helper or record why they remain literal text until the broader catalog migration.

## Core Routed Views

### Inbox

`src/ui/views/Inbox.tsx`

Purpose:

- default task capture and inbox processing surface
- unscheduled or unassigned task work

Typical composition:

- task input
- task list
- inbox-specific filtering and counts

### Today

`src/ui/views/Today.tsx`

Purpose:

- day-focused work surface
- due-today and overdue task handling
- daily workload and capacity feedback

Related local helpers live in `src/ui/views/today/`.

### Upcoming

`src/ui/views/Upcoming.tsx`

Purpose:

- forward-looking date-based planning
- grouping by upcoming due dates
- rescheduling and overdue handling

### Project

`src/ui/views/Project.tsx`

Purpose:

- project-specific work surface
- layout selection for different project views
- section-aware project organization

Project and section hydration use explicit loading/error/last-known states. A failed project-list request is shown as **load failed** with retry and is never mislabeled **Project not found**; the missing state appears only after a successful project response. Failed section refreshes retain same-project section data, never reuse another project's sections, and do not flatten unknown section data into a genuine unsectioned task list.

Related helpers live in `src/ui/views/project/`.

### Board

`src/ui/views/Board.tsx`

Purpose:

- kanban-style task organization for project work
- drag-and-drop movement between sections/columns

Board columns are named regions with native named task lists. Cards use separate task-named controls for move, completion, and opening details; card containers are non-interactive. The move control is the sole `setActivatorNodeRef` pointer/keyboard activator, hover-hidden actions reveal on focus, and `DndContext` supplies KeyboardSensor instructions plus column-aware arrow-key coordinates. Move and completion outcomes are awaited with same-render duplicate suppression, `aria-busy`, local alerts, and focused retry. Known applied persistence-pending completion is never domain-retried. Raw task tag/priority colors remain `aria-hidden` decoration while card text and completion boundaries use contrast-safe semantic tokens.

### Calendar

`src/ui/views/Calendar.tsx`

Purpose:

- date-driven task planning and navigation
- day/week/month mode coordination

Related subviews and hooks live in `src/ui/views/calendar/`.

Day and Week render a noninteractive `CalendarTaskCard` whose named sibling native buttons are **Open task: {title}** and **Complete task: {title}**/**Mark task incomplete: {title}**. The card uses valid phrasing content, with controls at least 24px and 32px for Day/mobile targets; explicit width, color, and opacity transitions honor reduced motion. Completion is a single-flight awaited mutation: the button is disabled and `aria-busy` while pending, applied-persistence-pending counts as applied, and rejection retains a local alert and focuses **Retry**. The `useId`-derived alert association remains stable across Day/Week rendering.

### Daily Planning and Review dialogs

Daily Planning and Daily Review are root-`body` portal dialogs above the Sidebar and below nested `z-50` modals. Each is a named `aria-modal` focus scope using `useFocusTrap`; only the topmost scope owns Escape, and a backdrop blocks pointer interaction with the full app shell. While a save is pending, backdrop/Escape dismissal, route/history navigation, and `beforeunload` are blocked. The unresolved dialog, draft, and any later error remain mounted, then focus the initiating retryable action. Short viewports and 200% zoom reflow into a scrollable dialog body without hiding actions. Playwright specs use real pointer hit-tests for both dialogs; the accessibility gate covers nested-modal ownership, pending-save recovery, and short-viewport/reflow behavior.

### Matrix

`src/ui/views/Matrix.tsx`

Purpose:

- Eisenhower-style priority organization

Matrix quadrants are named regions with native named task lists, and each card has sibling Move, Complete, and Open task buttons (24px minimum for compact controls). Keyboard drag activation uses the named move button, `setActivatorNodeRef`, KeyboardSensor, column-aware arrow-key coordinates, and screen-reader instructions. Quadrant updates and completion are awaited; rejected outcomes retain the card context and expose a local focused retry rather than becoming an unhandled promise. P2/Priority completion controls use a semantic action boundary with raw priority color limited to an `aria-hidden` inner swatch.

### Stats

`src/ui/views/Stats.tsx`

Purpose:

- productivity and completion metrics
- visual summary of work patterns

### Completed

`src/ui/views/Completed.tsx`

Purpose:

- history view for completed work

### Cancelled

`src/ui/views/Cancelled.tsx`

Purpose:

- archived/cancelled work review and recovery

### Someday

`src/ui/views/Someday.tsx`

Purpose:

- parked work and maybe-later tasks

### Filters And Labels

`src/ui/views/FiltersLabels.tsx`

Purpose:

- saved filters and label/tag management

Label loading distinguishes initial/loading/error from a successful empty list, retains known labels across refresh failure, and exposes **Retry labels** instead of claiming no labels exist. Saved-filter reads follow the same contract with **Retry filters**. Saved-filter writes submit semantic add, update, or delete descriptors rather than stale replacement snapshots.

One app-lifetime coordinator serializes every saved-filter persistence attempt across view unmount/remount and direct/fetch transports. Requested and applied generations are tracked separately. Each older acknowledged or committed-persistence-pending result updates and broadcasts Sidebar **My Views** before the next queued attempt reaches the server, so a later pre-commit failure cannot suppress the older result or resurrect entries from a caller's stale list. Mutation requests fence older reads immediately. A definitive pre-commit failure retains a cloned descriptor, compare-and-set base, exact intended update-field patch, editable add/update draft, and bounded URL-sanitized error independently of the submitting component. Normal update editors submit only fields changed from their opened base. **Edit retained draft** merges the intended patch into the latest authoritative filter and leaves unrelated fields read-only; queue-head compare-and-set preserves disjoint newer changes and exposes an overlapping-field conflict without writing. Retry is deduplicated, joins the write queue, and re-evaluates the same descriptor against current authority: an already-satisfied add/delete/update reconciles without duplication, while a removed or concurrently changed target becomes an explicit conflict instead of being resurrected or overwritten. Its active generation is app-wide, so Retry/Edit/Cancel remain disabled and busy across remount; Cancel also atomically refuses while that retry is active. A newer applied semantic mutation likewise reconciles a satisfied retained failure, preserves an unrelated retry, or marks an overlapping change conflicted; it never silently drops the record. Explicit Edit supersedes only the selected retained descriptor, and Cancel discards it.

The coordinator also retains the exact serialized snapshot and pending durability state per applied generation, and every mounted consumer receives snapshot plus pending/recovered transitions. An internal direct-adapter **Retry save** acknowledgement clears the shared warning everywhere. A fetch transport with no exact retry endpoint retains its pending snapshot and guidance across management-view remount, never repeats the domain mutation, and is not falsely cleared by a read.

My Filters and Labels are independent native-button disclosures with `aria-expanded`, stable `aria-controls` IDs, and collapsed content removed from AT and keyboard traversal. Revealed saved-filter and label destinations are native navigation buttons; each saved-filter edit and delete is a separate sibling action revealed by hover or `group-focus-within`, and every add-filter/add-label input has an explicit label. A successful add or update announces a bounded status and focuses the applied filter destination. Add-form Cancel and Escape restore **Add filter** focus; normal update cancellation restores its Edit action. When a failed write settles after the view unmounts, remount renders an assertive recovery notice and focuses its Retry action. Retry, Edit, and Cancel stay mounted, disabled, and `aria-busy` while an exact retry is pending; success moves focus to the applied destination, while another failure deliberately returns focus to the current recovery generation. **Edit retained draft** rehydrates the latest add/update name and query values and focuses the first intended editable field. **Cancel change** discards the retained descriptor, announces the discard, and restores the add/edit/delete action as appropriate. Retry, Edit, and Cancel refs are generation-scoped; if reconciliation removes whichever recovery control owns focus, focus moves to the affected current filter, another current filter, or **Add filter**. A failed deletion keeps both management and Sidebar entries authoritative; initial failure returns to Delete, remounted recovery focuses Retry, and Cancel returns to Delete. Successful deletion stays on this view, announces one bounded polite status, and moves focus to the next filter destination, then the previous destination, then **Add filter**. `POST_COMMIT_DURABILITY_FAILED` or other canonical `committed: true` failures still follow the applied path: both lists use the exact result, focus and announcement are repaired, and a visible management warning explains that persistence remains pending.

### Filter View

`src/ui/views/FilterView.tsx`

Purpose:

- render the result of a selected saved or generated filter
- distinguish a failed saved-filter read (local **Retry filter**) from a successful response proving that the selected filter is missing

### Task Page

`src/ui/views/TaskPage.tsx`

Purpose:

- full-page task detail editing and navigation

Task mutation callbacks remain `Promise<TaskMutationOutcome<…>>` from `App` through `AppLayout` and `ViewRenderer`. Editor workflow is owned by `task.id`: same-task priority/metadata refreshes do not reset dirty title, description, subtask, metadata, or relation drafts and do not clear local failures. Each committed title/description field synchronizes only while its editor is clean and not pending. Every route-owned title, description, subtask, metadata, delete, and relation save contributes to one synchronous navigation guard. While unresolved, Back, breadcrumbs, internal/subtask links, programmatic navigation, and browser history movement retain the page and focus an accessible save-in-progress alert; reload and tab/window close also receive the browser's native `beforeunload` prompt. The unload listener exists only while a mutation is pending. When the final save settles and removes the alert, focus returns to the connected control active before the alert, or to the stable Back control as fallback, never to `body`. Rejected edits retain draft and focus; explicit Retry/Cancel resolves dirty title or description recovery without a permanent navigation trap. A rejected route-task delete does not navigate; navigation happens only after `isTaskMutationApplied`, including the known-applied persistence-pending state.

### Dopamine Menu

`src/ui/views/DopamineMenu.tsx`

Purpose:

- low-friction, quick-win task selection

Completion is awaited before confetti. Rejected completion reports a local error and never celebrates; a committed-persistence-pending completion is already applied and celebrates once without resubmission.

### Quick Capture

`src/ui/views/QuickCapture.tsx`

Purpose:

- stripped-down capture flow for the quick-capture window
- minimal chrome, optimized for rapid entry
- acknowledgement-driven delivery to the main Tauri webview without optimistic draft loss

Behavior:

- One generated request ID belongs to one logical draft and is retained across only contract-safe retries. The sender registers its targeted acknowledgement listener before emitting the versioned targeted request to `main`.
- Enter/concurrent submission is suppressed while unresolved. Blur never resubmits or hides an unresolved/error state, and missing window/event APIs leave the controlled draft intact. Escape cannot hide a failed or commit-unknown draft; after the alert clearly says the task is already applied and persistence is pending, Escape has the same safe behavior as the explicit **Close** action.
- Only `durably-acknowledged` clears and hides automatically. A known applied-but-persistence-pending acknowledgement keeps the draft as a disabled visible reference and moves focus to **Check save**. That action sends the exact original request ID and identical task payload through the receiver, coalesces repeated clicks, and can transition a durable replay to the cleared/hidden state without another create. **Close** clears only the capture-window reference and leaves the applied task to the main application's **Retry save** durability recovery.
- Failed, timeout, listener, and emit outcomes expose bounded safe text in `role="alert"`; Retry appears only when the same identity is contractually safe to replay. Editing such a failed draft explicitly begins a new logical capture and identity. A terminal expired/unverifiable replay after an applied acknowledgement remains disabled, warns not to submit again, and offers only main-app recovery/Close rather than falling back to a new key.
- Attempt listeners and timers are fenced on cleanup. Mismatched, malformed, stale, and late acknowledgements cannot clear a newer draft.
- Native Alt+F4/Cmd+W/window-X is close-to-hide for Quick Capture, including while an acknowledgement is unresolved. The webview is not destroyed, so its controlled draft, request identity, timeout, and ACK listener survive the next show. This auxiliary renderer never installs the main shutdown listener or direct runtime; its Tauri capability is limited to targeted events and hiding itself.

## AI And Plugin Views

### AI Chat

`src/ui/views/AIChat.tsx`

Purpose:

- full-screen AI chat surface
- wraps shared AI chat UI in routed view form

Important note:

- AI providers are feature-scoped, so AI surfaces should preserve lazy mounting patterns where possible.

### Plugin View

`src/ui/views/PluginView.tsx`

Purpose:

- render a plugin-registered custom view
- bridge plugin UI registrations into the routed app shell

Text and structured plugin views use explicit initial/loading/ready/refresh/error state. Initial and invalid-structured-content failures end in a local **Retry plugin view** action rather than an endless loader; refresh failure retains and labels the last-known-good content. Polling is serialized, and request sequence/cancellation fences prevent a response from an old view or unmounted surface from replacing the current view, including A→B→A navigation. Lazily resolved React plugin components use bounded attempts, explicit error, and the same local retry contract; cancellation is checked after every resolve, rejection, and retry delay so stale component attempts cannot continue retrying or replace the current component.

## Calendar Subviews

Calendar-specific files live in `src/ui/views/calendar/`.

Current structure includes:

- day view (`CalendarDayView.tsx`)
- week view (`CalendarWeekView.tsx`)
- month view
- `CalendarTaskCard.tsx` -- shared noninteractive task card rendered by the day and week views
- calendar navigation hook(s)

The parent `Calendar.tsx` coordinates mode switching and top-level navigation; the subviews handle the actual calendar layouts.

Month navigation clamps to the last valid day in the target month when moving from a longer month, so advancing from May 31 lands on June 30 instead of skipping July.

Day and week views render `CalendarTaskCard` for each task. The card itself is noninteractive: it owns only visual state (priority border, completion opacity, project/tag metadata). Two sibling named controls carry every action -- an `Open task: {title}` button that opens task details and a `Complete task: {title}`/`Mark task incomplete: {title}` button that toggles completion. Completion is awaited through `useTaskCompletion`: the control is disabled and `aria-busy` while pending, repeat activation is suppressed, and a rejected outcome leaves a visible local alert with focused retry rather than becoming an unhandled promise. A committed-persistence-pending completion is already applied and is never domain-retried. The completion-error feedback element uses a `useId`-derived stable id so `aria-describedby` association remains valid across day/week rendering and React strict mode. The day variant shows time, project, priority tag, and tag metadata; the week variant shows a compact title and project dot. Raw priority and project colors appear only on `aria-hidden` decorative swatches; readable labels and completion boundaries use semantic theme tokens.

## Settings Surfaces

`src/ui/views/Settings.tsx` is the main settings shell.

- The primary split is now `Essentials` vs `Advanced`.
- `Essentials` keeps baseline task-app preferences like date/time and task defaults.
- `Advanced` collects optional workflow tweaks like quick capture, sound, notifications, nudges, and feature toggles so first-run settings feel lighter. Its notification section preserves `notif_browser` as the system-channel preference, uses native permission status in Tauri and browser permission on the web, validates boolean/offset values, and labels each runtime honestly. It explains close-to-tray, sleep catch-up, full-exit, browser throttling, Windows installation, and toast/sound fallback semantics without exposing lease or retry policy as user configuration.
- The surrounding tab labels are intentionally product-facing: `AI`, `Voice`, `Extensions`, `Templates`, `Data`, and `About`.
- The `Extensions` tab consumes explicit plugin resource state. Initial failure is not rendered as an empty plugin catalog; refresh failure keeps last-known cards, shows an alert, and offers retry. Approval/revocation/install/uninstall success is separated from follow-up reads: if reconciliation fails, the app reports **applied; refresh pending**, disables stale mutation controls, preserves the known catalog, and offers only read-only **Retry refresh**. This state belongs to `PluginProvider`, where refreshes are serialized through all resource settlements and fenced by a latest reconciliation epoch; an older success or failure cannot clear or overwrite a newer pending reconciliation. Closing and reopening Settings therefore cannot make a stale control repeat or reverse the mutation. Plugin-defined setting drafts use a separate process-lifetime owner keyed by plugin ID and setting key: navigation and remount join the existing read/write tail, retain pending or rejected drafts, and prevent another plugin's settlement from changing the visible field.
- First-run copy intentionally nudges users toward the `Minimal` preset, and `Templates` now sits later in the settings flow so it does not crowd the first-run essentials.
- The `Data` tab includes storage information, browser/source-run Server Connection controls, required standalone-token guidance, shared-backend warnings, and separate **Task transfer** and **Complete backup** tools. Complete backup download/restore confirmation is accessible; exact-byte same-identity retry state lives at app lifetime, and unknown or committed outcomes cannot be dismissed. Welcome recovery can hand off in order to the restore control. Onboarding recovery carries a one-shot focus intent through lazy rendering: local configuration focuses the **Remote server** radio without selecting or persisting it, while a visible remote or fixed Tauri-development token input receives focus; normal Settings openings keep the standard Close-button focus. Persisted client URLs can switch between local and remote. When `VITE_API_URL` controls a source client, the tab instead shows the effective environment-managed URL read-only, omits the misleading local selector, and explains that returning local requires removing the env setting and restarting Vite. Every Tauri runtime hides arbitrary Remote Server controls: packaged production fetches only its native-managed bundled Hono owner, while Tauri dev is pinned to the isolated local Hono backend/profile.
- On packaged desktop with main-window runtime authority, the `Data` tab replaces the stale Server Connection placeholder with a **Hosted web access** section rendered only when `getDesktopRuntimeAuthorityConfig()` is present (Quick Capture and other non-authority renderers show nothing). The section shows local-server running status, the logical database location (never an absolute path), the loopback port, and that desktop and hosted clients share one database. An off-by-default hosted toggle and exact Tailnet/MagicDNS hostname input use staged edits with an explicit **Apply** button; enabling without a hostname yields inline `role=alert` guidance, applying/restarting disables controls with `aria-busy` pending status and blocks repeat activation, success updates the displayed config and served URLs without reload, and failure enters a recovering state that reconciles authority via `retryPackagedDesktopRuntimeConfig()` rather than re-running the mutation — if recovery confirms the desired config is live it reports applied; if recovery confirms it was not applied it preserves drafts with a retryable inline alert; if recovery itself fails it enters an unknown state directing to desktop server recovery. Copyable `tailscale serve` command and served URL guidance come from `tailscaleServeCommand`/`servedUrls` with `role=status`/`role=alert` copy feedback, but are gated behind hosted access being enabled — when hosted access is off the section clearly states retained hostname settings are inactive and does not present the command or URLs as live or instruct the user to run Serve. The section explains Junban never installs, logs in to, or configures Tailscale. Full-admin token controls are masked by default with accessible reveal/hide, copy, and an inline two-step rotation confirmation using `role=group` semantics (not `window.confirm` or `alertdialog`); rotation is awaited/single-flight, and on failure recovers authority without generating another token, comparing the recovered token to the pre-action token to truthfully report rotated vs unchanged — it never claims the old token remains active unless recovery confirms it, and if recovery cannot confirm it enters an unknown state directing to desktop server recovery without revealing the token. Focus management focuses Confirm when the confirmation opens, restores focus to Rotate on cancel/dismiss, moves focus deliberately to the pending status during rotation, and focuses the recovery/success action on settlement. An independent **Launch Junban at login** toggle loads with a layout-stable skeleton, uses a split mutation/verification API so mutation and status read are distinct — after every mutation outcome it reconciles actual OS state, a verification failure shows unknown rather than stale/unchanged, and Retry reads status only without repeating enable/disable. The toggle explains login starts hidden in the tray while explicit Quit stops it. Spinners and the loading skeleton respect `prefers-reduced-motion`, and database/code rows wrap or scroll without page overflow at narrow widths. The `initialFocus="server-connection"` handoff focuses the hosted-access toggle after the lazy modal trap settles. Browser/source and Tauri-dev Server Connection behavior is unchanged.
- The `About` tab includes app/version metadata, Tauri update controls, system info, and a saved Error Logs panel where users can copy captured frontend errors plus backend diagnostics (storage/migration/auth/API events), app version, runtime, a sanitized current URL, and user-agent details for support/debugging. URL userinfo, query parameters, and fragments are omitted so signed links and API-key query values are not copied into support reports. Storage, task-count, and plugin-count reads have independent unknown/loading/ready/error state and targeted Retry actions. Initial failure renders `Unknown` instead of inventing SQLite or zero; later failure retains and labels that resource's last-known value, while a successfully read zero remains distinct. In Tauri the frontend error log is stored under app data; browser logs use localStorage, and backend diagnostics come from the shared diagnostics helper.
- Updater check, install, and restart failures are recorded in the diagnostics log and displayed with URL credentials/query/fragment values removed. The updater operation and lock live in app-lifetime `UpdaterProvider`, not `AboutTab`; tab switching, Settings close, and About unmount cannot lose an active install or restart-only recovery. Update checking stays disabled from an available update through installation/restart. Once installation succeeds, a restart failure enters `installed-awaiting-restart` and offers **Restart now**; it cannot race another check or execute the installer again. Restart goes through the renderer-shell lifecycle and is acknowledged to Tauri only after renderer-local teardown, plugin transitions, and the bundled Hono owner's request drain and shutdown complete. A preparation failure cancels restart and restores the coherent runtime before resuming work. The internal direct-service/sql.js harness retains its own flush/reload characterization, but it is not the packaged restart path. If a required plugin cannot reactivate, Junban remains quiesced, retains the snapshot for retry, and shows the persistent lifecycle alert rather than presenting a partially restored runtime as usable. Linux updates retain the installed package type: AppImage updates replace the writable image, while `.deb` and `.rpm` updates use their matching package installer and may request administrator approval.

It is responsible for:

- one responsive, named `aria-modal` dialog shared by the desktop and mobile layouts (the stable `settings-surface` test hook scopes automated accessibility evidence)
- initial focus, Tab/Shift+Tab containment, Escape and desktop-backdrop dismissal, body scroll locking, background `inert`/`aria-hidden` isolation, and exact launcher-focus restoration
- mobile drill-down layout; entering a category announces its settings context and focuses Back, Back restores the corresponding originating category row, and closing Settings after launch from the mobile drawer reopens that drawer before restoring the exact Settings trigger
- tab switching with `aria-current` on the active desktop tab
- lazy tab loading
- shared recovery notices and actionable toasts that remain live and visible while their one DOM host follows the exact topmost nested modal focus scope

`src/ui/views/settings/components.tsx` supplies the common control contract. Rows associate visible labels and descriptions with native controls; toggles are required-name native checkboxes; segmented and color choices are native radio groups; selects are labeled; and dependent controls use the actual `disabled` state. Tab-specific controls follow the same native-label/state rules, including sliders and extension/plugin settings.

Settings tab implementations live in `src/ui/views/settings/`.

Current tab areas include:

- essentials
- appearance
- advanced
- keyboard
- templates
- AI
- voice
- extensions
- data
- about

When changing settings UX, update this doc and `docs/frontend/CONTEXT.md` if the provider wiring or feature-scoped mounting model changes. The current automated dialog, keyboard, mobile reflow, and all-tab axe gate are documented in [`../guides/ACCESSIBILITY.md`](../guides/ACCESSIBILITY.md); the gate has no active A11Y-001 exceptions.

## Mutation Outcome Ownership

Task-creating views adapt `TaskInput`'s exact draft callback to `handleCreateTask(parsed, mutation)` without erasing the returned outcome. Planning/focus workflows await each mutation and do not advance or close after rejection. Bulk complete/delete/move/tag attempts are app-owned above the transient bar: navigation, unload, and selected-task replacement stay blocked until settlement; failure retains selection and an exact retry, while durable and committed-persistence-pending success apply and clear once. Context-menu leaves likewise retain menu/tag drafts on failure. Date/reminder/recurrence/tag/duration leaves own their pending and error state so route components do not guess whether a mutation applied. Global durability recovery remains owned by application lifecycle/task context.

## Routing And Composition Notes

Routing is coordinated above the views, primarily through the app shell and routing hooks rather than each individual view owning its own router. The same blocker set gates route/history transitions and every app-level selected-task replacement, including reminder **View**, custom open-task events, and global keyboard selection, so a view cannot unmount a pending Task Details workflow through an alternate entry point.

In practice, views should assume they are being composed by:

- `src/ui/App.tsx`
- `src/ui/app/AppLayout.tsx`
- related app-level hooks such as routing and app-state hooks

When a view starts growing substantial internal structure, prefer moving feature-specific helpers into a sibling folder under `src/ui/views/` rather than inflating the main route component.

## Design Constraints

When editing views:

1. Keep business logic in core/services or dedicated hooks.
2. Keep reusable UI in components or feature helpers, not duplicated across views.
3. Verify mobile behavior as well as desktop behavior.
4. Check keyboard interactions for views that participate in app navigation or task workflows.
5. Preserve feature-scoped AI and voice mounting where relevant.

## Related Docs

- `docs/frontend/COMPONENTS.md`
- `docs/frontend/CONTEXT.md`
- `docs/frontend/HOOKS.md`
- `docs/frontend/API_LAYER.md`
- `docs/backend/PLUGINS.md`
- `docs/guides/ARCHITECTURE.md`

## 9+ remediation notes

- Route changes focus the `#main-content` region in `AppLayout` with `preventScroll`, giving keyboard and assistive-technology users a stable route-change target.
- Settings > Plugins labels community-plugin mode as trusted local code. Restricted mode remains the default for third-party plugins.
