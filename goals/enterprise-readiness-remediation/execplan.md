# Junban Enterprise-Readiness Audit and Remediation ExecPlan

This is a living plan. Update it after every milestone with evidence, decisions, review findings, and remaining risk. Historical audits are inputs only; completion claims must be supported by current code and fresh validation.

## Purpose / Big Picture

Junban already has a strong local-first foundation, broad tests, fast browser interactions, and unusually mature internal documentation. It is not yet ready for a professional cross-platform release because several realistic failures remain: a reverse-proxy authentication trap, non-durable desktop shutdown, non-idempotent recurring completion, renderer-only notifications, swallowed mutation failures, inaccessible controls, non-deterministic full E2E tests, large duplicated optional assets, and incomplete release trust/installation evidence.

The program will first close safety and data-loss risks, then build a durable native notification path, improve frontend correctness and accessibility, reduce measured footprint, professionalize distribution, and finish with independent specialist review. Every material finding discovered during implementation must enter the finding register and be fixed or recorded as externally blocked with an activation procedure.

## Current baseline and evidence

Fresh evidence is stored in `.tasks/task-b6e38484-e1b8-4921-af14-43f5d444ac88/evidence/baseline-2026-07-12.md`; command results are in the task `validation.md`.

Current strengths:

- `pnpm check` passes after rebuilding a stale local `better-sqlite3` binary: 264 Vitest files and 2,970 tests.
- Coverage passes at 65.37% statements, 55.26% branches, 66.46% functions, and 66.68% lines.
- Playwright smoke (15 tests), performance budgets, JavaScript audits, Linux Tauri packaging, CLI packaging, Rust tests, and strict Clippy pass.
- Browser timings are strong: 143 ms empty startup, 232 ms task refresh with 200 tasks, 7 ms task creation, 13 ms completion, and 313 ms settings open on this machine.
- The local-first, core-service, storage, plugin-permission, Tauri capability, documentation ownership, and cross-platform release foundations are worth preserving.

Current release blockers and high risks:

- Full Playwright is not green: 148 pass and 49 fail after retry.
- Standalone loopback Hono can become remotely authenticated through a reverse proxy without an explicit token.
- Release actions are not pinned to immutable commits while holding release-write/signing authority.
- Tauri sql.js persistence has uncoordinated writes and no acknowledged quit flush.
- Recurring task completion, import, and plugin lifecycle transitions are not retry/concurrency safe.
- Native Tauri notifications do not exist; reminder polling can miss reschedules, duplicate delivery, ignore settings, and mishandle timestamps.
- Task mutation failures can be presented as success.
- Eighteen Rust audit warnings, including unmaintained GTK3 bindings and unsound `anyhow`/`glib` advisories, remain open until remediated or documented as upstream-blocked with dependency paths and upgrade triggers.

Footprint baseline:

- Web output: 136 MiB, dominated by duplicated optional ONNX/voice assets.
- Linux AppImage: 172.8 MiB; deb/rpm: 27.4 MiB each; native binary: 38 MiB.
- CLI tarball: 117 KiB; unpacked CLI build: 1.1 MiB.

The completed Remote Server hardening was preserved in baseline commit `5f971c3` after explicit repository-owner approval. Its health-response disclosure fix is recorded as resolved rather than reopened. Task Flow runtime artifacts remain local under ignored `.tasks/`.

## Target scoring or acceptance contract

The work is accepted only when all of the following are true:

1. Every Critical, High, and material Medium finding in the live register is implemented and verified, or is blocked solely by an external credential/platform requirement with a tested configuration and activation guide.
2. No route permits unauthenticated mutation outside the explicitly documented local development bootstrap. Plugin trust claims match actual isolation, secrets are redacted, and release jobs use least privilege and immutable dependencies.
3. Desktop writes are serialized and flush before supported quit/restart paths. Multi-write domain operations and reminder delivery are atomic or explicitly retry-safe.
4. Native reminders have a documented at-least-once/duplicate-prevention contract while the app process is running or hidden in the tray, catch up after sleep/resume, respect settings and permissions, and degrade accessibly when unavailable.
5. Critical workflows remain usable after errors, with no false success feedback or lost drafts. Keyboard, focus, labels, dialog semantics, zoom, reduced-motion, and responsive checks pass.
6. Baseline commands, full E2E, direct-mode desktop tests, production builds, audits, and practical Windows/macOS/Linux CI packaging checks pass. Dependency audit warnings must be individually triaged: remediate reachable/direct issues; record upstream-blocked warnings with dependency path, checked version/date, impact assessment, and upgrade trigger. No warning may remain unexplained or be blindly ignored.
7. Measured startup/interaction performance does not regress without an accepted reason. Web and installer footprint budgets are based on the final measured baseline and optional assets are not duplicated unnecessarily.
8. Users can install, upgrade, uninstall, verify, troubleshoot, and remove desktop/CLI/web builds using clear platform-specific guidance. Releases include checksums, SBOM/provenance where GitHub supports it, and credential-ready signing/notarization configuration.
9. `README.md`, canonical docs, changelog/roadmap, contributor guidance, security/support policies, and implementation remain synchronized.
10. The final report states evidence, external activation steps, and limitations without claiming certification or platform testing that did not occur.

## Progress

- [x] Read repository governance and canonical architecture/security/release/performance docs.
- [x] Record fresh quality, coverage, performance, bundle, CLI, Linux desktop, audit, and test baselines.
- [x] Complete independent architecture, security, frontend, tooling, and documentation reconnaissance.
- [x] Obtain repository-owner confirmation, preserve Remote Server work in baseline commit `5f971c3`, seed `findings.md`, and characterize the 49 full-E2E failures.
- [x] Milestone 1 — deterministic full E2E, packaged direct-runtime characterization, accessibility regression gate, and reviewed baseline fixes.
- [x] Milestone 2 — security, privacy, and release trust hardening.
- [x] Milestone 3 — runtime lifecycle, persistence, concurrency, and contract correctness.
- [x] Milestone 4 — durable reminders and native notifications.
- [ ] Milestone 5 — frontend correctness, accessibility, and resilient UX.
- [ ] Milestone 6 — performance, footprint, and maintainability improvements.
- [ ] Milestone 7 — cross-platform installation, CI, release, and supply-chain completion.
- [ ] Milestone 8 — open-source docs, DX, support, and operational guidance closure.
- [ ] Milestone 9 — integrated validation, independent reviews, fixes, and final report.

## Surprises & Discoveries

- A stale native dependency initially made hundreds of tests fail even though source was healthy. Clean-install and ABI diagnostics need explicit coverage.
- The initial smoke suite passed while full E2E had 49 deterministic failures. Focused reproduction divided them into 22 stale optional-plugin tests, 20 stale Settings tests, and 7 Timeblocking failures caused by broken native built-in staging; incomplete test reset also leaked settings/plugin/filter state. Milestone 1A repaired those causes, and the integrated full suite now passes 197/197 with retries disabled.
- Browser interactions are already fast; distribution weight, direct-mode durability, and native background behavior are higher-value performance work than speculative render rewrites.
- The release workflow is broad and cross-platform, but automatic publication, mutable action tags, and absent checksums/provenance weaken its trust story.
- Existing documentation is mature but some “9+” historical claims are not supported by current native notification and full-suite evidence.
- Fresh frozen installation reconciled substantial local `node_modules` drift and again required rebuilding `better-sqlite3`; clean-install ABI diagnostics remain DX-001.
- Executable `src/server.ts` process handlers have intermittently terminated combined Vitest workers even though separate projects and repeated standalone `pnpm check` pass. This is tracked as TEST-004 for the Milestone 3 app/process separation.
- Milestone 2 branch-local validation missed several cross-boundary defects: legacy updater artifact assumptions, tag/draft mutability, signing secrets present during builds, PAX metadata bypasses, reverse-proxy bootstrap parity, and recovery paths that could discard or change data. Repeated integrated security, red-team, contract, database, and lead-review gates drove these to fail-closed designs.
- POSIX privacy enforcement correctly rejected this checkout's group-writable ancestors. E2E now uses a private per-user temporary database through cross-platform Playwright environment injection instead of touching repository development data.
- GitHub provides no atomic verify-and-publish draft API, and built-in write collaborators can edit releases. The workflow minimizes the final race to one protected step and blocks publication until immutable releases and release-access review are explicitly activated; complete elimination requires external GitHub authorization controls.
- Milestone 3 review showed that retry safety must bind identity, payload fingerprint, in-flight execution, post-commit durability, and lifecycle reservation together. Applying only one layer can still duplicate provider/tool work or acknowledge the wrong mutation.
- Markdown can remain safe and responsive without a watcher subsystem when writes use authenticated touched-path journals, physical-vault locking, and a measured 15,000-recognized-file ceiling. Larger vaults remain readable and have a dedicated verified Markdown-to-SQLite migration path.
- Packaged sql.js durability requires native file and directory synchronization; browser filesystem APIs alone cannot honestly acknowledge power-loss-safe publication.
- Durable notification delivery needs two independent identities: a globally leased owner and one canonical task/time occurrence. Review also showed that sleep-safe client authority must charge both request-start wall duration and active monotonic duration against the server-derived relative TTL; resume events alone are not an ordering boundary.
- During final E2E validation, unrelated host container-network churn caused Chromium `ERR_NETWORK_CHANGED` for batches of same-origin Vite modules before React mounted. Retained traces distinguish this external dev-server navigation failure from product startup; configured retries passed, and every affected product spec passed repeatedly without retries once the network was stable.

## Decision Log with alternatives compared

### D1 — Keep Junban local-first instead of turning it into a SaaS

Chosen: preserve the trusted single-owner local/remote model. Harden its boundaries and document shared-token limitations.

Rejected: add users, roles, MFA, cloud services, or mandatory server infrastructure. That would expand the product rather than remediate the supported scope.

### D2 — Use a runtime-owned persistence lifecycle

Chosen: one serialized/coalescing persistence coordinator with `markDirty`, `flush`, and `dispose`, plus a Tauri quit handshake.

Rejected: add more caller-side `save()` calls. That preserves the current omission/race failure mode.

### D3 — Define reminders as durable occurrences

Chosen: normalized UTC occurrence identity, atomic claim/delivery state, catch-up after resume, and native Tauri delivery while the process runs/ is hidden.

Rejected: continue renderer intervals with task-ID-only deduplication. It cannot satisfy reschedule, retry, duplicate, or background requirements.

### D4 — Keep separate transports but converge contracts

Chosen: retain Hono, Vite, and direct adapters, backed by typed transport-neutral operations, shared validation/error mapping, and parity tests.

Rejected: immediately delete one transport or perform a wholesale server rewrite. Existing runtime needs make that unnecessarily risky.

### D5 — Prefer generated native installers over custom install scripts

Chosen: Tauri NSIS/MSI, DMG/updater archives, AppImage/deb/rpm, npm/CLI tarball, and static web output as the primary paths. Source-install scripts remain developer conveniences, not the principal distribution mechanism.

Rejected: maintain bespoke privileged install scripts for every OS. Native packaging and package-manager conventions provide safer upgrade/uninstall semantics.

### D6 — Optimize optional assets before core UI micro-optimizations

Chosen: remove duplicate WASM/model files or fetch/cache optional local models on demand, then establish measured total-size budgets.

Rejected: broad React rewrites while the existing interaction benchmarks already pass comfortably.

### D7 — Preserve history with milestone commits

Chosen: baseline Remote Server work is committed separately, and each integrated milestone receives a focused conventional commit only after its validation passes. Task Flow runtime artifacts stay ignored; the live ExecPlan, finding register, behavior docs, and tests are committed with their owning milestone.

Rejected: one final monolithic commit or automatic commits of unvalidated agent branches. Both weaken rollback, review, and ownership evidence.

### D8 — Require explicit network credentials

Chosen: all protected standalone Hono and Vite-inline API paths require an explicit `API_TOKEN`; no HTTP request property is treated as proof that the caller is the local desktop user. Production Tauri remains local/direct, while Tauri development uses the explicit-token dev backend.

Rejected: runtime-cookie bootstrap inferred from loopback socket, Host, Origin, or forwarding headers. A local reverse proxy can reproduce those properties, so the contract could not fail closed.

### D9 — Build before protected post-build signing

Chosen: compile and package without signing credentials, then expose updater/OS credentials only to protected, constrained post-build signer commands. Publication is byte-bound to an immutable Actions candidate and guarded by tag, checksum, attestation, immutable-release, and access-review checks.

Rejected: running package installs, Vite, Cargo build scripts, or tag-controlled repository verifiers while signing or release-write authority is present.

### D10 — Bound Markdown scale and provide verified migration

Chosen: enforce a measured ceiling of 15,000 recognized Markdown files at the lock-scoped journal boundary, keep over-limit vaults readable/exportable, allow true deletions, and provide `junban storage migrate` for verified full-fidelity transfer into uncapped SQLite.

Rejected: a watcher-based invalidation subsystem during the correctness milestone, or calling the partial JSON import path “lossless.” The former adds platform-specific state complexity; the latter omits persisted categories and cannot safely migrate an over-limit vault.

### D11 — Make retry identity end-to-end

Chosen: pair stable request IDs with canonical payload fingerprints, bounded retained outcomes, shared in-flight execution, serialized session admission, and post-commit persistence acknowledgement across AI and direct operations.

Rejected: adapter-only retries or generated identities hidden from callers. Those approaches can duplicate side effects, replay the wrong payload, or permanently consume retry-cache capacity.

### D12 — Own reminder scheduling in shared storage

Chosen: persist UTC occurrence identities and a 90-second global owner lease renewed every 30 seconds; wake a hidden Tauri renderer with a Rust-owned heartbeat; deliver immediate least-privilege native notifications; and use browser notifications only as a web fallback. Local authority fails closed on sleep, stale responses, settings refresh failures, ambiguous release, or lease-generation change.

Rejected: rely on Tauri's desktop notification plugin as a scheduler or infer durable delivery from renderer timers. The pinned desktop plugin supports immediate show/permission operations but not the cross-platform durable schedule, action, or activation contract Junban needs.

## Outcomes & Retrospective

Not yet available. At completion this section will compare before/after quality, security, performance, resource, bundle, installer, notification, accessibility, and documentation evidence; list accepted external activation steps; and explain any material deviation from the plan.

## Context and Orientation

Primary composition and runtime files:

- Node services: `src/bootstrap.ts`, `src/server.ts`
- Browser/Tauri services: `src/bootstrap-web.ts`, `src/ui/api/direct-services.ts`
- Hono/Vite transports: `src/api/`, `vite-api-plugin.ts`, `vite-api-routes/`
- Domain and storage: `src/core/`, `src/storage/`, `src/db/`
- Plugin trust/lifecycle: `src/plugins/`
- UI and reminders: `src/ui/`, especially `src/ui/hooks/useReminders.ts` and settings/reminder components
- Native desktop: `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`, capabilities and Tauri configs
- Packaging/release: `package.json`, `scripts/`, `.github/workflows/`, `install.sh`
- Canonical docs: `docs/README.md` and its ownership map

Implementation work will be assigned to bounded coder-agent branches using isolated worktrees. The owner session will inspect each returned diff, integrate it into the live working tree, run milestone validation, and only then request independent review. Parallel branches are allowed only for non-overlapping file ownership.

## Full Plan of Work

### Milestone 0 — Preserve current work and establish the live register

- Capture the existing dirty diff and classify it correctly as completed-but-uncommitted Remote Server hardening. Map its health-response disclosure fix as already addressed evidence rather than reopening or double-counting it in Milestone 2.
- Ask the repository owner to choose the baseline treatment. Preferred: authorize one focused baseline commit (or short integration branch) containing only the already-validated Remote Server work. Fallback if the owner declines: export that exact diff, apply it to a temporary integration branch, and base every relevant worktree on that branch. No implementation worktree starts until one path is confirmed.
- Do not commit, reset, reformat, or overwrite user-owned changes without that explicit repository-owner decision.
- Create a finding register with ID, severity, evidence, impact, owner milestone, dependencies, status, tests, docs, and accepted-risk/external-blocker fields. Seed it immediately with every known baseline item, including the 49 full-E2E failures, reverse-proxy auth risk, persistence/concurrency/reminder issues, release-action risk, 18 Rust audit warnings, duplicate ONNX assets, and platform-validation gaps.
- Add newly discovered material issues through Milestone 7; cosmetic preferences stay outside the release-blocking register. Freeze normal audit expansion after Milestone 7. Milestone 9 review findings may still be added, but any finding that materially reopens an earlier milestone requires repository-owner re-approval of scope and sequencing.
- Reproduce the full E2E failures in focused groups and distinguish product defects from fixture/config/order contamination.

Exit: the repository owner has selected an executable baseline path, implementation agents can start without guessing about ownership, the known register is seeded, and the full-suite failure has a characterized root cause.

Completed evidence: repository-owner authorization; baseline commit `5f971c3`; `findings.md`; targeted Remote Server tests (25/25); `pnpm check` (264 files, 2,970 tests); and focused debugger reproduction of the E2E failure groups and state leakage.

### Milestone 1 — Make the baseline deterministic

- Fix full E2E setup/isolation so all supported features and plugin state start predictably and tests are order-independent.
- Add a production-like Tauri/direct-service test profile covering sql.js mutation, persistence, restart, settings, plugin state, and chat/session state.
- Add targeted characterization tests before changing reverse-proxy auth, recurring completion, concurrent plugin activation, overlapping saves, reminder rescheduling, and mutation failures.
- Add automated accessibility tooling for critical views, keeping component/keyboard tests as the primary regression layer.

Exit: `pnpm check`, full Playwright, and the direct-mode characterization suite provide a trustworthy baseline.

Completed evidence: shared authenticated/loopback-only E2E reset parity; native built-in staging; guarded approval/revoke/uninstall transitions; full Playwright 199/199 with retries disabled; smoke 17/17; `pnpm check` with 268 files/2,993 tests; packaged direct-runtime persistence/restart through real `createWebDb`; serialized dirty-retry writes and teardown; exact-fingerprint axe scans for Inbox/app shell/Settings; retained CI HTML/JSON evidence; production build; and independent security, architecture, correctness, and accessibility review fixes.

### Milestone 2 — Security, privacy, and release trust

Milestone 2 exclusively owns auth/cookie/token/health-route behavior in `src/server.ts` and related bootstrap files. It must land and pass its security/contract checks before Milestone 3 refactors those same files around transport-neutral operations.

- Restrict runtime-cookie bootstrap to explicit local development; require `API_TOKEN` for standalone/proxied Hono and test reverse-proxy/Host/CORS combinations.
- Pin GitHub Actions to reviewed commit SHAs, minimize job permissions, isolate signing/upload authority, and require a protected manual publication environment.
- Verify plugin archive digests/signatures; reject links/device entries and enforce expanded-byte, file-count, depth, and per-entry limits.
- Enforce private storage/diagnostic/key permissions on POSIX and appropriate Windows ACL behavior; safely repair existing files.
- Redact URL userinfo/query/fragment and common secret fields from logs and support bundles.
- Resolve packaged Remote Server CSP behavior without wildcard network access.
- Install/configure the native Tauri process plugin so updater relaunch matches documented behavior.
- Add checksums, SBOM, and GitHub provenance generation early enough that later release work builds on them.

Exit: security and red-team reviewers find no unresolved material exploit path in the supported trust model.

Completed evidence: explicit-token Hono/Vite auth with reverse-proxy and Host/CORS parity tests; Tauri production-local/dev-backend separation; exact restart-only process capability; SHA-256 plugin registry v2 with compressed/decompressed tar limits and unsafe-type rejection; HTTPS-only bounded remote registry fetch with DNS/private-IP/redirect defenses; typed non-200 install failures; private POSIX ownership/mode/ancestor enforcement; atomic cross-platform writes; authenticated/locked Markdown recovery with rollback poisoning and shared metadata preservation; legacy/support URL redaction; SHA-pinned Actions/toolchains; zero Rust vulnerabilities and an expiring per-advisory warning policy; secretless desktop builds followed by protected post-build signing; package-specific updater metadata; cryptographic updater-signature verification; checksums, SPDX SBOM, attestations, immutable candidate/tag/remote-asset binding, and guarded manual publication. Final integrated `pnpm check:ci` passed with 3,160 Vitest tests, four platform-safe skips, coverage, 17 E2E smoke tests, both audits, and the production build; Rust check/test/Clippy/fmt/audit and a clean CLI tarball install also passed. Full Playwright remained 199/199 with one worker and retries disabled after the auth transition.

External activation retained under SUP-002/SUP-003/EXT-001: create and protect `release-signing`, `release-staging`, and `production-release`; enable immutable releases and protected immutable `v*` tags; set `IMMUTABLE_RELEASES_ENABLED=true` and `RELEASE_ACCESS_REVIEWED=true` only after restricting release mutation rights; add updater/Apple/Windows credentials; and execute real Windows/macOS/Linux signing/install/update verification. GitHub's non-atomic draft publication API is documented honestly rather than claimed solved in code.

### Milestone 3 — Runtime lifecycle, data integrity, and contracts

Milestone 3 preserves the landed Milestone 2 security behavior and owns the operation/error-envelope/parity refactor around it. It may not redesign or relax authentication while converging adapters.

- Introduce an application runtime lifecycle with shared service construction and explicit `start`, `flush`, and `dispose` behavior.
- Replace caller-owned sql.js saves with a serialized/coalescing persistence coordinator. Await flush on supported Tauri quit/update/relaunch paths and verify crash-recovery files.
- Make recurring completion, child cascade, import, restore/reorder where needed, and other composite writes atomic or idempotent. Add uniqueness/conditional-transition safeguards.
- Add a per-plugin lifecycle state machine so approve/load/unload/revoke requests join or serialize transitions.
- Move raw settings/comments/session/memory mutations behind small application services and emit post-commit change events.
- Introduce typed transport-neutral operations, canonical error envelopes, URL/ID parsing, and parity tests across Hono, Vite, and direct adapters.
- Run a common storage contract suite against SQLite and Markdown. Replace full-tree Markdown transaction copying with touched-file journaling or efficient backend batch operations if measurements confirm the current amplification.
- Add migration backups, corruption diagnostics, restore instructions, and data-integrity tests without touching development data.

Exit: retries, concurrent calls, quit/restart, transport choice, and storage backend choice preserve documented invariants.

Completed evidence: runtime-owned direct persistence with pre-mutation lifecycle reservations and acknowledged native shutdown; side-effect-free server composition and bounded process drain; atomic recurring completion/import/cascade/reorder operations; serialized generation-safe plugin lifecycle; typed application operations and canonical Hono/Vite/direct/MCP error contracts; fingerprinted bounded idempotency for direct and AI mutations; common SQLite/Markdown contracts; live SQLite connection leases and safe restore/migration backups; native-fsynced packaged sql.js publication; canonical physical Markdown locks, collision-proof paths, authenticated touched-file journals, and incremental generation cache; measured 15,000-file Markdown ceiling plus verified full-fidelity Markdown-to-SQLite migration; and exact async plugin command outcomes. Final integrated evidence includes `pnpm check:ci` with 309 files/3,599 tests and four safe skips, coverage, 17 E2E smoke tests, both audits, and production build; full Playwright 199/199 with retries disabled; packaged-runtime persistence; CLI build/migration smoke; Rust check/test/strict Clippy/fmt/audit; and the 15,000-file benchmark at 645.1 ms median with one changed file parsed/hashed. Lead, API, database, architecture, concurrency, and correctness review findings were resolved; the final capacity and database gates were clear.

### Milestone 4 — Durable native notifications

- Define reminder semantics in docs and tests: normalized UTC occurrence identity, at-least-once attempt while the process runs, duplicate prevention, retry, catch-up, snooze/dismiss, edit/delete/complete behavior, recurrence, and explicit-quit limits.
- Add any safe reminder-delivery schema/migration needed for atomic claims and diagnostics.
- Make one delivery owner explicit for Remote Server/shared-client use rather than allowing every client to notify. Default contract: a persisted 90-second delivery-owner lease renewed every 30 seconds; another client may claim only after expiry. Occurrence claims remain unique independently of the owner lease so late/failing workers cannot duplicate delivery. Tests may tune these intervals only with recorded evidence and concurrency-review approval.
- Wire notification, toast, default-offset, and sound settings into creation and delivery.
- Add Tauri's native notification plugin, least-privilege capabilities, permission state handling, task activation, tray/background integration, and accessible denied/unavailable fallback.
- Keep Web Notifications only as a web fallback.
- Correct reminder date/time editing for local wall time, UTC storage, DST/timezone changes, explicit apply, and small viewports.
- Add fake-clock unit/integration tests and a Windows/macOS/Linux manual verification matrix.

Exit: automated reminder invariants pass and native builds are ready for real-platform permission/delivery verification.

Completed evidence: migrations `0012` and `0013` add durable occurrence, claim, retry, owner-lease, and retention state with SQLite/Markdown parity and full-fidelity migration. One fresh persisted settings snapshot governs each batch; claims and acknowledgements use stable retry identities; cancelled intents can be safely rearmed while delivered occurrences remain terminal; terminal audit history is bounded. Tauri uses pinned `tauri-plugin-notification` immediate delivery through main-window-only commands plus a Rust 30-second heartbeat; web falls back to Web Notifications, accessible actionable toasts, and sound. Shutdown drains accepted work and resolves ambiguous lease release before reacquisition. Date/time editing now uses explicit Apply/Cancel, local-wall-time conversion, DST gap rejection/overlap choice, default due-time offsets, and a responsive named dialog. Final integrated validation passed `pnpm check:ci` (321 files, 3,738 tests plus four safe skips, coverage, 18 E2E smoke tests, audits, and build), packaged-runtime tests, CLI/web builds, Rust check/test/strict Clippy/fmt/audit with 10 Rust tests and zero vulnerabilities, the 15,000-task Markdown/history benchmark (678.7 ms task and 650.3 ms lease-renewal medians), accessibility E2E 3/3, and the configured full Playwright suite 200/200 with one externally induced `ERR_NETWORK_CHANGED` retry. Retained no-retry traces showed only host network-interface churn before React mounted; all affected specs passed repeated no-retry isolation. Database, security, API, architecture, concurrency, lead, and accessibility findings were resolved; real Windows/macOS/Linux permission/banner behavior and native package activation remain `EXT-001`.

### Milestone 5 — Frontend correctness, accessibility, and resilient UX

- Return typed mutation outcomes or rethrow errors so failed writes never trigger success sounds, undo entries, input clearing, selection loss, or false confirmation.
- Separate initial-load failure from local mutation errors; retain user context and provide retry near the failed control.
- Make Quick Capture request/acknowledge persistence with an idempotency key and retained draft on failure.
- Fix Settings dialog semantics/focus trap/restoration, named/stateful toggles, nested interactive task/chat controls, and any critical findings from automated/keyboard review.
- Verify loading, empty, offline, denied-permission, error, and recovery states across critical task/settings/reminder/plugin/update flows.
- Test keyboard-only use, focus order, visible focus, labels, live feedback, 200% zoom, reduced motion, 320px/mobile landscape layouts, and supported themes.

Exit: critical workflows remain understandable and recoverable under success, denial, slow loading, and failure.

### Milestone 6 — Performance, footprint, and maintainability

- Record clean-build asset composition and remove duplicate ONNX/WASM/model copies. Prefer activation-time download/cache for genuinely optional local voice models when it improves total footprint without harming offline expectations.
- Set web, installer, updater, startup, interaction, and practical memory budgets from measured post-fix results; enforce stable budgets in CI.
- Profile heavier task/plugin/Markdown paths before algorithmic changes.
- Decompose only demonstrated hotspots: shared core composition, server app vs process startup, plugin discovery vs activation, and UI feature controllers. Avoid introducing a new global state framework or speculative abstractions.
- Audit dependencies for actual runtime use and remove only those proven unnecessary or replaceable with lighter maintained equivalents.

Exit: no unexplained performance regression; material footprint reduction is demonstrated; maintainability changes have focused tests and simpler ownership.

### Milestone 7 — Installation, CI, release, and supply chain

- Make native Tauri artifacts the recommended desktop install path: NSIS/MSI for Windows, DMG/updater archives for both macOS architectures, and AppImage/deb/rpm for Linux.
- Validate safe upgrade/uninstall and data-location behavior. Preserve AppData data unless the user explicitly removes it.
- Make npm global installation and the release CLI tarball reproducible from a clean environment; document PATH, uninstall, data paths, and version verification.
- Document static web build/deployment with correct base path, CSP, persistence, and browser limitations; Docker remains optional.
- Add practical Windows/macOS/Linux PR/release jobs for Rust compile/test/clippy, Tauri build, artifact smoke inspection, installer metadata, size budgets, and updater metadata.
- Prepare Windows Authenticode and Apple Developer ID/notarization configuration with documented secret names and verification commands. Unsigned local/test channels must be labeled honestly.
- Verify checksums, SBOM, provenance, updater signatures, release contents, manual approval, and least-privilege publication end to end.

Exit: clean CI can produce and inspect every advertised artifact; credential-dependent publication has an exact activation checklist.

### Milestone 8 — Professional open-source docs and DX

- Refresh README installation choices, supported platforms, screenshots/status claims, privacy/security posture, notification guarantees, data locations, verification, limitations, and links.
- Synchronize setup, architecture, security, storage, API, plugin, notification, performance, accessibility, troubleshooting, release, and roadmap docs as each code phase lands.
- Clarify quick local checks versus CI-parity checks, native ABI recovery, platform prerequisites, clean setup, profile isolation, and support diagnostics.
- Add/refresh contribution, code of conduct, support, security reporting, issue/PR accessibility fields, upgrade/recovery, and maintainer release guidance.
- Archive or clearly label historical audit material so it cannot be mistaken for current health evidence.
- Document English-only/i18n status rather than promising unsupported localization.

Exit: a new user, contributor, security reporter, and release maintainer can each find one canonical, tested workflow from `README.md` or `docs/README.md`.

### Milestone 9 — Integrated validation, review, and closure

- Run narrow tests after every integrated batch, then the full validation contract.
- Conduct required independent specialist reviews only after integrated validation: security/red team, architecture, API/integration, database/concurrency, accessibility/frontend, performance, docs/DX, test strategy, and final lead review.
- Save findings and resolutions under the task `reviews/` directory. Fix every material finding and re-run affected and broad checks.
- Update this ExecPlan's progress, discoveries, decisions, outcomes, evidence links, and remaining external activation steps.
- Produce the final enterprise-readiness report without unsupported scoring or certification claims.

## Concrete Steps

1. Reconcile the dirty tree and freeze the finding register.
2. Dispatch one bounded isolated coder worktree for the E2E/direct-mode baseline; integrate and validate it.
3. Dispatch security/release coder batches with non-overlapping ownership where possible; integrate, validate, then run security/API/red-team gates.
4. Dispatch runtime/persistence/concurrency coder batches sequentially because they share service/storage boundaries; integrate, validate, then run architecture/database/API reviews.
5. Dispatch the reminder/native-notification batch after runtime ownership is stable; integrate and run notification, database, accessibility, and platform config reviews.
6. Dispatch frontend accessibility/error-recovery batches by feature area; integrate, run component/E2E checks, then accessibility/frontend review.
7. Dispatch measured footprint/performance and release-installation batches; integrate, compare baselines, then performance/docs/test reviews.
8. Complete docs and public governance with every code milestone rather than as an unreviewed final dump.
9. Run integrated validation, independent final review, fixes, revalidation, and final reporting. After the Milestone 7 register freeze, any review finding that would materially reopen an earlier milestone pauses implementation for repository-owner re-approval rather than silently extending the program.

## Validation and Acceptance

Minimum integrated commands, expanded when a milestone requires it:

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm test
pnpm test:coverage
pnpm test:e2e:smoke
pnpm test:e2e
pnpm test:perf
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm build
pnpm build:cli
node dist-node/cli/index.js --help
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo audit --file src-tauri/Cargo.lock
pnpm exec tauri build
```

Additional evidence:

- Direct-service sql.js mutate/flush/restart tests.
- Reverse-proxy and unauthenticated-mutation negative tests.
- Migration forward/recovery and backend contract tests.
- Fake-clock reminder concurrency/timezone/sleep/resume tests.
- Automated accessibility scan plus keyboard/focus/zoom/reduced-motion review.
- Clean CLI install/uninstall smoke and web clean-deploy smoke.
- Windows/macOS/Linux artifact matrix, installer metadata/smoke, checksums, SBOM, provenance, and updater manifest verification.
- Before/after web output, installer, updater, startup, interaction, and practical memory measurements.
- Manual native notification and signed-install matrix where CI cannot exercise OS UI behavior.

## Idempotence and Recovery

- Never reset, stash, commit, or overwrite the pre-existing dirty work without explicit ownership confirmation.
- All coder implementation/fix work uses isolated worktrees. Returned changes are inspected and integrated selectively; overlapping branches are not merged blindly.
- Database changes require a pre-migration backup, deterministic migration, integrity check, and documented restore/reset path. Tests use disposable data only.
- Persistence writes use unique staging/backup handling and serialized flushes. Quit/update waits for the supported flush path.
- Reminder delivery uses occurrence IDs and conditional claims so retries are safe.
- Plugin install/update remains atomic: verify before extraction, stage separately, then rename; failures leave the prior version usable.
- Release workflows can be rerun without duplicate publication or overwritten trusted artifacts; publication remains manual/protected.
- If a phase regresses broad checks, revert that integrated batch rather than stacking unrelated fixes on an unknown state.

## Reviewers and Checkpoints

| Checkpoint | Required independent review |
| --- | --- |
| Auth, plugins, secrets, Tauri, release trust | security auditor, red-team reviewer |
| Hono/Vite/direct, MCP/CLI/tool contracts | API contract reviewer, integration-focused reviewer |
| SQLite/sql.js/Markdown, migrations, reminder claims | database reviewer, concurrency/state reviewer |
| Runtime/service decomposition | architecture reviewer |
| Critical UI/reminder/settings flows | accessibility review, frontend review |
| Startup/render/bundle/installer/resource budgets | performance and web-performance review |
| Tests, CI, installation, contributor workflow | test-strategy review, docs auditor |
| Final integrated state | lead reviewer plus targeted security recheck |

Reviews report only material findings with severity, evidence, impact, minimal fix, and confidence. Findings are fixed before closure or recorded as an explicit external limitation accepted by the user.

## Artifacts and Notes

- Live plan: `goals/enterprise-readiness-remediation/execplan.md`
- Live finding register: `goals/enterprise-readiness-remediation/findings.md`
- Baseline commit: `5f971c3` (`feat(remote-server): harden setup and health checks`)
- Task baseline evidence: `.tasks/task-b6e38484-e1b8-4921-af14-43f5d444ac88/evidence/baseline-2026-07-12.md`
- Task validation record: `.tasks/task-b6e38484-e1b8-4921-af14-43f5d444ac88/validation.md`
- Independent reviews: `.tasks/task-b6e38484-e1b8-4921-af14-43f5d444ac88/reviews/`
- Final handoff: `.tasks/task-b6e38484-e1b8-4921-af14-43f5d444ac88/final.md`

External activation expected at closure: Apple and Windows signing credentials, GitHub Environment/ruleset administration, and real-device OS notification/install verification. These must have complete activation procedures even when credentials are unavailable.
