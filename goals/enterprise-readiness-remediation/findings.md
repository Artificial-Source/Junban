# Enterprise-Readiness Finding Register

This register is the release-scope source of truth for `goals/enterprise-readiness-remediation/execplan.md`. Add only evidence-backed findings with a realistic user, security, data, reliability, accessibility, performance, operability, or maintenance consequence. Subjective polish and speculative redesign do not belong here.

## Status and closure rules

- **Open:** confirmed and not implemented.
- **Characterized:** root cause and bounded fix are known; implementation remains.
- **In progress:** assigned to the current integrated milestone.
- **Resolved:** implemented, validated, reviewed where required, and documented.
- **External activation:** repository work is complete; credentials or real-platform action remains.
- **Accepted limitation:** requires explicit repository-owner approval and rationale.

Every Critical, High, and material Medium item must end as Resolved or External activation. Normal audit expansion freezes after Milestone 7. A later review item that materially reopens a completed milestone requires repository-owner re-approval.

## Prioritized register

| ID | Severity | Finding and impact | Evidence | Effort | Dependencies | Milestone | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SEC-000 | High | Public health routes exposed saved diagnostics. Unauthenticated callers could learn internal paths/failure state. | `src/server.ts`, `vite-api-routes/misc.ts`; Remote Server ExecPlan | Small | None | Baseline | Resolved in `5f971c3` |
| TEST-001 | High | Full E2E was not a trustworthy release gate: 49 failures comprised stale optional-plugin/Settings tests, broken native built-in staging, and leaked settings/plugin/filter state. | `tests/e2e/**`, shared test reset, loader regression tests; final no-retry run 197/197 | Medium | Baseline commit | 1 | Resolved (Milestone 1A) |
| SEC-001 | High | Standalone loopback Hono can issue a runtime session cookie through a reverse proxy when `API_TOKEN` is absent, enabling full-admin remote access in a plausible deployment. | `src/config/api-exposure.ts`, `src/server.ts`; reproduced security audit | Medium | TEST-001 | 2 | Open |
| SUP-001 | High | Mutable GitHub Action tags run with release-write access and updater signing secrets. Upstream compromise could publish malicious signed updates. | `.github/workflows/release.yml` | Small | None | 2 | Open |
| DATA-001 | High | Packaged Tauri sql.js persistence remains caller-driven, misses some mutation paths, and cannot await flush on native Quit. Recent data can be lost. Milestone 1 serialized in-process writes and teardown, but ownership/quit durability remains. | `src/bootstrap-web.ts`, `src/db/persistence.ts`, `src/ui/api/**`, `src-tauri/src/lib.rs` | Large | Direct-mode harness now available | 3 | Open (write race mitigated) |
| CON-001 | High | Recurring completion is not conditional/idempotent and composite completion/import operations are not atomic. Retries can create duplicate recurrences or expose partial state. | `src/core/tasks.ts`, `src/core/import-execution.ts`; duplicate recurrence probe | Large | Runtime transaction design | 3 | Open |
| PLG-001 | High | Plugin activation still lacks a full per-plugin lifecycle state machine; concurrent loads can duplicate `onLoad` and corrupt cleanup/registry state. Milestone 1 added permission generations, failed-load rollback, guarded revoke/uninstall, and native staging. | `src/plugins/loader.ts`, `src/bootstrap-web.ts` | Medium | Native loader and permission transitions now covered | 3 | Open (trust races mitigated) |
| NOT-001 | High | Desktop reminders use renderer polling and browser notifications; native Tauri notification permissions, delivery, action routing, sleep/resume reconciliation, and background guarantees are absent. | `src/ui/hooks/useReminders.ts`, `src-tauri/**` | Large | DATA-001, CON-001 | 4 | Open |
| NOT-002 | High | Reminder deduplication by task ID loses reschedules and failed-clear retries; timestamps are not consistently UTC; concurrent clients can duplicate delivery. | `src/ui/hooks/useReminders.ts`, reminder queries/tools | Large | CON-001; reminder schema decision | 4 | Open |
| NOT-003 | High | Notification/toast/default-offset settings are disconnected from runtime behavior, so users cannot reliably disable or configure delivery. | `src/ui/views/settings/general/NotificationSection.tsx`, `src/ui/App.tsx` | Medium | NOT-001/002 | 4 | Open |
| UX-001 | High | Task mutation errors are swallowed; callers clear input, close UI, play success feedback, and create undo history despite failed persistence. | `src/ui/context/TaskContext.tsx`, `src/ui/hooks/useTaskHandlers.ts`, `src/core/undo.ts` | Medium | Typed mutation outcome | 5 | Open |
| SEC-002 | Medium | Plugin downloads lack expected digest/signature verification and safe expanded-archive limits/link rejection. Substitution or archive bombs are possible. | `src/plugins/installer.ts`, `sources.json` | Medium | Registry schema/docs | 2 | Open |
| SEC-003 | Medium | Node/server/CLI data, WAL, Markdown, and diagnostic files rely on umask; shared-host files can be world-readable. | `src/bootstrap.ts`, `src/db/client.ts`, storage/diagnostics paths; reproduced under umask `022` | Medium | Cross-platform permission helper | 2 | Open |
| SEC-004 | Medium | Plugin/install network logs can include URL userinfo, query strings, signed URLs, or API keys. | `src/plugins/api.ts`, `src/plugins/installer.ts`, `src/utils/logger.ts` | Small | Shared redaction helper | 2 | Open |
| SEC-005 | Medium | The updater calls Tauri process relaunch, but the native process plugin/capability is absent, delaying update activation. | `src/ui/views/settings/AboutTab.tsx`, `src-tauri/Cargo.toml`, capabilities | Small | Tauri config tests | 2 | Open |
| SEC-006 | Medium | Packaged Remote Server URLs conflict with the static Tauri `connect-src` CSP. The feature fails or tempts unsafe wildcard CSP changes. | `src-tauri/tauri.conf.json`, `src/ui/views/settings/DataTab.tsx` | Medium | Native network-policy decision | 2 | Open |
| SUP-002 | Medium | Releases auto-publish and lack complete checksum, SBOM, provenance, Authenticode, and notarization trust evidence for first installs. | `.github/workflows/release.yml`, `docs/guides/RELEASES.md` | Large | SUP-001; external credentials for final signing | 2/7 | Open |
| RUST-001 | Medium | `cargo audit` reports 18 untriaged warnings, including unmaintained GTK3 bindings and unsound `anyhow`/`glib` advisories. | `src-tauri/Cargo.lock`; 2026-07-12 audit | Medium | Upstream dependency graph | 2/7 | Open |
| TEST-002 | Medium | Tauri development and E2E used Hono/better-sqlite3 while packaged desktop uses direct services/sql.js. | `pnpm test:packaged-runtime`; real `createWebDb`, sql.js/SQLiteBackend, mocked Tauri AppData, task/settings/plugin/chat restore | Large | TEST-001 | 1/3 | Resolved baseline; native shell remains DIST-001 |
| API-001 | Medium | Hono and Vite adapters duplicate contracts and drift in URL parsing, typing, validation, error masking, and parity coverage. | `src/api/**`, `vite-api-routes/**`, ADR 0001 | Large | SEC-001 landed first | 3 | Open |
| ARCH-001 | Medium | Several settings/comment/session/memory adapters bypass application services and manually own saves/events, causing inconsistent validation and invalidation. | `src/api/comments.ts`, `src/ui/api/**`, `src/core/event-bus.ts` | Large | DATA-001 | 3 | Open |
| STOR-001 | Medium | Markdown transactions copy the entire data tree for common mutations and lack a shared SQLite/Markdown contract suite; cost scales with the whole vault. | `src/storage/markdown-backend.ts`, storage tests | Large | Backend contract tests | 3/6 | Open |
| ARCH-002 | Medium | Bootstrap, server startup, plugin loader, and UI shell concentrate unrelated lifecycle/orchestration responsibilities, increasing regression risk. Refactor only demonstrated boundaries. | `src/bootstrap-web.ts`, `src/server.ts`, `src/plugins/loader.ts`, `src/ui/App.tsx` | Large | DATA-001, API-001 | 3/6 | Open |
| A11Y-001 | Medium | Settings lacks complete dialog/focus semantics; toggles/selects lack accessible names/state; task/chat cards contain invalid list/nested controls and undersized targets; default shell controls have scoped contrast/target findings. | Automated axe fingerprints plus `src/ui/views/Settings.tsx`, settings components, `TaskItem.tsx`, `ChatTaskCard.tsx` | Medium | Automated gate established | 5 | Open with blocking regression gate |
| NOT-004 | Medium | Reminder date/time editing commits midnight prematurely and interprets UTC slices as local time; small landscape layouts can clip controls. | `src/ui/components/DatePicker.tsx`, reminder metadata components | Medium | NOT-002 canonical time model | 4/5 | Open |
| UX-002 | Medium | Quick Capture hides after emitting an unacknowledged event; failed persistence loses user confidence and may lose the draft. | `src/ui/views/QuickCapture.tsx`, `src/ui/app/useAppHandlers.ts` | Medium | UX-001, DATA-001 | 5 | Open |
| PERF-001 | Medium | Optional voice/AI runtime files are duplicated in the web output; `dist/` is 136 MiB and Linux AppImage 172.8 MiB despite optional use. | `vite.config.ts`, production build inventory | Medium | Preserve offline expectations | 6 | Open |
| PERF-002 | Medium | Native desktop startup and practical memory/resource baselines are missing, so “lightweight” cannot be demonstrated cross-platform. | Baseline evidence gap | Medium | Stable desktop runtime | 6/7 | Open |
| DIST-001 | Medium | Clean installation, upgrade, uninstall, and package smoke proof is incomplete across Windows/macOS/Linux; source guidance is asymmetric. | Release/setup docs and workflow audit | Large | Runtime and release changes | 7 | Open |
| DX-001 | Medium | `pnpm check` is described as the main local gate but CI runs additional coverage/E2E/audits/builds; stale native ABI recovery is not part of clean setup diagnostics. | `package.json`, contributor/setup docs; initial ABI failure | Small | Final command matrix | 8 | Open |
| DOC-001 | Medium | Public docs need one professional path for install, verify, update, uninstall, support, troubleshooting, notification guarantees, data/recovery, platform limits, and maintainer activation. Historical “9+” claims must not be current evidence. | `README.md`, `docs/README.md`, guides, historical goals | Medium | All behavior milestones | 8 | Open |
| TEST-003 | Medium | Native notification/scheduler logic has no Rust test surface; the current Tauri crate builds with zero Rust tests. | `cargo test` baseline | Medium | NOT-001 implementation | 4/7 | Open |
| TEST-004 | Medium | Importing executable `src/server.ts` in Vitest installs process-level fatal handlers; combined runs have intermittently called `process.exit(1)` despite all projects passing separately. | Two observed worker aborts; `src/server.ts` process handlers | Medium | Separate app creation from process startup | 3 | Open |
| DOC-002 | Low | Open-source governance and docs tooling need low-cost hardening: code of conduct/support discoverability and repository-root/path-escape clarity. | `.github/**`, docs audit | Small | None | 8 | Open |
| EXT-001 | External | Public Apple notarization, Windows Authenticode, protected GitHub Environment settings, and real OS notification/install verification require maintainer credentials or hosted-platform administration. | Platform/release limits | External | Repository configuration complete first | 7/9 | External activation pending |

## Milestone 0 characterization notes

The 49 full-E2E failures are not one regression:

- **22 failures:** optional built-in views were moved from legacy `feature_*` flags to opt-in plugin activation; tests still use the old contract.
- **20 failures:** Settings tests use old tab names and old toggle ownership/counts. Current labels are Essentials, Advanced, AI, and Extensions.
- **7 failures:** Timeblocking activation returns HTTP 400 because `stageBuiltinForNativeImport()` copies only the plugin leaf into `/tmp`; imports such as `../../lifecycle.js` cannot resolve.
- **Secondary determinism issue:** `/api/test-reset` does not reset settings, saved filters, plugin permissions, or plugin settings. Failed tests skip inline cleanup and retries inherit state.
- **Secondary UX/security issue:** `approveAndLoad()` writes plugin permission before loading and does not restore the previous permission when load fails.

The minimum Milestone 1 implementation was to repair native built-in staging and approval rollback; update E2E to activate current built-in plugins and use current Settings labels; reset every E2E-owned setting/plugin/filter state; assert setup responses; and run the full suite with retries disabled before restoring normal CI retry policy.

## Milestone 1 closure evidence

- Full Playwright now passes 199/199 with one worker and retries disabled; smoke includes the accessibility gate and passes 17/17.
- `pnpm check` passes with 268 Vitest files and 2,993 tests.
- `pnpm test:packaged-runtime` recreates the real sql.js factory/direct-service graph from disposable mocked Tauri AppData and restores task, setting, plugin, timeblock, and chat/session state.
- Browser persistence writes are serialized with dirty retry; service disposal is single-owner and recreation waits for teardown. Native quit acknowledgement remains DATA-001.
- Axe scans use exact node/related-node fingerprints, scan Inbox/main and app shell/navigation plus Settings, retain JSON evidence through CI HTML reports, and fail if known nodes are replaced by unknown violations.
- Independent review fixes landed for stale plugin approval rollback, guarded toggle/uninstall revocation, accessibility evidence stability, Playwright/Vitest discovery, and persistence teardown races.
- Remaining known barriers stay open under A11Y-001, DATA-001, PLG-001, TEST-003, and TEST-004 rather than being waived by the baseline milestone.
