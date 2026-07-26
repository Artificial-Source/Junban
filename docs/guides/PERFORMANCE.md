# Performance Guide

> Startup and runtime performance notes for Junban contributors.

## Goals

- Keep the default Inbox startup path lean.
- Prefer rendering a usable shell first, then hydrating optional features.
- Keep AI, voice, drag-and-drop, and heavy view code off the default startup path unless they are actively needed.

## Current Startup Strategy

### Render First

- The app renders immediately instead of hiding the full tree behind a settings fade-in.
- Main-view loading uses `ViewSkeleton` instead of plain text fallbacks.
- `TaskContext` schedules its first refresh just after initial paint so the shell can appear quickly.

### Defer Optional Features

- `AIProvider` and `VoiceProvider` are feature-scoped, not app-global.
- The internal web/sql.js characterization graph lazily loads `bootstrap-web-ai-runtime.ts` only when its AI features are exercised; it is not an active frontend startup path.
- Voice provider registries and local voice providers load on demand.
- `TaskList` starts with a lightweight base list and upgrades to the enhanced drag/drop + virtualized list later.
- Sidebar drag-and-drop is lazy and interaction-driven.

### Keep Shared Startup Helpers Small

- `src/ui/api/helpers.ts` only contains lightweight shared API helpers.
- `src/ui/api/direct-services.ts` owns lazy in-process bootstrap only for the internal direct-service/sql.js characterization harness, not Tauri production.
- `src/ui/api/index.ts` is intentionally non-AI so common UI codepaths do not pull AI modules into the default graph.

## Startup Priorities

### Eager on Startup

- Settings batch load
- Tasks refresh
- Projects and tags
- Plugin list and plugin views

These are kept early because they affect routing, core navigation, or the first useful task UI.

### Deferred on Startup

- AI config hydration
- Plugin commands, status bar items, and panels
- Reminder polling first check
- Custom keyboard shortcut overrides
- Nudge evaluation

These use a short timeout and/or idle scheduling because they are useful soon after startup, but not required for first paint.

## Asset Strategy

- Prefer small SVG or PNG assets on the startup path.
- Avoid heavyweight favicon fallbacks on first load.
- Keep startup logos lightweight.
- Narrow Google Fonts weights and use `display=swap`.

## Component Guidance

- Prefer CSS transitions/animations for startup-critical UI.
- Avoid bringing `framer-motion`, `@dnd-kit`, or virtualization into the default route unless the feature is visible and interactive immediately.
- If a feature can render a simple version first, do that and upgrade later.

## Measurement Workflow

Use the production preview build for meaningful measurements.

```bash
pnpm build
pnpm exec vite preview --host 127.0.0.1
pnpm dlx lighthouse "http://127.0.0.1:4173/#/inbox" --preset=desktop --quiet --chrome-flags="--headless=new --no-sandbox"
```

Check:

- earliest network requests
- largest startup requests
- FCP / LCP
- whether a change removed work from the startup path, not just moved code around

## Automated Benchmarks

Junban also ships a Playwright-based benchmark pass for the most important user-facing flows:

```bash
pnpm test:perf
```

The benchmark suite currently records and budgets:

- empty-start startup (`junban:startup`) below 1,000 ms
- initial task refresh (`junban:tasks-refresh`) below 500 ms on an empty start and 900 ms with 200 seeded tasks
- startup with a seeded task dataset below 1,500 ms
- task creation latency (`junban:task-create`) below 250 ms
- task completion latency (`junban:task-complete`) below 250 ms
- settings open latency (`junban:settings-open`) below 500 ms
- route transition latency (`junban:route-change`) below 250 ms

Metrics are collected through a lightweight in-browser performance registry exposed as `window.__JUNBAN_PERF__`, backed by `src/utils/perf.ts`. The Playwright test attaches the raw JSON results to the test output so regressions are easier to inspect. CI's exact Ubuntu 24.04 performance job is the canonical Markdown baseline and runs both `pnpm measure:markdown-transactions` (20-minute timeout with captured text artifact) and `pnpm test:perf`. The multiline measurement step enables `set -euo pipefail` before its `tee` pipeline, so the measurement producer—not the artifact-capture command's exit status—is authoritative.

### Markdown changed-file refresh and transaction amplification

Run the disposable storage measurement after changing Markdown persistence, path migration, or recovery:

```bash
pnpm measure:markdown-transactions
```

The script creates 100/500/1,000/5,000/15,000-task vaults plus unrelated attachments and `.git` objects, the full 2,000-row retained terminal reminder history, and the dedicated owner-lease file. It initializes the recognized-file generation cache, measures targeted and full-list reads, performs five one-task updates, and performs five owner-lease renewals at 30-second intervals at each size. The 15,000-task stress case intentionally has two existing reminder files above the ordinary total recognized-file creator ceiling; both measured operations replace existing paths and remain supported. It prints complete JSON before applying the gates, then exits nonzero if a renewal changes history bytes, journals more than four entries or more than lease-sized payload, either median task/renewal latency exceeds the inclusive 1,500 ms limit, a warmed operation parses or hashes more than one changed file, targeted reads exceed 250 µs, full-list reads exceed 100 ms, the exact 15,000/5,000 median task-transaction ratio is at least 4.0, or touched journal state grows with vault size. Numeric custom-size invocations must include exactly one 5,000 row and one 15,000 row to satisfy the growth gate; complete JSON is still emitted before a missing- or duplicate-row rejection. Reminder aggregate hard caps and the other bounded structural gates are unchanged.

The ceiling is total user-recognized Junban files, so project, chat, task-metadata, plugin, reminder, and other domain aggregates consume capacity alongside task files. The one bounded `_operation_receipts.json` authority path is reserved/exempt from that user ceiling so dispatch can authorize a cleanup deletion at capacity; it remains in physical refresh/checksum work and is independently capped at 512 rows, 64 MiB of logical results/reservations, and 130 MiB on disk after nested JSON escaping. The user ceiling remains intentionally below the observed 20,000-task locked mutation (~783 ms); 50,000 tasks measured ~1.95 seconds and exceeds the calibrated 1,500 ms limit. SQLite and the dedicated migration reader are uncapped. See [Storage](../backend/STORAGE.md#supported-markdown-vault-size-and-verified-sqlite-migration) for migration and recovery steps.

Local Linux x64 / Node v22.23.1 five-sample evidence from 2026-07-26:

|  Tasks | Recognized | Parsed / hashed | Target / list read |  Refresh | Task median / max | 30s renewal median | Task / lease payload | History rewrites |
| -----: | ---------: | --------------: | -----------------: | -------: | ----------------: | -----------------: | -------------------: | ---------------: |
|    100 |        103 |           1 / 1 |    0.6 µs / 0.0 ms |   5.7 ms |    39.9 / 65.2 ms |            38.3 ms |          555 / 187 B |                0 |
|    500 |        503 |           1 / 1 |    0.5 µs / 0.0 ms |  17.1 ms |    49.7 / 53.0 ms |            52.2 ms |          555 / 187 B |                0 |
|  1,000 |      1,003 |           1 / 1 |    1.3 µs / 0.1 ms |  31.3 ms |    66.2 / 68.8 ms |            67.0 ms |          555 / 187 B |                0 |
|  5,000 |      5,003 |           1 / 1 |    1.1 µs / 0.3 ms | 151.6 ms |  200.8 / 210.8 ms |           206.8 ms |          555 / 187 B |                0 |
| 15,000 |     15,003 |           1 / 1 |    1.6 µs / 1.3 ms | 452.0 ms |  539.1 / 560.5 ms |           541.2 ms |          555 / 187 B |                0 |

At 15,000 tasks plus the two fixed reminder files and reserved receipt authority, the local median task latency was 539.1 ms, median renewal latency was 541.2 ms, and the exact 15,000/5,000 task ratio was 2.7x. Each renewal journaled only the 187-byte lease and left the 807,149-byte history unchanged. The protected Ubuntu 24.04 evidence is recorded below.

The 1,500 ms canonical CI threshold is evidence-calibrated from 37 historical 15,000-file artifacts (median 1,199.1 ms, P95 1,345.6 ms, maximum 1,354.1 ms); the fixed Ubuntu 24.04 PR job had failed twice at 1,028.5 and 1,058.3 ms. Missing `pipefail` had masked a mostly failing inherited 1,000 ms gate. Calibration corrects that baseline defect, not a Markdown production regression: the authoritative mutation still revalidates every path for storage, migration, and anti-symlink/TOCTOU safety while parsing and hashing at most one changed file. Protected PR run `30183597345` passed the exact policy with a 1,055.8 ms 15,000-task median, 1,055.5 ms renewal median, 964.6 ms refresh median, 2.886x canonical growth, one parsed/hashed file, and unchanged reminder history. Do not reduce the 15,000-file capacity or weaken parse-count, payload, history, hard-cap, state, or read gates to obtain a pass.

### 15k hierarchy completion/undo

Run the application-level completion boundary after changing task completion traversal, recurrence creation, exact undo receipts, reminder reconciliation, or durable mutation replay:

```bash
pnpm measure:task-completion-undo
```

The disposable benchmark creates separate realistic 15,000-task wide and deep inbox hierarchies in Markdown and SQLite. It completes one root through `ApplicationOperations` with a durable identity, validates deterministic child-before-parent deltas, recreates the application operation runtime, and replays the exact lost completion response without domain dispatch. It then applies the full keyed completion undo, verifies all 15,000 task bodies and states, and replays that durable undo without redispatch. Completion undo's final result-size gate runs on the transaction-local hydrated task snapshot after conflict checks and before writes; `tests/integration/task-completion-bounds.test.ts` separately grows 4,000 valid task bodies from roughly 6 MiB at preflight to more than 32 MiB before that transaction, proving rejection without undo writes/events/pending result and then proving normal keyed undo/replay. The counted-work model charges full population cost to task scans and any backend child lookup, failing below 100 million units so recursive or per-node full-scan traversal cannot hide behind generous wall-clock budgets.

A separate 500-source wide recurring hierarchy gives every source a tag/reminder, reconciles and asserts the exact pending source-reminder baseline before timing, adds a 499-edge relation chain plus representative comment/activity state, generates 500 next occurrences, and then performs the same keyed completion/replay/undo/replay sequence. Executable counters require four total outer task scans (completion preflight/domain plus undo preflight/domain), four batched reminder scans (completion preflight, completion before/after, and undo validation), one batched relation scan, one comment batch lookup, one activity batch lookup, zero single-owner comment/activity calls, no recurrence-owner queries during undo, zero `listTasksByParent` calls, and exactly one reconciliation per domain transaction. Completion still performs one indexed recurrence-source uniqueness check per new row; these are O(1) lookups rather than global scans. It verifies exact pending→cancelled→original source-reminder transitions, every generated reminder's absent→pending transition, and untouched source relation/comment/activity state after exact undo. This count-based gate catches `O(generated × reminders/relations/tasks)` regressions independently of wall time.

Completion and undo each retain the fixed 1,200-second filesystem safety budget; the current slowest measured path remains below that unchanged gate. Either durable replay must finish within 60 seconds. `JUNBAN_BENCH_BACKENDS=markdown` or `sqlite` selects one backend. `JUNBAN_BENCH_RECURRING_TASKS` may reduce the recurring fixture from its default/product bulk boundary of 500 for local diagnostics; the executable upper bound remains 500.

Linux x64 / Node v22.22.2 evidence from 2026-07-15 (this is the authoritative current application-level durable completion table):

| Backend  | Shape | Counted work | Completion | Completion replay |    Undo | Undo replay | Completion receipt / durable undo result | Largest journal entries / payload |
| :------- | :---- | -----------: | ---------: | ----------------: | ------: | ----------: | ---------------------------------------: | --------------------------------: |
| Markdown | Wide  |      255,000 |    470.6 s |             1.1 s | 567.6 s |       1.2 s |                  3,285,713 / 8,224,584 B |              45,001 / 8,187,953 B |
| Markdown | Deep  |      255,000 |    680.7 s |             1.3 s | 489.0 s |       1.6 s |                  3,285,713 / 8,224,584 B |              45,001 / 8,187,953 B |
| SQLite   | Wide  |      255,000 |      8.3 s |            0.04 s |   2.7 s |       0.2 s |                  3,285,713 / 8,224,584 B |                               n/a |
| SQLite   | Deep  |      255,000 |      6.9 s |            0.04 s |   2.4 s |       0.2 s |                  3,285,713 / 8,224,584 B |                               n/a |

Every row used zero per-node `listTasksByParent` calls, three bounded reminder reads during completion (preflight plus transaction before/after), exactly one reminder reconciliation for completion and one for undo, no stack overflow, a finalized durable result below 32 MiB, and exact replay after runtime recreation with zero task writes. Markdown's journal cost reflects updating all 15,000 task files and retaining rollback bytes; this benchmark is an atomicity/scale boundary, not an interactive-latency target.

The same run's recurring-cascade evidence:

| Backend  | Sources / generated | Counted work | Completion / replay |   Undo / replay | Task / reminder / relation scans | Comment / activity batch (single) | Completion receipt / undo result | Largest journal entries / payload |
| :------- | ------------------: | -----------: | ------------------: | --------------: | -------------------------------: | --------------------------------: | -------------------------------: | --------------------------------: |
| Markdown |           500 / 500 |       19,500 |     38.0 s / 0.14 s | 16.8 s / 0.14 s |                        4 / 4 / 1 |                     1 / 1 (0 / 0) |            1,165,545 / 330,467 B |               2,005 / 1,006,038 B |
| SQLite   |           500 / 500 |       19,500 |    0.74 s / 0.010 s | 0.71 s / 0.05 s |                        4 / 4 / 1 |                     1 / 1 (0 / 0) |            1,165,545 / 330,467 B |                               n/a |

Both recurring rows made exactly 1,000 task updates (500 completion plus 500 undo), two reminder reconciliations, no redispatch writes, zero parent lookups, and no recurrence-owner lookup during undo. All 500 generated occurrences and execution-created reminder rows were removed; every source reminder was first proven pending, then proven cancelled by completion, and finally restored byte-for-byte with its original audit fields. The original tags, 499 relations, comment, and activity also remained exact.

### 15k hierarchy delete/undo

Run the destructive scale boundary after changing task hierarchy traversal, delete/restore receipts, SQLite hierarchy deletion, Markdown task metadata indexes, batching, or recovery:

```bash
pnpm measure:task-delete-undo
```

The disposable benchmark creates separate realistic 15,000-task wide and deep inbox hierarchies in Markdown and SQLite. Durable delete runs through `ApplicationOperations`: its size preflight captures and schema-validates an exact candidate, then domain execution recaptures and validates current ownership and the same canonical delta schema inside the transaction rather than trusting that preview. The benchmark validates the parent-before-child receipt, sends the full delta through durable undo parsing/admission, restores every task, and replays the persisted result without redispatch. Restore may also receive a legacy/update-created cycle with no parent-first ordering: forward/self internal parent edges are staged null and restored after insertion, with SQLite/sql.js using bounded `CASE` batches and Markdown using the same outer recovery journal. Acyclic parent-before-child benchmark rows require no deferred parent patch. Hierarchy comparison work fails at 100 million. Delete and undo fail above 600 seconds and replay above 60 seconds. SQLite additionally fails above 600 delete statements, 800 undo statements, or 100 replay statements. `tests/integration/task-delete-query-count.test.ts` independently uses a 15,000-task fixture with 100,100 supported task-tag joins plus representative comments, activity, relations, and reminders; it bounds a standalone preview below 250 statements and the complete preview + durable delete + undo sequence below 1,650 without weakening the 800-statement undo limit. Separate SQLite/sql.js/Markdown tests cover two-node and longer cycle restore, exact replay, and atomic divergence rejection.

The high filesystem wall budgets are intentional: private Markdown deletion journals the original bytes of all 15,000 files, and restore journals both 15,000 absent final paths and their 15,000 atomic temporary publications. Set `JUNBAN_BENCH_BACKENDS=markdown` or `sqlite` to measure only one backend.

Linux x64 / Node v22.22.2 evidence from 2026-07-14 for Markdown and a 2026-07-15 backend-selected rerun for SQLite (durable delete receipt/result and undo result sizes are exact JSON bytes):

| Markdown shape | Comparison work | Durable delete |    Undo | Replay | Delete / undo journal entries | Delete receipt / durable delete / durable undo |
| :------------- | --------------: | -------------: | ------: | -----: | ----------------------------: | ---------------------------------------------: |
| Wide           |          89,999 |         94.0 s | 209.6 s |  1.1 s |               15,001 / 30,001 |          16,919,694 / 16,919,732 / 8,152,320 B |
| Deep           |          89,999 |        103.3 s | 219.9 s |  1.4 s |               15,001 / 30,001 |          16,919,694 / 16,919,732 / 8,152,320 B |

| SQLite shape | Comparison work | Durable delete |   Undo | Replay | Delete / undo / replay statements | Delete receipt / durable delete / durable undo |
| :----------- | --------------: | -------------: | -----: | -----: | --------------------------------: | ---------------------------------------------: |
| Wide         |          89,999 |         2.75 s | 2.20 s | 0.29 s |                     512 / 404 / 3 |          16,919,694 / 16,919,732 / 8,152,320 B |
| Deep         |          89,999 |         2.30 s | 2.42 s | 0.36 s |                     512 / 404 / 3 |          16,919,694 / 16,919,732 / 8,152,320 B |

Every shape/backend completed with no stack overflow or SQLite trigger-depth failure, restored exact task and dependent state, persisted both durable results, and replayed undo with no domain redispatch (zero Markdown replay journal entries and three SQLite receipt-lookup statements). Preview and execution each use bounded 400-ID task-tag/comment/activity/relation/reminder batches; undo validates one authoritative set of task, tag, identity, and sidecar indexes and uses chunked multi-row persistence. This is a safety and atomic-recovery benchmark, not a claim that deleting 15,000 Markdown files is an interactive operation.

## Current Low-Risk Optimizations

The current startup path also includes a few small scheduling optimizations aimed at weaker machines:

- initial task refresh now runs immediately instead of waiting an extra frame, so Inbox becomes useful sooner
- blocked-task relation hydration starts earlier after first paint
- onboarding and saved-filter hydration use shorter deferred timeouts so UI state stabilizes sooner without moving them onto the critical render path
- built-in plugin bootstrap can load enabled built-ins in parallel in the web path
- task-service hot paths now avoid whole-database scans for child lookup and reminder-tag hydration
- destructive hierarchy closure/order is iterative and linear-work; Markdown deletion builds one child map rather than rescanning all tasks per descendant, SQLite deletes child-first by depth in bounded batches to avoid trigger recursion, and cyclic exact restore defers only unresolved internal parent edges instead of issuing per-task SQL
- Markdown comment/activity exact IDs use O(1) owner indexes, while outer task transactions coalesce repeated frontmatter, task-sidecar, and relation-aggregate writes
- bulk tag updates resolve shared tags once per batch instead of once per task

## Bundle and Chunk Budget

Vite's default 500 kB chunk warning is treated as an investigation trigger, not as an automatic release blocker. The accepted local-first budget is:

- default Inbox route code should stay lean and avoid AI/voice provider registries on first render
- AI and voice provider chunks may exceed 500 kB when users explicitly open/configure those features
- `pnpm build` warnings must be recorded here or fixed before a 9+ closure/release claim

The internal web/sql.js loader is dynamically imported from `bootstrap-web.ts` so characterization and recovery helpers can validate recovered database bytes without pulling that client into unrelated internal graphs. It is not an active browser or packaged startup dependency. Current production builds still report browser-externalized Node modules for optional AI/voice provider code, plugin network validation, crypto key-file support, and the diagnostics helper's Node persistence path; the local TTS dependency also leaves an ONNX Runtime WASM `new URL(...)` reference for runtime resolution. Those chunks are not on the default Inbox interaction path and are accepted warnings for the trusted local-first target. If future build output reports `INEFFECTIVE_DYNAMIC_IMPORT`, either restore the lazy boundary or document why the eager import is intentional.

## Recent Results

The current Lighthouse production preview baseline is approximately:

- Performance: `100`
- FCP: `~552ms`
- LCP: `~685ms`
- TBT: `0ms`
- CLS: `0`

The current automated Playwright benchmark pass on this machine measured approximately:

- empty startup: `163-203ms`
- initial task refresh: `41-51ms`
- startup with 200 seeded tasks: `90-99ms`
- seeded task refresh: `300-334ms`
- task create: `8-10ms`
- task complete: `11-14ms`
- settings open: `313-321ms`
- route change: `21-30ms`

Remaining work is now less about first-paint scheduling and more about deeper algorithmic paths under heavier data or more complex plugins.

## When To Update This Doc

Update this guide when:

- startup loading policy changes
- a previously eager feature becomes deferred
- a new heavyweight dependency is added to startup-critical UI
- measurement workflow or baseline expectations change

## 9+ remediation notes

- Plugin status/panel polling is paused when the document is hidden and refreshed on visibility restore. Keep future polling/background work visibility-aware unless there is a measured user-facing reason not to.
- CI runs `pnpm test:coverage` with initial coverage thresholds, a Playwright smoke job, and a dedicated `pnpm test:perf` performance-budget job. Keep performance budgets near observed baselines with enough headroom for CI variance; do not loosen them without recording fresh measurements here.
