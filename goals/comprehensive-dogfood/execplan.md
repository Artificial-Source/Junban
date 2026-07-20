# Comprehensive Cross-Surface Dogfood ExecPlan

## Purpose / Big Picture

Junban's normal browser task lifecycle and five previously remediated browser findings are covered. This pass deliberately exercises the riskier surfaces that normal browser use does not: interrupted mutations and authentication recovery, Tauri lifecycle and native integration, multi-client consistency across tabs/CLI/MCP, backup and storage portability, temporal boundaries, and plugin/AI/voice behavior. All mutable testing uses isolated data and temporary runtime configuration. Confirmed findings receive reproducible evidence in `dogfood-output/20260719-204159-comprehensive/`.

## Current Baseline and Evidence

- Branch `developer` is clean at `36f0075` before this plan and is 159 commits ahead of `origin/developer`.
- The immediately preceding remediation gate passed `pnpm check` with 353 test files / 4,365 passed / 5 skipped, production build, 35/35 smoke/accessibility Playwright tests, and 20/20 focused planning/review/recurrence browser tests.
- The preceding focused manual retest resolved all five original findings and ended with no page/application errors and successful tracked API requests.
- Tauri environment inspection on this Ubuntu 24.04 Wayland host reports WebKitGTK 4.1, Rust 1.93, Cargo 1.93, Tauri 2.11, Xvfb, `xdotool`, and a working PipeWire/PulseAudio source and sink.
- No supported hosted-AI provider credential variable is present in the process environment. Local-provider availability will be checked without exposing secrets.

## Target Scoring or Acceptance Contract

1. **Isolation:** no repository development database, Markdown task tree, Tauri production AppData, provider credential, or user browser profile is mutated. Every server/storage test uses a unique temporary path and all long-lived processes are stopped.
2. **Fault recovery:** interrupted create/complete/delete operations either produce one durable committed result or a clear retryable failure. Recovery must not duplicate or lose tasks. Wrong and rotated tokens must fail closed and recover after valid runtime reconfiguration.
3. **Native lifecycle:** Tauri dev startup, persistence across relaunch, main-window close/quit semantics, Quick Capture hide/reopen, global shortcut registration, foreground/background notifications, and updater failure messaging are exercised where the host and development build permit. Packaging/signing/full-termination guarantees are not inferred from dev mode.
4. **Multi-client consistency:** two tabs and browser/CLI/MCP clients observe external creates/updates/completions/deletes after supported refresh/reconciliation. Stale operations fail safely; undo does not reverse another client's unrelated action.
5. **Portability:** export/backup and import/restore preserve representative tasks, hierarchy, projects, tags, relations, comments, recurrence, reminders, and settings according to the documented contract. Empty/malformed inputs fail safely. SQLite and Markdown modes use isolated storage and expose any intentional feature differences.
6. **Temporal behavior:** midnight rollover, multiple timezones, DST transitions, overdue classification, recurring generation/reversal, reminder claiming/delivery, and snooze behavior are checked with deterministic clocks or browser timezone emulation where available. Unsupported host-clock manipulation is recorded rather than approximated unsafely.
7. **Extensions:** plugin permission approval/revocation and plugin failure isolation are exercised without weakening sandbox/network boundaries. AI tool calling is tested with an available local or hosted provider only; absent provider credentials are not invented or exposed. Voice permission denial, unavailable-model/provider, interruption, and available local STT/TTS paths are exercised without transmitting private audio unexpectedly.
8. **Evidence:** every confirmed issue is reproduced at least twice and recorded immediately with screenshots/video for interactive behavior or structured terminal evidence for CLI/MCP/storage/native behavior. Blocked scenarios include an activation procedure and closest available evidence.
9. **Completion:** report counts match findings, no severe unresolved artifact/credential leak exists, all test processes are stopped, relevant source checks are rerun if fixes are made, and artifacts/plan are committed separately from any code fix milestones.

## Progress

- [x] Establish recent validated baseline and clean committed starting point.
- [x] Finalize executable context map for all six dogfood surfaces.
- [ ] Prepare isolated runtime directories, ports, profiles, and evidence report.
- [ ] Exercise fault and authentication recovery.
- [ ] Exercise Tauri lifecycle and native integrations.
- [ ] Exercise multi-tab, CLI, and MCP consistency.
- [ ] Exercise backup/import/export and SQLite/Markdown portability.
- [ ] Exercise temporal boundaries and reminder/recurrence behavior.
- [ ] Exercise plugin, AI/tool, and voice paths.
- [ ] Triage and document reproducible findings.
- [ ] Validate, clean up, update outcomes, and commit artifacts.

## Surprises & Discoveries

- The host is capable of compiling and launching Tauri dev, and has Wayland plus X11 compatibility tooling. Tauri's Linux WebKit view is not a Chromium CDP target, so native observation will use the visible desktop, logs, process/window state, and OS input/screenshot tooling rather than pretending browser CDP validates native behavior.
- `tauri info` reports the Rust notification plugin but no JavaScript `@tauri-apps/plugin-notification` package. The implementation path must be confirmed before treating that line as a defect.
- No hosted AI credential variables are present. AI configuration credentials are encrypted app settings and can be inspected only through redacted `hasApiKey`/`hasOAuthToken` API fields. Failure-state UX and any available Ollama/LM Studio provider remain in scope; successful hosted inference is externally blocked unless an already-configured in-app secret exists and can be used without exposing it.
- Settings JSON export/import is task-oriented and intentionally additive: IDs and relations do not round-trip, CSV/Markdown are more lossy, and there is no replace mode. The full-fidelity portability path is the dedicated Markdown → SQLite migration, not Settings export. Dogfood must evaluate whether the UI communicates that distinction rather than falsely requiring lossless JSON backup.
- Tauri dev uses the local Hono development backend rather than packaged AppData/sql.js. Native window/tray/shortcut behavior can be exercised in dev, while packaged persistence requires a production/no-bundle binary under isolated XDG roots.
- Local voice models are substantial downloads (roughly 40–160 MB each). Availability/error/cache behavior is in scope, but downloading every model is conditional on network and browser capabilities; blocked downloads will be recorded rather than retried indefinitely.
- MCP's `today` resource derives its date with UTC ISO slicing while browser views use local date getters. This is a concrete parity hypothesis to reproduce around a timezone/midnight boundary, not yet a confirmed finding.

## Decision Log

- **2026-07-19 — Use isolated data for every mutable surface.** Reusing `./data/dev/junban.db`, `./tasks/dev/`, or packaged AppData would make destructive recovery tests unsafe. Unique temporary paths and, for Tauri, an isolated XDG home/config/data root are required.
- **2026-07-19 — Test public behavior before source diagnosis.** Browser/native findings come from user-observable behavior. Source and existing tests may be inspected to build the matrix or diagnose a confirmed finding, but not used as a substitute for reproduction.
- **2026-07-19 — Do not fabricate unavailable external services.** Provider keys, signed updater artifacts, OS delivery after full process termination, and physical microphone/speaker quality are either exercised through an available configured integration or recorded as blocked with a concrete activation procedure.
- **2026-07-19 — Separate findings from fixes.** Dogfood evidence is recorded first. Any material code fix receives its own plan update, tests, owning documentation, isolated coder worktree, validation, and appropriate reviewer gate before retesting.

## Outcomes & Retrospective

Pending execution.

## Context and Orientation

- Browser/server composition: `src/server.ts`, `src/server-app.ts`, `src/bootstrap.ts`, `src/ui/`, `vite-api-plugin.ts`, `vite-api-routes/`.
- Native shell: `src-tauri/`, `src/ui/native-lifecycle.ts`, Quick Capture and updater/notification UI services.
- CLI/MCP: `src/cli/`, `src/mcp/server.ts`, `docs/backend/CLI.md`, `docs/backend/MCP.md`.
- Storage and portability: `src/storage/`, `src/db/`, Data settings/import/export routes, `docs/backend/STORAGE.md`, `docs/backend/DATABASE.md`.
- Time/reminders: task recurrence/completion services, `src/ui/hooks/useReminders.ts`, reminder routes, `docs/guides/NOTIFICATIONS.md`.
- Extensions: `src/plugins/`, `plugins/`, `src/ai/`, `src/ai/voice/`, and their owning backend/plugin docs.

### Executable context map

| Surface | Public execution path | Primary observations | Closest automated characterization |
|---|---|---|---|
| Fault/auth | Separate Vite frontend → disposable reverse proxy → protected Hono backend on dedicated ports; proxy can drop one response after upstream commit | UI retry identity, post-restart counts, 401 recovery, network/console | auth, transport parity, durable receipt, task mutation UI tests |
| Multi-client | Two tabs in one isolated browser context; direct CLI and real stdio MCP process share the disposable DB | stale refresh, conflict, exact undo ownership, no duplicate writes | CLI/MCP tool tests, task editing/recurrence E2E |
| Native | `pnpm tauri:dev` with isolated `DB_PATH`; optional production/no-bundle binary with isolated `XDG_*` | process/window/tray state, Quick Capture, global shortcut, native notifications, lifecycle logs | packaged-runtime, native lifecycle, Quick Capture, updater tests |
| Portability | Settings Data export/import; isolated `STORAGE_MODE=markdown`; `storage migrate --dry-run` then publish to absent SQLite destination; recovery CLI | communicated lossiness, exact migration inventory/checksum, malformed/empty behavior | export/import, storage contract, migration/recovery tests |
| Temporal | Separate timezone browser contexts and temporary deterministic Playwright harnesses; public API fixtures | local Today/overdue boundaries, DST picker behavior, recurrence/reminder state, MCP parity | date/DST, recurrence, reminder integration tests |
| Extensions | Settings/API against isolated `PLUGIN_DIR`; redacted AI config/provider reads; local-provider probes; browser permission/media controls | permission revocation, failure isolation, tool sequence, provider/model errors, voice denial/interruption/cache | plugin routes/system, AI chat/tools, VoiceContext/useVoiceCall tests |

## Full Plan of Work

### Phase 1 — Matrix and isolation

Map exact public commands/UI/API behavior, create an isolated evidence directory, assign non-default ports, generate a short-lived test token without logging it, and create unique SQLite/Markdown/XDG roots. Record environment capabilities and blockers.

### Phase 2 — Browser fault and cross-client behavior

Launch a protected isolated server and browser. Exercise offline/aborted requests, server termination/restart, token rejection/rotation, two tabs, CLI, and MCP. Verify outcomes through public reads and durable storage rather than UI appearance alone.

### Phase 3 — Native and portability behavior

Launch Tauri dev with isolated XDG and backend paths. Exercise window lifecycle, Quick Capture, notifications, updater failure, and relaunch persistence. Separately create a representative dataset, export/backup it, restore/import into clean SQLite and Markdown environments, and verify semantic equality and safe malformed-input handling.

### Phase 4 — Temporal and extension behavior

Use browser timezone emulation and supported deterministic clocks to inspect rollover, DST, recurrence, reminders, overdue, and snooze. Exercise plugin permission/failure isolation, AI configuration/tool behavior with available providers, and voice permission/provider/interruption paths.

### Phase 5 — Findings, fixes if authorized by severity, and closure

Reproduce findings twice, retain evidence, and update the report immediately. If code changes are needed, route implementation and specialist review by the affected trust boundary. Rerun the exact scenario and task-appropriate automated gates. Close browsers/native windows/servers and remove only secret-bearing temporary state, never evidence artifacts.

## Concrete Steps

1. Complete read-only surface maps and update this plan with exact commands and limitations.
2. Initialize `dogfood-output/20260719-204159-comprehensive/` with report, screenshots, videos, native, network, storage, temporal, and extension subdirectories.
3. Launch protected SQLite server and browser on dedicated ports, then execute fault/auth and multi-client scenarios.
4. Launch isolated Tauri dev and execute native lifecycle scenarios using logs, window/process inspection, screenshots, and public UI controls.
5. Execute backup/import/export and Markdown scenarios against separate destinations and record comparisons.
6. Execute temporal scenarios in separate browser sessions/timezones and extension scenarios with only available providers/devices.
7. Record findings/blockers, run relevant validations, update this plan, stop processes, scrub temporary credentials, and commit evidence.

## Validation and Acceptance

At minimum, validation records:

- public API status/outcome and post-restart task counts for interrupted mutations;
- token rejection/recovery and absence of secret values in artifacts;
- tab/CLI/MCP visible state and operation IDs without task-content diagnostics;
- Tauri process/window state, persistence, notification/updater output, and screenshots;
- pre-export versus post-import semantic comparisons and malformed-input results;
- timezone/DST/rollover observations and reminder/recurrence task state;
- plugin permission/failure behavior and AI/voice availability/error UX;
- page errors, console errors, and failed requests after each browser phase.

If source changes occur, run focused failing/passing regressions followed by `pnpm check`, relevant Playwright/native/storage suites, production build, and dependency audits as required by `PLANS.md`.

## Idempotence and Recovery

Every phase uses unique temporary roots and IDs and can be rerun without touching prior evidence. Server process IDs and ports are recorded for deterministic cleanup. Interruptions are deliberate only against isolated processes. Secret-bearing env/state files remain under `/tmp`, are never printed or committed, and are removed after cleanup. Evidence files are append-only during the session.

## Reviewers and Checkpoints

This plan begins as test-only work. If findings require code changes, use exactly the reviewer that matches the dominant risk for the integrated change, plus a severe specialist gate only where mandated:

- auth/plugin/secret boundary → security auditor;
- API/CLI/MCP contract → API-contract reviewer;
- storage/import/migration → database reviewer;
- native architecture/lifecycle → architecture reviewer;
- accessibility interaction → frontend specialist or reviewer;
- docs/workflow only → docs auditor.

Review findings will be tracked by stable ID with `open`, `fixed`, `rejected`, or `deferred` status.

## Artifacts and Notes

- Comprehensive report: `dogfood-output/20260719-204159-comprehensive/report.md`
- Prior remediation report: `dogfood-output/20260719-152358-retest/report.md`
- Secret-bearing runtime state: temporary files under `/tmp` only; never committed.
