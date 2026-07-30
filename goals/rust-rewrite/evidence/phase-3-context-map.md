# Phase 3 context map — planning and time

Status: approved implementation authority after Phase 2 closes

This map defines the smallest complete Phase 3 extension of the shipped Rust architecture. It was synthesized from the active repository, the private archived implementation at `Junban-legacy@5e2b2b5` as a behavioral/visual oracle, current Jiff/Tokio/SQLite research, and the rewrite ExecPlan. It does not authorize copying the legacy backend.

## Outcome

Phase 3 adds recurrence occurrence generation, exact reversal, durable reminders and delivery, Calendar, Matrix, planning/review rituals, workload capacity, Focus Mode, motivation tools, Smart Nudges, Stats, and first-party timeblocking. The approved React appearance remains unchanged. Every authority-bearing runtime remains Rust; no shipped path launches Node.

## Architecture freeze

Keep the four crates and their existing dependency direction:

```text
junban-domain -> junban-app -> junban-storage -> junban-server -> React over HTTP/SSE
```

- `junban-domain`: pure recurrence/time rules, reminder/timeblock values, planning/nudge evaluation inputs.
- `junban-app`: use cases, ports, request/result shapes, events. It does not know SQLite or Axum.
- `junban-storage`: schema v3 and all durable mutation/query authority on the existing single SQLite worker.
- `junban-server`: authenticated Axum routes, OpenAPI, SSE, browser reminder-delivery protocol, and one shutdown-bound wake loop.
- `src/ui`: preserved presentation and API orchestration only.

Do not add a scheduler crate, task queue framework, cron/RRULE engine, SQLite pool, second database owner, or browser domain authority. The scheduler is one bounded Tokio wake loop that asks app use cases what is due; SQLite remains durable truth. Optional work stays idle when unused.

## Dependency decision

Add no recurrence or scheduling crate. Extend the existing Jiff 0.2 dependency only with the minimum system-timezone capability needed for real IANA/DST evaluation. Use Jiff civil `Date`/`Time` for floating values and `Zoned`/`Timestamp` for instants. Use existing Tokio primitives for one wake task. Do not add `rrule`, `recurring`, `croner`, `tokio-cron-scheduler`, `chrono`, `chrono-tz`, or a bundled timezone database without measured evidence.

The current recurrence grammar remains authoritative:

`daily | weekly | monthly | yearly | weekdays | every N day(s) | every N week(s)`

RRULE is not accepted in Phase 3.

## Frozen product decisions

1. Add a thin schema-v3 `app_settings` authority for only Phase 3 temporal keys (notification channels, reminder defaults, capacity, work hours, nudge rules). Phase 4 owns the complete Settings screen, transfer, and backup behavior.
2. Generated recurrence occurrences use normal UUID-v7 IDs plus a unique source-lineage invariant. Exact operation replay and receipt-owned snapshots provide idempotency; no new deterministic-ID dependency is justified.
3. Persist an explicit monthly anchor day so Jan 31 -> Feb clamp -> Mar 31 survives an unbroken lineage.
4. Persist timeblocks as local civil date/time + IANA timezone + duration, with optional recurrence. Expand bounded query windows, not years of speculative instances.
5. Calendar uses a dedicated bounded date-range API; it must not fetch all paginated tasks at 10,000-task scale.
6. Planning and review dialog selection state is session-local. Resulting task mutations are durable. Stats begin as server-authoritative derived queries over tasks/activity; add aggregate tables only if measured queries fail the budget.
7. Reminder terminal audit retention is frozen at 90 days, 2,000 rows, and 2 MiB, while current task intents and active occurrences are never removed by compaction.
8. Matrix drops use the server-local civil date, not an instant, for “today.”
9. Weekly Review covers the prior complete week. Daily Planning exclusions remain session-local. Focus Mode contains all pending tasks. Daily Review uses the configured capacity instead of a hard-coded 480 minutes.
10. Empty-today and overdue nudges may both fire; stale-task results are oldest-first. Server evaluates nudge facts; browser session state owns dismissals.
11. Stats has one Rust-derived authority. Yearly Feb 29 recurrence preserves the legacy tested Mar 1 rollover.
12. First-party routes are `/calendar`, `/matrix`, `/stats`, `/dopamine-menu`, and `/timeblocking`; Focus Mode remains an overlay/query state. AI auto-scheduling is absent until Phase 6.
13. Prefer native pointer/keyboard interactions already used by Board. Add no dnd-kit dependency unless the timeblocking acceptance tests prove the native implementation inadequate.
14. Stats and weekly review are always first-party; they do not depend on plugin enablement.

## Temporal invariants

- Date-only `YYYY-MM-DD` values never shift with timezone.
- One server-local civil date is sampled per request/use case; no operation crosses midnight halfway through evaluation.
- Timestamp recurrence preserves local wall time across DST; floating recurrence advances calendar fields.
- Monthly recurrence clamps short months but retains its anchor for later months.
- Weekdays advance Friday/Saturday to Monday; yearly leap behavior is tested explicitly.
- Clock/timezone are injected into pure or repository entry points; domain code does not scatter calls to system time.
- Reminder/timeblock mutations reconcile all durable sidecars in the same immediate transaction.

## Recurrence contract

Completing a pending recurring task marks the source complete and creates exactly one next pending occurrence. The next task copies title, description, priority, project, section, recurrence rule, estimate, someday state, tags, and relevant deadline/reminder offsets. It is top-level rather than copying a parent link. Each completed recurring descendant in an allowed cascade is handled inside the same mutation.

One transaction produces one revision, event, summary, and receipt. The existing 500 affected-task ceiling includes cascaded completions and generated occurrences. Retry with the exact operation ID replays exact bytes without generating again. A unique lineage constraint prevents two live children from the same source.

Undo restores source/cascade state and deletes only receipt-owned generated occurrences when their identity and post-image still match and they have no children/new references. Otherwise it conflicts without partial reversal. Monthly anchor, reminder transitions, tags, and generated snapshots are part of undo material and remain within the 4 MiB receipt ceiling.

## Reminder contract

- Task intent stores a UTC `remind_at` instant.
- Mutations reconcile a durable occurrence row in the same transaction.
- One global owner lease: 90-second expiry, approximately 30-second renewal.
- Claims: default 20, maximum 100, 90-second claim lease.
- Delivery records terminal channels and is idempotent. Matching task intent clears only if it still equals the delivered timestamp.
- Edited, cleared, completed, cancelled, or deleted tasks are cancelled/suppressed without a delivery storm.
- Exact restored undelivered intent becomes pending; an already delivered exact task+time remains terminal.
- Failure retry uses exponential backoff from 30 seconds capped at one hour.
- Logs never include task titles, descriptions, or tokens.
- Browser delivery supports toast, Web Notification when granted, and sound settings. A narrow at-least-once window between external channel acceptance and durable ack is documented. Native delivery plugs into the same Rust contract in Phase 8.
- Scheduler shutdown cancels the wake loop and drains any bounded in-flight app call before SSE, SQLite, and the profile lock close.

## Schema-v3 shape

Minimal expected durable additions (exact SQL may combine tables where simpler):

- `tasks`: `remind_at`, `recurrence_anchor_day`, `recurrence_source_id` plus indexes/unique lineage constraint.
- `app_settings`: allowlisted Phase 3 temporal keys only.
- `reminder_occurrences`: task/time identity, pending/claimed/delivered/failed/suppressed state, lease, attempts/backoff, terminal channels/error, timestamps.
- `reminder_delivery_lease`: one global owner row.
- `time_blocks`: optional task/project link, local date/start, timezone, duration, recurrence, timestamps.
- Optional fixed time slots only if the preserved Timeblocking UI requires semantics distinct from blocks.

Do not add durable planning-session tables or daily aggregate tables initially. Preserve migration atomicity, future-version rejection, owner-only files, and all Phase 2 constraints.

## Rust/API seams

### Domain

Add bounded modules for recurrence, reminders, timeblocks, and nudge/planning calculations. Extend task values only where durable truth needs it. Unit/property tests cover DST, month-end, leap years, weekdays, invalid zones, limits, and deterministic pure evaluation.

### App/storage

Extend the repository and service rather than bypassing it. Recurring complete/uncomplete remains the existing task mutation path. Add reminder intent/claim/ack/snooze and timeblock CRUD/range/replan operations. Every mutation preserves the Phase 2 transaction/event/receipt invariant and publishes only newly committed events.

### Server

Extend generated OpenAPI with:

- task recurrence/reminder fields and snooze/clear operations;
- bounded calendar range queries;
- reminder owner/claim/delivered/failed operations;
- timeblock CRUD/range/move/resize/replan;
- server-derived planning, nudge, capacity, and stats reads where required.

All routes remain authenticated except health/static bootstrap, use existing host/origin/body/rate limits, and expose no secrets. SSE carries typed snapshots where small and explicit resync scopes otherwise.

## Preserved frontend surface

Presentation authority is `Junban-legacy@5e2b2b5`:

- Calendar shell and day/week/month views;
- Matrix quadrants and move semantics;
- Today planning/review/weekly-review and workload-capacity chrome;
- Focus Mode, Eat the Frog, Task Jar, Dopamine Menu, Stats;
- reminder/recurrence task-detail controls and Smart Nudge toast presentation;
- the visual Timeblocking component tree, promoted from legacy plugin presentation into a first-party view.

Reuse current rewrite shell, themes, fonts, task rows, overlays, focus trap, reduced motion, command palette, and API facade. Never import legacy `core`, `application`, `storage`, database, plugin runtime, Vite API, direct-service, AI, sql.js, or Node code.

Behavior anchors:

- Plan My Day / End of Day / Weekly Review header controls remain large-desktop only.
- Calendar header retains Day/Week/Month, previous/Today/next, week-start setting, day click to Day mode, completion/open actions, and dense mobile layout.
- Matrix remains four labelled regions, two columns on desktop/one on mobile, with pointer and keyboard moves through the same mutation.
- Focus Mode is a full-shell modal with trap, Escape (when safe), restoration, pending/error states, and all-pending task sequence.
- Planning/review dialogs trap focus, restore it, keep pending state visible, and do not close before awaited mutations finish.
- Timeblocking retains day/week timeline, task sidebar, move/resize, keyboard alternatives, slots, replan banner, recurrence editor, focus integration, and settings popover. AI proposal execution is absent.
- Full Settings UI, native shell behavior, AI/voice, and plugin runtime remain later phases.

## Accessibility and visual evidence

Every new modal/drawer traps focus, supports Escape when safe, restores focus, and makes background content inert. Calendar and Matrix use labelled regions/groups. Drag, resize, and move operations have keyboard alternatives and announcements. Reminder controls have explicit names and live success/error feedback. Reduced-motion behavior applies to timelines and overlays.

Visual evidence remains bounded to at most 12 representative scenes, covering desktop/mobile, light/dark plus one Nord scene, key calendar modes, Matrix, planning/review, Focus, reminders, Stats/Dopamine, and timeblocking. Do not create theme × viewport × state combinatorics. Add axe/keyboard scenarios for all major overlays and interaction patterns.

## Implementation waves

1. Pure recurrence engine and timezone matrix.
2. Schema v3 task lineage/reminder/settings migration.
3. Recurring complete/uncomplete, bulk behavior, exact receipts/undo.
4. Reminder intent, reconcile, lease/claim/ack, wake lifecycle, browser delivery.
5. Bounded calendar range API and Calendar/Matrix presentation.
6. Focus, motivation, Stats, capacity, nudge evaluation.
7. Daily/weekly planning and review rituals.
8. First-party timeblocks, recurrence, move/resize/replan, Focus integration.
9. OpenAPI/SSE convergence, multi-client/crash/restart hardening.
10. Temporal scale benchmark, idle scheduler memory, visual/a11y evidence, docs, specialist review, one clean phase commit.

Dependent waves use the same coder when practical. Parallel workers own non-overlapping files only from a committed base.

## Acceptance

- All recurrence rules pass civil-date, DST, month-end, weekday, leap, retry, bulk, and exact-undo tests.
- Reminder delivery survives crash/restart and duplicate claims without duplicate durable delivery records; lease and retention bounds pass.
- Calendar/Matrix/planning/focus/motivation/nudges/stats/timeblocking are functional with approved visuals and keyboard/AT operation.
- Multi-client effects converge monotonically.
- 10,000-task temporal/calendar workloads pass predeclared latency and memory budgets.
- Five-sample optimized hosted memory remains within 24 MiB warm / 32 MiB peak, including the idle scheduler.
- No resident Node process or second live database exists.
- Formatting, lint, type, unit/integration, OpenAPI, visual, axe, security, supply-chain, and process-lifecycle checks pass.
