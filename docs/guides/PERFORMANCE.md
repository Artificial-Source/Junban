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
- Web AI runtime creation is behind `bootstrap-web-ai-runtime.ts`, which is loaded only when AI features are actually used.
- Voice provider registries and local voice providers load on demand.
- `TaskList` starts with a lightweight base list and upgrades to the enhanced drag/drop + virtualized list later.
- Sidebar drag-and-drop is lazy and interaction-driven.

### Keep Shared Startup Helpers Small

- `src/ui/api/helpers.ts` only contains lightweight shared API helpers.
- `src/ui/api/direct-services.ts` owns lazy in-process service bootstrap for Tauri mode.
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

Metrics are collected through a lightweight in-browser performance registry exposed as `window.__JUNBAN_PERF__`, backed by `src/utils/perf.ts`. The Playwright test attaches the raw JSON results to the test output so regressions are easier to inspect. CI's pinned Ubuntu 22.04 performance job runs both `pnpm measure:markdown-transactions` (20-minute timeout with captured text artifact) and `pnpm test:perf`.

### Markdown changed-file refresh and transaction amplification

Run the disposable storage measurement after changing Markdown persistence, path migration, or recovery:

```bash
pnpm measure:markdown-transactions
```

The script creates 100/500/1,000/5,000/15,000-task vaults plus unrelated attachments and `.git` objects, the full 2,000-row retained terminal reminder history, and the dedicated owner-lease file. It initializes the recognized-file generation cache, measures targeted and full-list reads, performs three one-task updates, and performs three owner-lease renewals at 30-second intervals at each size. The 15,000-task stress case intentionally has two existing reminder files above the ordinary total recognized-file creator ceiling; both measured operations replace existing paths and remain supported. It exits nonzero if a renewal changes history bytes, journals more than four entries or more than lease-sized payload, either median task/renewal latency exceeds 1,000 ms, a warmed operation parses or hashes more than one changed file, targeted reads exceed 250 µs, full-list reads exceed 100 ms, task latency growth exceeds `2 × sqrt(task-count growth)`, or touched journal state grows with vault size.

The ceiling is total recognized Junban files, so project, chat, task-metadata, plugin, and aggregate metadata files consume capacity alongside task files. It is intentionally below the observed 20,000-task locked mutation (~783 ms); 50,000 tasks measured ~1.95 seconds and failed the 1,000 ms budget. SQLite and the dedicated migration reader are uncapped. See [Storage](../backend/STORAGE.md#supported-markdown-vault-size-and-verified-sqlite-migration) for migration and recovery steps.

Linux x64 / Node v22.22.2 evidence from 2026-07-13:

|  Tasks | Recognized | Parsed / hashed | Target / list read | Refresh | Task median / max | 30s renewal median | Task / lease payload | History rewrites |
| -----: | ---------: | --------------: | -----------------: | ------: | ----------------: | -----------------: | -------------------: | ---------------: |
|    100 |        102 |           1 / 1 |   0.7 µs / 0.0 ms |  6.3 ms |    39.8 / 42.7 ms |            51.9 ms |          465 / 187 B |                0 |
|    500 |        502 |           1 / 1 |   0.5 µs / 0.0 ms | 21.6 ms |    63.0 / 64.4 ms |            62.4 ms |          465 / 187 B |                0 |
|  1,000 |      1,002 |           1 / 1 |   0.5 µs / 0.0 ms | 37.3 ms |    73.6 / 92.6 ms |            75.8 ms |          465 / 187 B |                0 |
|  5,000 |      5,002 |           1 / 1 |   1.1 µs / 0.3 ms | 175.0 ms |  226.4 / 227.5 ms |           230.2 ms |          465 / 187 B |                0 |
| 15,000 |     15,002 |           1 / 1 |   5.5 µs / 2.6 ms | 566.0 ms |  676.1 / 705.7 ms |           711.9 ms |          465 / 187 B |                0 |

At 15,000 tasks plus the two fixed reminder files, median task latency is 676.1 ms (323.9 ms below budget) and median renewal latency is 711.9 ms (288.1 ms below budget). Each renewal journals only the 187-byte lease and leaves the 807,149-byte history unchanged. The 1,000 ms limit is intentional CI/cross-machine headroom, not a target to consume. Keep parse-count, payload, and latency-growth checks: bounded journal state alone does not prevent a full-vault reparse or history-rewrite regression.

## Current Low-Risk Optimizations

The current startup path also includes a few small scheduling optimizations aimed at weaker machines:

- initial task refresh now runs immediately instead of waiting an extra frame, so Inbox becomes useful sooner
- blocked-task relation hydration starts earlier after first paint
- onboarding and saved-filter hydration use shorter deferred timeouts so UI state stabilizes sooner without moving them onto the critical render path
- built-in plugin bootstrap can load enabled built-ins in parallel in the web path
- task-service hot paths now avoid whole-database scans for child lookup and reminder-tag hydration
- bulk tag updates resolve shared tags once per batch instead of once per task

## Bundle and Chunk Budget

Vite's default 500 kB chunk warning is treated as an investigation trigger, not as an automatic release blocker. The accepted local-first budget is:

- default Inbox route code should stay lean and avoid AI/voice provider registries on first render
- AI and voice provider chunks may exceed 500 kB when users explicitly open/configure those features
- `pnpm build` warnings must be recorded here or fixed before a 9+ closure/release claim

The web SQLite/sql.js loader is dynamically imported from `bootstrap-web.ts` so persistence helpers can validate recovered database bytes without pulling the browser database client into unrelated chunks. Current production builds still report browser-externalized Node modules for optional AI/voice provider code, plugin network validation, crypto key-file support, and the diagnostics helper's Node persistence path; the local TTS dependency also leaves an ONNX Runtime WASM `new URL(...)` reference for runtime resolution. Those chunks are not on the default Inbox interaction path and are accepted warnings for the trusted local-first target. If future build output reports `INEFFECTIVE_DYNAMIC_IMPORT`, either restore the lazy boundary or document why the eager import is intentional.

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
