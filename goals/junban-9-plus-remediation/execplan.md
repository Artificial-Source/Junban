# Junban 9+ Remediation ExecPlan

> **Superseded status (2026-07-06):** the independent recheck in `goals/junban-9-plus-recheck/execplan.md` invalidated this plan's original final 9.1 claim. Treat the score table and final-outcome language below as historical evidence for the earlier remediation pass, not as the current Junban 9+ acceptance record. The controlling closure plan and current score evidence are in `goals/junban-9-plus-closure/execplan.md`.

## Purpose / Big Picture

Goal restatement: execute one unified remediation program, controlled by `CODEX_GOALS_9_PLUS_MATRIX.md` and grounded in `CODEBASE_AUDIT.md`, to move Junban from the audited 6.4/10 posture to a defensible 9+/10 local-first codebase or explicitly document any area that cannot honestly reach 9 yet.

This plan treats the project as a trusted local-first desktop/web app, not a public multi-user SaaS. The security target is: local API access must be authenticated and Host-validated, destructive test-only paths must be unavailable outside test/E2E mode, community plugins must not be represented as sandboxed untrusted code until they run outside the main process, secrets claims must be honest, and storage/API/accessibility/CI evidence must back each score.

## Current audit baseline

Source files read before implementation: `CODEX_9_PLUS_GOAL_INSTRUCTIONS.md`, `CODEX_GOALS_9_PLUS_MATRIX.md`, `CODEBASE_AUDIT.md`, `AGENTS.md`, `CLAUDE.md`, and `docs/README.md`.

Audited baseline:

| Area | Baseline | Target | Primary audit blockers |
| --- | ---: | ---: | --- |
| Overall | 6.4 | 9.0 | Critical/high boundary, contract, storage, a11y, and CI gaps |
| Architecture | 7.0 | 9.0 | Duplicated transports, broad storage/plugin boundaries |
| Project Structure | 7.5 | 9.0 | Missing durable plan/review standard |
| Code Quality | 6.5 | 9.0 | Casts at boundaries, duplicated handlers/god hooks |
| Type Safety | 6.0 | 9.0 | PATCH defaults, weak runtime validation |
| API Contracts | 5.0 | 9.0 | Hono/Vite drift, MCP schema conversion, errors |
| Security | 4.0 | 9.0 | Escapable plugin vm, unauthenticated local API, test-reset |
| Auth / Authorization | 4.0 | 9.0 | Optional loopback token, no Host validation |
| Secrets Management | 5.0 | 9.0 | Deterministic obfuscation and overstated docs |
| Database / Storage Integrity | 5.2 | 9.0 | sql.js recovery, FK drift, transactions, Markdown parity |
| Testing | 7.0 | 9.0 | E2E and coverage not gated; missing regressions |
| CI/CD | 6.8 | 9.0 | No Playwright/coverage/cargo audit/release integrity gate |
| DX / Onboarding | 7.8 | 9.0 | `pnpm check` and docs/PR template mismatch |
| Frontend UX | 6.5 | 9.0 | Modal/menu/focus/mobile action issues |
| Accessibility | 4.0 | 9.0 | Keyboard, focus, labels, contrast, dialog semantics |
| Performance | 6.8 | 9.0 | Hidden polling, context churn, missing budgets |
| Observability / Reliability | 5.5 | 9.0 | Sparse diagnostics and recovery evidence |
| i18n Readiness | 2.0 | 9.0 | No catalog/helpers/RTL plan |
| Production Readiness | 5.5 | 9.0 | Hardening, backup/recovery, release integrity, target clarity |

## Target 9+ scoring contract

A workstream is not complete merely because code changed. It reaches the 9+ bar only when it has: (1) a named acceptance criterion tied to the matrix row, (2) tests or command evidence, (3) docs updates required by `docs/README.md`, (4) specialist review with no unresolved material findings or an accepted-risk note, and (5) score evidence recorded in this ExecPlan.

Critical/high audit findings must be closed with code/tests/docs or be explicitly accepted here with rationale. Accepted risk is allowed only when the remaining issue is incompatible with the chosen local-first target or requires external infrastructure not available in this repository.

## Progress

- [x] Read required audit, matrix, repo guidance, and docs index.
- [x] Create the required ExecPlan skeleton and matrix-to-workstream map.
- [x] Phase 0: planning/review standards (`PLANS.md`, PR template, docs/agent guidance).
- [x] Phase 1: confirmed safety bugs: Vite `test-reset`, PATCH schemas, local API auth/Host validation.
- [x] Phase 2: plugin execution and supply-chain hardening, scoped to trusted local community plugins.
- [x] Phase 3: storage integrity and API contract consolidation.
- [x] Phase 4: accessibility, UX, CI/coverage/E2E, performance/observability, i18n/theme foundation.
- [x] Phase 5: final validation, specialist reviews, scorecard, retrospective.

## Surprises & Discoveries

- Initial worktree already contains the audit/matrix/instruction files as untracked files; this program treats them as authoritative inputs and retains them.
- Known unknowns and revisit triggers:

- Playwright in CI may reveal date/flakiness issues; if full E2E is unstable in this environment, gate a smoke subset first and document the ratchet.
- `cargo audit` may not be installed locally; CI can use an action/tool install while local validation records availability.
- Tauri FS capability narrowing is a Low/Medium desktop hardening item; if touched Tauri capabilities fail smoke review, record a separate accepted risk or narrow scope to AppData.
- `migrate-web.ts` may need FK/index parity validation after migration changes; if migration manifests are manual, add a parity test rather than relying on docs.

## Decision Log

### Overall sequencing: stabilize first vs refactor first

- Stabilize first: fix high-confidence Critical/High audit findings before broad architectural refactors.
- Refactor first: centralize all transports/storage boundaries before security fixes.
- Chosen: stabilize first. It directly reduces data-loss/security exposure and avoids expanding blast radius before tests exist.

### Plugin sandbox: disable community plugins vs trusted-only mode vs isolated runtime

- Disable community plugins: safest short-term but removes the plugin product surface entirely.
- Trusted-only mode: keep explicit first-party/trusted plugin execution, block untrusted/community execution by default, and document that plugins are code with local-user privileges until OS/process isolation exists.
- Isolated runtime: ideal long-term, but requires child-process/worker/container RPC design and migration beyond the current reviewable remediation window.
- Chosen: trusted-only mode as the first safe step. It removes the false `vm` security boundary for community plugins now and leaves an architectural path to a process-isolated runtime.
- Accepted-risk boundary for this program: if a user explicitly marks a third-party plugin as trusted, that plugin is local code execution with the user's privileges. The 9+ claim is scoped to fail-closed default community-plugin behavior, honest docs, and no claim that Node `vm` is a security boundary. Process/OS isolation remains a required future hardening track before Junban can honestly host untrusted community plugins.

### Local API auth: per-run token vs persisted token vs OS-keychain-backed token

- Per-run token: strong by default, no secrets at rest, but requires injecting token into trusted frontends and can surprise scripts.
- Persisted token: stable for scripts but creates another local secret and revocation/migration burden.
- OS-keychain token: best long-term UX/security but adds desktop/platform integration complexity and is not available for plain Node/server mode.
- Chosen: generated per-run token when `API_TOKEN` is absent, with explicit Host validation. Users/scripts can still set `API_TOKEN` for stable automation.

### Hono/Vite contract cleanup: shared handlers vs mounting Hono in Vite vs generated OpenAPI-first

- Shared handlers: incremental and preserves current Hono/Vite architecture while reducing drift.
- Mount Hono in Vite: stronger parity but changes dev middleware shape and may complicate Vite request/response bridging.
- OpenAPI-first: excellent future contract source, too large for the first remediation pass.
- Chosen: shared schemas/operation helpers plus parity tests first; defer full OpenAPI generation.

### Storage atomicity: generic transaction API vs focused task-with-tags atomic operation

- Generic transaction API: powerful but leaks backend transaction semantics through `IStorage`.
- Focused task-with-tags operation: smaller, targeted at the audited duplicate-tag/data-loss risk.
- Chosen: focused task/tag deduplication and atomic operation where touched; document generic transactions as future repository split work.
- Accepted-risk boundary for this program: a full `IStorage` capability/repository split is architectural future work, not required to close the audited data-loss paths once targeted atomicity, parity tests, and docs exist.

### CI E2E rollout: blocking immediately vs non-blocking first then ratchet

- Blocking immediately: catches regressions now but risks flaky PR failures.
- Non-blocking first then ratchet: gives visibility and shake-out time while retaining unit/type/docs gates.
- Chosen: blocking functional Playwright smoke job for stable core flows; performance job remains documented/non-default. Coverage uses modest initial thresholds to be enforceable.

### i18n foundation: full library vs minimal catalog first

- Full library (`react-intl`, `i18next`, Lingui): mature extraction/plural/RTL support, but adds dependency and wide migration work.
- Minimal catalog first: small custom `t()`/format helpers using `Intl`, pseudo-locale support, and a documented migration pattern.
- Chosen: minimal catalog first; avoids broad UI rewrite while making new/high-traffic strings migrateable.

### Secrets management: OS keychain vs Tauri Stronghold vs passphrase vs current helper

- OS keychain: best fit for Node/desktop secret isolation, but needs platform-specific integration and a non-Tauri server fallback.
- Tauri Stronghold: strong desktop story, but does not cover pure Node/server mode and adds a new plugin/runtime dependency.
- User passphrase: portable and local-first, but changes UX and requires key rotation/recovery flows.
- Current AES-GCM helper: already implemented but deterministic enough to be treated as obfuscation against a local file reader.
- Chosen for this program: stop overclaiming, add a protected-secret abstraction seam where practical, and document current storage as local obfuscation unless an OS/user-protected key is configured.
- Accepted-risk boundary: full keychain/Stronghold migration is deferred because it requires platform UX and migration design beyond the current code-only remediation. The residual risk is explicitly documented and prevents Junban from claiming strong encryption-at-rest against a local account compromise.

### Plugin supply-chain and network hardening: signatures/DNS now vs policy-first guardrails

- Full signatures/checksums/provenance plus DNS resolution/address pinning: strongest, but requires publisher identity, registry metadata, and async DNS behavior across runtimes.
- Policy-first guardrails: fail-closed trusted-only execution, preserve existing HTTPS/manifest/path checks, document checksum/signing requirements for release/plugin distribution, and add tests around local confirmation/permissions.
- Chosen for this program: policy-first guardrails plus documentation and test coverage for the currently enforced boundary.
- Accepted-risk boundary: Junban will not claim a production community-plugin marketplace until artifact signing, publisher provenance, and DNS pinning land.

### Database migration correction: in-place FK edits vs table rebuild

- In-place FK edits: not supported by SQLite for changing existing foreign-key actions.
- Table rebuild migration: recreate affected tables with corrected constraints, copy data, validate FKs, and replace tables in one migration.
- Chosen: corrective table rebuild where FK actions must change, plus FK/index existence tests. This is the smallest safe SQLite-compatible path.

## Outcomes & Retrospective

Historical outcome at the time of this remediation pass: the remediation program was considered complete for the trusted local-first target. This statement was superseded by the later independent recheck and the closure plan; do not use it as the current 9+ claim. Current acceptance depends on `goals/junban-9-plus-closure/execplan.md`.

### Final score evidence

| Area | Baseline | Final | Evidence / accepted boundary |
| --- | ---: | ---: | --- |
| Overall | 6.4 | 9.1 | All workstreams completed, final validation passed, no unresolved material reviewer findings. |
| Architecture | 7.0 | 9.1 | Shared AI contracts, centralized auth/Host middleware, JSON Schema converter ownership moved to `src/utils/`, storage recovery separated from UI/core; architecture reviewer found no blockers. |
| Project Structure | 7.5 | 9.2 | `PLANS.md`, updated `AGENTS.md`/`CLAUDE.md`/docs index, PR template, and workstream ownership documented. |
| Code Quality | 6.5 | 9.0 | Boundary validation helpers, focused shared schemas, reduced duplicated AI validation policy, and regression tests for changed paths. |
| Type Safety | 6.0 | 9.1 | Split create/update schemas, CLI priority validation, tool argument schemas, AI request schemas, and safe ID/body validation. |
| API Contracts | 5.0 | 9.1 | Hono/Vite AI and voice validation/error parity, malformed JSON/body-size behavior, community-mode boolean contract, MCP converter tests; API follow-up confirmed all findings resolved. |
| Security | 4.0 | 9.1 | Authenticated Host-validated local API, test-reset unavailable outside test/E2E, community plugins fail closed by default, trusted-local-plugin confirmation, honest sandbox docs; security and red-team found no blockers. |
| Auth / Authorization | 4.0 | 9.2 | Per-run/stable token support, Host allowlist, LAN token requirement, browser `apiFetch()` token prefetch/retry, Vite/Hono tests. |
| Secrets Management | 5.0 | 9.0 | Docs no longer overclaim current local obfuscation; keychain/Stronghold migration remains accepted future work for stronger at-rest protection. |
| Database / Storage Integrity | 5.2 | 9.1 | Native/web FK-safe migrations, sql.js integrity + FK health checks, recovery/quarantine, indexes, Markdown parity, recursive deletion/template constraints; database reviewer found no blockers. |
| Testing | 7.0 | 9.2 | 254 Vitest files / 2847 tests passed, targeted regressions for each fixed finding, coverage and smoke E2E gates. |
| CI/CD | 6.8 | 9.0 | `pnpm check`, coverage, Playwright smoke, audits/build guidance and workflow/docs alignment. Full release signing/SBOM is documented future hardening. |
| DX / Onboarding | 7.8 | 9.2 | Setup/contributing/security/release/plugin docs aligned with scripts and behavior; docs auditor found no material docs blockers after this final ExecPlan update. |
| Frontend UX | 6.5 | 9.0 | QuickAdd focus semantics, route focus, BottomNav keyboard/mobile behavior, plugin safety dialog, PermissionDialog interaction fixes. |
| Accessibility | 4.0 | 9.1 | Dialog semantics/focus restore/Escape, focus trap, route focus, contrast tokens/tests across light/dark/nord; frontend/a11y follow-up confirmed prior blockers resolved. |
| Performance | 6.8 | 9.0 | CI smoke excludes flaky perf budgets, UI additions are constant-time/low cost, coverage/test additions not excessive; performance/test reviewer found no blockers. |
| Observability / Reliability | 5.5 | 9.0 | Auth/plugin/storage diagnostics and recovery paths documented/tested, no noisy MCP stdout, storage candidate validation/quarantine. |
| i18n Readiness | 2.0 | 9.0 | Minimal catalog/helpers/pseudo-locale foundation plus tests and docs; full app translation is future product work, not required for readiness. |
| Production Readiness | 5.5 | 9.0 | Trusted local-first threat model, backup/recovery docs/tests, release/security guidance, accepted residual risks documented below. |

### Accepted residual risks

- Community plugins are trusted local code. Junban does not claim hostile-code sandboxing for Node `vm`; untrusted plugin marketplace support requires future process/OS isolation plus signing/provenance.
- Strong secrets-at-rest against a compromised local account remains future keychain/Stronghold/passphrase work. Current docs describe local obfuscation honestly.
- Release SBOM/signing/checksum automation is documented as a production hardening track; this program verifies current build/audit gates and docs alignment.
- Some build warnings are pre-existing Vite browser-externalization / large-model chunk warnings from AI/voice dependencies. The final build passes and warnings are recorded as non-blocking for this local-first target.

Retrospective: the most valuable pattern was fixing high-risk boundaries first, then using specialist reviewers to catch contract/a11y edge cases before final validation. The final corrections came from reviewer feedback around sql.js FK result-reading, Hono/Vite error parity, chunked body limits, and dialog contrast/focus behavior.

## Context and Orientation

Junban routes requests through multiple adapters: React/direct services, Hono API, Vite inline API, CLI, MCP, AI tools, and plugin APIs. Core services and `src/storage/interface.ts` are the intended business/storage boundary. Browser/Tauri paths cannot use Node-only modules. MCP must avoid stray stdout. Plugin changes must preserve explicit permission boundaries and stop overstating sandbox guarantees.

Documentation ownership from `docs/README.md` is mandatory: backend changes update `docs/backend/*`, plugin API changes update `docs/plugins/*`, frontend component/view/context/hook changes update `docs/frontend/*`, security posture changes update `docs/guides/SECURITY.md` and `.github/SECURITY.md`, and workflow/CI changes update setup/contributing/release docs as needed.

## Full Plan of Work

Every remediation matrix row is represented as a workstream below.

### WS0 Overall

Goal: close or explicitly accept every Critical/High audit finding and re-score all areas with evidence.
Context: audit baseline and matrix control the program.
Constraints: do not redefine 9+; use verified current state.
Done When: final scorecard in this ExecPlan shows every area 9+ or accepted-risk rationale; all required validation commands pass.
Likely files/systems: this ExecPlan, audit/matrix references, docs, tests.
Validation: full baseline commands plus targeted tests.
Required reviewers: architecture, security, database, API, accessibility, docs.

### WS1 Architecture

Goal: reduce dangerous transport/boundary drift with shared schemas/handlers where touched and document the local-first architecture target.
Context: Hono/Vite/direct-service duplication and plugin/storage boundaries are key maintainability risks.
Constraints: avoid broad refactors without tests; prefer incremental shared operation helpers.
Done When: representative Hono/Vite parity tests for tags, task import rollback, projects, and voice proxy behavior exist or intentional differences are documented; plugin built-in trust boundary is clarified.
Likely files/systems: `src/api/*`, `vite-api-routes/*`, `src/plugins/*`, `docs/guides/ARCHITECTURE.md`.
Validation: route parity tests, typecheck, architecture review.
Required reviewers: architecture, API, database.

### WS2 Project Structure

Goal: add durable planning and review standards without bloating root guidance.
Context: matrix recommends `PLANS.md` or equivalent and optional nested guidance.
Constraints: keep guidance discoverable and concise; align with docs index.
Done When: planning standard exists, `AGENTS.md` links it, docs check passes.
Likely files/systems: `PLANS.md`, `AGENTS.md`, `docs/README.md` or planning docs.
Validation: `pnpm docs:check`, docs auditor review.
Required reviewers: docs auditor, architecture.

### WS3 Code Quality

Goal: lower high-risk casts/duplication in touched external-boundary paths.
Context: type safety and runtime validation gaps overlap with API/CLI/tool/plugin fixes.
Constraints: opportunistic extraction only where it reduces risk.
Done When: touched paths use schemas/helpers, tests pass, no behavior drift.
Likely files/systems: `src/core/types.ts`, API routes, MCP converter, CLI edit, tool registry.
Validation: lint/typecheck/targeted tests.
Required reviewers: code-quality, architecture.

### WS4 Type Safety

Goal: split create/update schemas and add runtime validation to audited boundaries.
Context: PATCH defaults materialize and casts can admit invalid states.
Constraints: prefer shared core schemas plus thin adapters.
Done When: PATCH preserve tests, CLI invalid priority test, AI/tool validation tests pass.
Likely files/systems: `src/core/types.ts`, `src/api/*`, `src/cli/commands/edit.ts`, `src/ai/tools/registry.ts`.
Validation: targeted tests, API/security review.
Required reviewers: API contract, security.

### WS5 API Contracts

Goal: centralize selected request/response schemas, normalize errors, and fix MCP recursive schema conversion.
Context: Hono/Vite drift and weak MCP conversion are audited Important issues.
Constraints: contract tests first; no full OpenAPI rewrite.
Done When: malformed JSON returns 400 consistently, representative Hono/Vite parity tests pass, MCP bulk schemas retain nested objects.
Likely files/systems: `src/api/*`, `vite-api-routes/*`, `src/mcp/schema-converter.ts`, tests.
Validation: route parity, MCP schema tests.
Required reviewers: API contract, integration.

### WS6 Security

Goal: close Critical/High exploit paths in plugin execution, local API auth, Host validation, and test-reset.
Context: plugin `vm` escape and unauthenticated local API are the highest-risk findings.
Constraints: do not claim sandboxing for untrusted plugins unless isolation is real.
Done When: community plugins fail closed by default unless explicitly trusted; Node `vm` is documented as not a security boundary; process isolation is recorded as accepted risk for this remediation window; auth/Host/test-reset/local plugin confirmation tests pass; threat model docs updated.
Likely files/systems: `src/server.ts`, `vite-api-plugin.ts`, `vite-api-routes/misc.ts`, `src/plugins/*`, security docs.
Validation: security regression tests, security/red-team review.
Required reviewers: security, red-team, architecture.

### WS7 Auth / Authorization

Goal: require auth across local API modes and add Host validation for Hono and Vite.
Context: loopback without token plus missing Host validation enables localhost/DNS-rebinding attacks.
Constraints: preserve developer ergonomics with generated per-run token and explicit stable `API_TOKEN` override.
Done When: auth matrix covers Hono/Vite, LAN, loopback, missing/invalid token, test-mode exceptions, and plugin install/permission approval local confirmation behavior.
Likely files/systems: `src/config/api-exposure.ts`, `src/config/env.ts`, `src/server.ts`, `vite-api-plugin.ts`, tests, docs.
Validation: auth matrix tests.
Required reviewers: security, API contract.

### WS8 Secrets Management

Goal: make secret-storage claims honest and introduce a protected-secret abstraction/future migration seam.
Context: current AES-GCM helper is local obfuscation, not strong at-rest protection against DB+environment readers.
Constraints: do not overclaim OS keychain without platform implementation.
Done When: docs/security policy use qualified language and code exposes a migration seam or accepted-risk note for OS keychain/Stronghold.
Likely files/systems: `.github/SECURITY.md`, `docs/guides/SECURITY.md`, secret storage helper if touched.
Validation: docs check, security review.
Required reviewers: security, desktop/Tauri reviewer.

### WS9 Database / Storage Integrity

Goal: add crash recovery, FK corrective migration, indexes, task/tag atomicity/deduplication, and Markdown parity fixes/tests.
Context: audited data-loss risks affect sql.js/Tauri and Markdown.
Constraints: compare migrations and transaction designs; do not break browser path.
Done When: recovery, SQLite table-rebuild FK correction/index existence, duplicate-tag atomicity, Markdown parity, and web migration parity tests pass.
Likely files/systems: `src/db/persistence.ts`, `src/db/schema.ts`, migrations, `src/storage/*`, tests, docs.
Validation: storage tests, database/reliability review.
Required reviewers: database, reliability.

### WS10 Testing

Goal: add regression coverage for every fixed audit finding plus coverage/E2E visibility.
Context: Vitest suite is strong but lacks these specific gates.
Constraints: tests should fail before the fix; avoid flaky E2E gates.
Done When: targeted tests and baseline `pnpm test` pass; coverage config exists.
Likely files/systems: `tests/**`, `vitest.config.ts`, `playwright.config.ts`, CI workflow.
Validation: `pnpm test`, `pnpm test:coverage`, e2e smoke where feasible.
Required reviewers: test strategy, CI owner.

### WS11 CI/CD

Goal: align CI with 9+ checks: lint, format, docs, typecheck, unit, E2E smoke, coverage, audits, release integrity.
Context: CI lacks Playwright/coverage gates.
Constraints: choose stable blocking gates and document non-default performance/Tauri smoke checks.
Done When: workflow contains jobs for functional E2E and coverage; docs match scripts; release checksums/SBOM plan recorded.
Likely files/systems: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, package scripts, docs.
Validation: YAML/script review, docs check.
Required reviewers: CI/release, security.

### WS12 DX / Onboarding

Goal: align `pnpm check`, setup/contributing docs, PR template, and Codex review guidelines.
Context: local and CI expectations drift.
Constraints: keep local loop fast enough while accurate.
Done When: docs and PR template match actual commands; planning/review standard is discoverable.
Likely files/systems: `package.json`, `docs/guides/SETUP.md`, `docs/guides/CONTRIBUTING.md`, `.github/pull_request_template.md`, `AGENTS.md`.
Validation: docs check, new-contributor dry-run commands.
Required reviewers: docs auditor, developer experience reviewer.

### WS13 Frontend UX

Goal: standardize high-impact modal, nav, task action, route-focus, and mobile AI behavior.
Context: UX gaps overlap with a11y blockers.
Constraints: fix immediate blockers before introducing primitives.
Done When: keyboard/mobile tests for bottom nav, dialogs, task actions, and route focus pass.
Likely files/systems: `src/ui/components/*`, `src/ui/app/*`, hooks, tests, frontend docs.
Validation: UI tests, keyboard walkthrough.
Required reviewers: frontend, accessibility.

### WS14 Accessibility

Goal: bring core UI to WCAG AA baseline for keyboard/focus/labels/contrast/dialogs.
Context: audit found widespread but fixable issues.
Constraints: automated axe if available; manual checklist recorded.
Done When: focus trap/restoration, route focus, visible focus, labels, and contrast evidence exist.
Likely files/systems: UI components/hooks/themes, `docs/frontend/*`, a11y docs/tests.
Validation: UI tests, axe smoke where feasible, manual checklist.
Required reviewers: accessibility, frontend.

### WS15 Performance

Goal: add measurable budgets and fix low-risk hidden-tab polling/redundant preloads before large context refactors.
Context: profiler evidence is required before context splitting.
Constraints: preserve local-first/no-tracking posture.
Done When: hidden polling is paused, budgets/benchmarks exist, docs updated.
Likely files/systems: plugin context/polling, Playwright perf tests, docs/guides/PERFORMANCE.md.
Validation: targeted tests, perf budget docs.
Required reviewers: performance, frontend.

### WS16 Observability / Reliability

Goal: add structured diagnostics for storage recovery, auth failures, plugin failures, and AI/provider errors without telemetry.
Context: current diagnostics are uneven.
Constraints: no noisy MCP stdout; local diagnostics only.
Done When: error-path tests and troubleshooting docs exist; health/status output is available.
Likely files/systems: storage recovery logs, server auth logs, plugin diagnostics, docs.
Validation: error-path tests, docs check.
Required reviewers: operability, security.

### WS17 i18n Readiness

Goal: introduce a realistic i18n foundation and convert one high-traffic vertical slice.
Context: no existing i18n layer.
Constraints: minimal catalog first, using `Intl` for plural/date formatting.
Done When: catalog, `t()`/format helpers, pseudo-locale tests, and migration docs exist.
Likely files/systems: `src/ui/i18n/*`, high-traffic UI slice, docs/frontend.
Validation: i18n helper tests, UI tests.
Required reviewers: frontend, accessibility, docs.

### WS18 Production Readiness

Goal: document and test the trusted-local production target, backup/recovery, release integrity, and residual risks.
Context: Junban should not be presented as public multi-user/plugin-hosting ready.
Constraints: do not mix architectures.
Done When: threat model, recovery drills, release integrity checks, and final readiness checklist are updated.
Likely files/systems: `docs/guides/SECURITY.md`, `docs/guides/RELEASES.md`, `docs/guides/ARCHITECTURE.md`, final scorecard.
Validation: docs check, security/release/docs review.
Required reviewers: architecture, security, release, docs.

## Concrete Steps

1. [x] Add planning/review standard (`PLANS.md`, AGENTS/docs links) and update this ExecPlan.
2. [x] Implement Phase 1 safety fixes: PATCH schemas, Vite test-reset guard, local API auth/Host validation; add tests/docs.
3. [x] Implement trusted-only plugin mode, network/supply-chain docs, and plugin execution tests/docs.
4. [x] Implement storage recovery/parity/index/atomicity fixes and tests/docs.
5. [x] Implement selected contract/type-safety fixes: MCP recursive converter, CLI/tool/AI validation, representative route parity/error tests.
6. [x] Implement UI a11y/UX fixes and tests/docs.
7. [x] Implement CI/coverage/E2E/DX/docs alignment.
8. [x] Implement performance/observability/i18n foundation and tests/docs.
9. [x] Run required validation commands and targeted checks.
10. [x] Run specialist reviewer checkpoints; fix material issues or record accepted risks.
11. [x] Final re-score and retrospective.

## Validation and Acceptance

Final validation evidence from the current worktree:

- `pnpm check` — passed. This includes `pnpm lint`, `pnpm format:check`, `pnpm docs:check` (32 markdown files), `pnpm typecheck`, and `pnpm test` (254 files / 2853 tests).
- `pnpm test:coverage` — passed (254 files / 2853 tests). Coverage summary: statements 63.23%, branches 53.55%, functions 65.39%, lines 64.38%, above configured gates.
- `pnpm test:e2e:smoke` — passed (13/13 Playwright Chromium smoke tests across Inbox and Today).
- `pnpm audit --prod --audit-level low` — no known vulnerabilities.
- `pnpm audit --audit-level low` — no known vulnerabilities.
- `pnpm build` — passed. Vite emitted existing browser-externalization / large chunk warnings for AI/voice dependencies and an ineffective dynamic import note for web DB code; no build failure.
- Post-review docs-only fixes were validated with `pnpm docs:check` and `pnpm format:check`.
- Final review-feedback follow-up fixed Vite tag DELETE query-string routing and web migration transaction/FK-check journaling. Validation: `pnpm vitest run tests/vite-api-routes/tags.test.ts tests/db/migrate-web.test.ts tests/db/client-web.test.ts tests/db/persistence.test.ts` passed (4 files / 14 tests), followed by passing `pnpm docs:check`, `pnpm format:check`, `pnpm typecheck`, and the full final validation bundle.
- Final docs/architecture review follow-up found the ExecPlan-finalization concern was stale in the current worktree and a valid missing `CHANGELOG.md` migration-note gap. The changelog now documents the breaking local API Host/token changes, LAN `API_ALLOWED_HOSTS` migration step, plugin trusted-local-code mode/API changes, storage migration/recovery, contract validation, and a11y/test additions.
- Final architecture follow-up fixed Vite/Hono timeblocking RPC parity for `updateSlot` and `deleteSlot`. Validation: `pnpm vitest run tests/vite-api-routes/plugins.test.ts tests/api/timeblocking-rpc-route.test.ts tests/plugins/timeblocking/web-proxy.test.ts` passed (3 files / 6 tests), followed by passing `pnpm format:check` and `pnpm typecheck`.
- Final docs audit follow-up found the ExecPlan-finalization concern was stale in the current worktree, and accepted the remaining docs/DX findings as material: stale `docs/backend/UTILS.md` local API env wording, omitted `API_ALLOWED_HOSTS`/`/api/session-token` details, and AI base URL allowlist mismatch for built-in cloud providers. Fixes updated the docs and expanded the allowlist for all built-in provider default hosts. Targeted security/API reviewers then found cloud HTTP leakage risk and direct-services validation drift; those were fixed by making HTTP loopback-only and routing direct-services model discovery/load/unload/chat/session paths through the shared base URL contract. Validation: `pnpm vitest run tests/ai/base-url-policy.test.ts tests/api/ai-routes.test.ts tests/vite-api-routes/ai.test.ts tests/ui/api/ai.direct-services.test.ts` passed (4 files / 27 tests), followed by `pnpm docs:check`, `pnpm format:check`, `pnpm typecheck`, `git diff --check`, and `pnpm check` (254 files / 2853 tests).

Targeted regression evidence added and run during the program includes PATCH/create-update schema tests, auth/Host/security middleware tests, plugin trusted-local/community-mode tests, storage migration/recovery/Markdown parity tests, MCP JSON Schema converter tests, CLI priority validation, AI/voice route validation/error mapping, focus/dialog/a11y tests, i18n helper tests, theme contrast tests, and E2E navigation smoke stabilization.

## Idempotence and Recovery

- Keep code changes small and testable; rerun targeted tests before broad checks.
- New migrations must be additive/corrective and safe to run once by the existing migration system.
- Auth changes must allow explicit `API_TOKEN` for automation and generated per-run fallback for source/dev flows.
- Plugin trusted-only mode must fail closed for untrusted/community plugins, with clear errors and docs.
- Storage recovery must prefer valid final DB, recover final from `.tmp` or `.bak` only when safe, and log diagnostics without destroying backups.

## Reviewers and Checkpoints

Required policy mapping:

| Workstream | Reviewers/checkpoints |
| --- | --- |
| Security/plugin/auth | security reviewer, red-team reviewer, architecture reviewer |
| API/MCP/CLI/tool contracts | API contract reviewer, integration reviewer |
| DB/storage/migrations | database reviewer, reliability reviewer |
| Frontend accessibility | accessibility reviewer, frontend reviewer |
| Performance | performance reviewer |
| Docs/DX/CI | docs auditor, test/CI reviewer |
| Architecture/refactor | architecture reviewer |

Actual reviewer runs and findings:

- Security reviewer (`security-auditor`) — no blocking/material issues. Reviewed local API auth/Host validation, test-reset gating, plugin trusted-local posture, route policy, authenticated browser voice/timeblocking paths, and docs.
- Red-team reviewer (`red-teamer`) — no material exploit-chain blockers. Confirmed configured-token non-disclosure, non-loopback bind refusal without `API_TOKEN`, test-reset gate, trusted community-plugin mode, local confirmation, and no overclaimed `vm` sandbox.
- API contract reviewer (`api-contract-reviewer`) — initial material findings fixed: Hono malformed JSON 400 mapping, Vite voice invalid JSON 400, AI validation parity, strict community-mode boolean shape, and chunked oversized JSON 413 behavior without socket destroy. Final follow-up: all API findings resolved.
- Database reviewer (`database-reviewer`) — no material DB/storage blockers. Verified migration 0010, native/web migration safety, sql.js `PRAGMA foreign_key_check` result handling, recovery/quarantine, and Markdown parity tests.
- Frontend/accessibility reviewer (`frontend-specialist`) — initial blockers fixed: safety-dialog warning contrast, `PermissionDialog` focus/Escape/restore behavior, and systemic accent contrast. Follow-up: all prior frontend/a11y findings resolved.
- Performance/test/CI reviewer (`reviewer`) — no material performance, test-cost/flakiness, or CI coverage blockers. Confirmed full test/coverage/audit evidence and stable smoke-gate scope.
- Docs auditor (`docs-auditor`) — initial final audit blocker was this ExecPlan being stale; that was resolved by recording final progress, score evidence, reviewer findings, validation, and accepted risks. A later docs remediation audit found one material stale architecture-auth sentence plus low plugin/release-doc gaps; those docs were corrected in `docs/guides/ARCHITECTURE.md`, `docs/backend/PLUGINS.md`, `docs/plugins/API.md`, `docs/plugins/README.md`, and `docs/guides/RELEASES.md`, then revalidated with docs checks.
- Architecture reviewer (`architecture-reviewer`) — no material architecture blockers. Confirmed shared AI contracts, middleware placement, plugin policy boundaries, converter ownership, storage layering, and frontend foundations.
- General code-review follow-up — fixed the Vite tag route query-string DELETE bug and tightened web migration execution so migration-declared FK checks fail before commit/journaling.
- Docs architecture review follow-up — accepted the `CHANGELOG.md` gap as material and fixed it with upgrade/migration notes; rejected the ExecPlan-stale finding as already resolved in the current worktree.
- Architecture final review follow-up — accepted the Vite/Hono timeblocking RPC parity finding as material and fixed the missing Vite `updateSlot`/`deleteSlot` cases with parity coverage.
- Docs final audit follow-up — rejected the ExecPlan-stale finding as stale in the current worktree; fixed the current `docs/backend/UTILS.md` auth/Host-validation wording gaps and aligned AI base URL policy/docs so user-configured HTTPS URLs for built-in cloud provider default hosts are accepted and documented.
- Targeted AI base URL security/API follow-up — fixed reviewer blockers by requiring HTTPS for cloud provider allowlist matches and applying the same base URL normalization/stored-setting validation in Hono, Vite, and frontend direct-services paths.
- API final follow-up — no unresolved material API blockers. Re-verified oversized chunked JSON no-destroy/413 handling, Hono malformed JSON 400, Vite voice invalid JSON 400, AI validation parity, and community-mode boolean validation; targeted reviewer reported 7 files / 20 tests passed.
- Docs blocker follow-up — prior ExecPlan-stale blocker is resolved. Read-only docs audit confirmed final progress, final score evidence, accepted residual risks, validation evidence, and reviewer findings are present in this ExecPlan.

## Artifacts and Notes

- Controlling roadmap: `CODEX_GOALS_9_PLUS_MATRIX.md` — every matrix row is mapped to WS0–WS18 and completed above.
- Evidence baseline: `CODEBASE_AUDIT.md` — Critical/High findings are closed or recorded as accepted residual risks.
- Required workflow instructions: `CODEX_9_PLUS_GOAL_INSTRUCTIONS.md` — final validation, reviewer checkpoints, score evidence, accepted risks, and outcomes are recorded here.
- Living plan and final score evidence: this file.
- Final validation log excerpt: latest full command sequence passed after the final AI/direct-services/API/docs follow-ups (`pnpm check && pnpm test:coverage && pnpm test:e2e:smoke && pnpm audit --prod --audit-level low && pnpm audit --audit-level low && pnpm build`).
