# Red Team Codebase Audit Flow

Implementation will be complete when the deep red-team audit is converted into an approved, risk-ranked remediation loop and each approved remediation batch lands with targeted tests, documentation updates, and verification evidence.

## Operating Mode

- Build mode is active after explicit user approval.
- The plan was approved through the plan approval tool before source edits began.
- This journal now records both the original audit context and implementation evidence for approved remediation batches.

## User Intent

The user requested a deep red-team review of the open source project, including vulnerabilities, performance issues, developer experience issues, and anything a senior engineer would immediately flag. The requested output is an iterative loop plan.

The user also allowed subagents for exploration. Read-only specialist agents were used across security, architecture, performance, API contracts, data integrity, frontend/UI, accessibility, DevOps/DX, testing, and documentation accuracy.

## Phase 0 Context Intake

Initial repository context was gathered before planning:

- Workspace: `/home/xn6/Projects/ASF/Junban`.
- Git branch: `developer`.
- Package manager: `pnpm@10.29.1` with `pnpm-lock.yaml`.
- Main project stack: React 19, Tailwind 4, Vite 6, Hono, TypeScript strict mode, SQLite via `better-sqlite3` or `sql.js`, Drizzle, Tauri v2, Commander CLI, MCP SDK, Vitest, Playwright.
- Primary runtime modes: Node/Hono API server, Vite dev with inline API middleware, browser/Tauri direct-services path, CLI, MCP stdio server.
- Core data flow: React UI -> frontend API layer -> Hono/Vite/direct services -> core services -> storage -> SQLite or Markdown.

## Baseline Verification

Direct commands run by the main agent:

| Command                       | Result                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `git status --short --branch` | `## developer...origin/developer`; no uncommitted changes shown in this output. |
| `pnpm docs:check`             | Passed: documentation checks passed for 32 markdown files.                      |

Read-only specialist verification also reported:

| Command                               | Result                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm audit --prod --audit-level low` | Failed with production vulnerabilities reported by the DevOps/DX audit.         |
| `pnpm audit --audit-level low`        | Failed with broader dependency vulnerabilities reported by the DevOps/DX audit. |
| `cargo audit`                         | Reported Rust advisories and registry timeout noise during the DevOps/DX audit. |
| `pnpm docs:check`                     | Passed in the DevOps/DX and docs audits.                                        |

## Documents Read

Primary instruction and project docs reviewed:

- `AGENTS.md`
- `CLAUDE.md`
- `README.md`
- `docs/README.md`
- `docs/guides/ARCHITECTURE.md`
- `docs/guides/SECURITY.md`
- `docs/guides/PERFORMANCE.md`
- `docs/guides/SETUP.md`
- `docs/guides/CONTRIBUTING.md`
- `docs/planning/ROADMAP.md`
- `CHANGELOG.md`

Area docs reviewed for drift and ownership:

- `docs/backend/STORAGE.md`
- `docs/backend/DATABASE.md`
- `docs/backend/PLUGINS.md`
- `docs/backend/MCP.md`
- `docs/frontend/API_LAYER.md`

Key config/tooling files inspected:

- `package.json`
- `tsconfig.json`
- `eslint.config.js`
- `vitest.config.ts`
- `vite.config.ts`
- `playwright.config.ts`
- `drizzle.config.ts`
- `.env.example`

## Prior Notes Sweep

- Existing `.plans/flow-codebase-cleanup.md` was read as prior context and must not be overwritten.
- No `docs/agent-notes/`, `docs/known-issues/`, `docs/decisions/`, or root `TODO.md` were found.
- Relevant TODO found: `src/main.ts:24` and `docs/planning/ROADMAP.md:299` mention starting UI or CLI based on context.
- Other TODO/REVIEW matches were fixtures, parser vocabulary, or test data rather than durable engineering notes.

## High-Level Architecture Risks

The audit found a high-complexity architecture with multiple parallel paths for the same behavior:

| Area                  | Risk                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| API routing           | Hono routes, Vite inline routes, and frontend direct-services logic can diverge.                             |
| Runtime selection     | `useDirectServices()` is a small frontend latch that changes persistence and API semantics.                  |
| Storage               | SQLite and Markdown share `IStorage` but differ in path safety, cascading behavior, persistence, and parity. |
| Web/Tauri persistence | `sql.js` exports whole DB files on mutation and web migrations are incomplete/non-idempotent.                |
| Plugins               | Community plugins rely on in-process Node `vm`; current docs overstate the security boundary.                |
| MCP                   | MCP stdio has full local data access and no auth/threat-model coverage.                                      |
| AI                    | Provider base URL configuration can become a network egress and secret-forwarding boundary.                  |

## Normalized Risk Register

This table consolidates the specialist outputs into remediation themes. Exact line references and deeper evidence are retained in the specialist audit results.

| Priority | Theme                         | Representative Findings                                                                                                                                 | Initial Direction                                                                                                            |
| -------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| P0       | Plugin sandbox trust boundary | Community plugin sandbox uses Node `vm`, host functions/objects are passed into the sandbox, docs imply stronger isolation than exists.                 | Treat community plugins as trusted or redesign isolation out-of-process; immediately correct security claims.                |
| P0       | LAN/API exposure              | Non-loopback scripts can bind without requiring `API_TOKEN`; auth is optional by default.                                                               | Refuse non-loopback startup without token unless an explicit danger flag is set.                                             |
| P0       | AI SSRF/API-key exfiltration  | Stored AI `baseUrl` is not consistently validated before write/use; provider adapters send auth headers to configured URLs.                             | Validate on write and before outbound use; block private/link-local/DNS-rebound targets.                                     |
| P0       | Markdown path traversal       | Task IDs, session IDs, and metadata paths can use unsanitized decoded path segments.                                                                    | Central safe path/ID validation plus resolve-and-confine checks.                                                             |
| P0       | Web data loss                 | `sql.js` migrations import only early migrations and rerun blindly; load failures can become empty DB overwrite.                                        | Add migration journal, import all migrations, distinguish missing file from corruption/read errors, add atomic/backup saves. |
| P0       | Supply chain                  | `pnpm audit` and `cargo audit` report significant vulnerabilities; CI does not enforce audit gates.                                                     | Update dependencies, add CI audit/build gates, align docs with reality.                                                      |
| P1       | Storage parity/data integrity | Markdown loses/desynchronizes descriptions/project names/cascades/tags/comments/relations; SQLite migrations drift from schema FK semantics.            | Storage contract suite, corrective migrations, Markdown FK parity, transaction/unit-of-work design.                          |
| P1       | API contract gaps             | Error envelopes differ; bulk/reorder/relation validation gaps; project `icon` ignored; frontend loses status/details; Vite API under-tested.            | Shared schemas, standardized error envelope, `ApiError`, route parity tests.                                                 |
| P1       | Test safety                   | E2E uses dev profile and `/api/test-reset` can delete dev data while not resetting all state; tests are not typechecked.                                | Isolated E2E profile/temp DB, stronger reset, test typecheck, runtime CLI/MCP smokes.                                        |
| P1       | Operational/DX                | `.env` onboarding is misleading because Node runtime does not load `.env`; `pnpm start`/web install do not run a full app; env vars drift from runtime. | Central env loading or command wrappers; fix start/self-hosting scripts; remove or implement dead env vars.                  |
| P1       | Desktop hardening             | Tauri permissions include unused shell execution and broad FS scope.                                                                                    | Remove unused shell plugin/permissions and narrow FS scope to required paths.                                                |
| P2       | Frontend secret posture       | Remote API token stored plaintext in localStorage; voice/API key encryption uses predictable seed.                                                      | Use stronger key storage or document as obfuscation; avoid plaintext token storage where possible.                           |
| P2       | Accessibility                 | Nested interactive controls, missing dialog semantics/focus traps, missing tablist roles, contrast failures, unlabeled progress bars.                   | Fix structural semantics first, then theme tokens and automated accessibility checks.                                        |
| P2       | Performance                   | Full task-table scans, repeated AI/MCP scans, whole-DB exports, eager AI/tool/bootstrap loading, eager heavy TaskList preload, per-item reorder writes. | Add storage-level filters/indexes, request snapshots, lazy boot, idle/worker persistence, batch writes.                      |
| P2       | Documentation drift           | SECURITY, STORAGE, DATABASE, SETUP, RELEASES, PLUGINS, MCP, PERFORMANCE, ROADMAP overclaim or drift from code.                                          | Update docs in same remediation batches and finish with documentation closeout.                                              |

## Decisions

- The remediation loop must stop harm first: external exposure, code execution trust boundaries, SSRF/key exfiltration, path traversal, silent data loss, and known supply-chain vulnerabilities come before cleanup or polish.
- The plugin sandbox cannot be described as a strong security boundary unless implementation changes to a real isolation model. Documentation-only correction is acceptable as a first containment step if redesign is too large.
- Storage and API parity require tests before broad refactors because there are multiple runtime paths and two storage backends.
- Vite inline API divergence is a structural risk. Either reuse Hono route logic or add parity tests and type/lint coverage for `vite-api-routes/`.
- More than five implementation batches are needed, so the loop must include an explicit stop/replan checkpoint before continuing past the first remediation wave.

## Iterative Loop Milestones

| Milestone                                   | Risk        | Status       | Goal                                                                                                                                      | Acceptance                                                                                                           |
| ------------------------------------------- | ----------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| M0: Audit journal and approval              | Medium      | Complete     | Preserve context and submit the plan for review.                                                                                          | This markdown journal exists, baseline commands are recorded, and the plan was approved.                             |
| M1: Normalize risk backlog                  | Medium      | Deferred     | De-duplicate findings into a tracked backlog with severity, impact, files, tests, owner, and fix ordering.                                | Every high-confidence finding has a canonical entry; duplicates and false positives are marked.                      |
| M2: Critical security/data-loss containment | High        | In progress  | Address plugin trust claims, LAN auth gate, AI base URL policy, Markdown path safety, web migration/data-loss guard.                      | Exploit-focused tests exist and pass; docs describe remaining trust boundaries honestly.                             |
| M3: Storage/API parity hardening            | High        | In progress  | Add storage contract coverage, web migration idempotency, SQLite FK corrections, API schema/error consistency, Vite/Hono parity strategy. | Backend parity tests pass for SQLite/Markdown and selected Hono/Vite contract tests pass.                            |
| M4: Operational/DX/test safety              | Medium/High | Future batch | Fix audits/CI gates, `.env` loading, full-app start/self-hosting, isolated E2E data, tests typecheck, Tauri/release hardening.            | CI/local verification matches docs; E2E cannot mutate dev data; release inputs and desktop permissions are hardened. |
| M5: Frontend/accessibility/performance      | Medium/High | Future batch | Improve secret storage posture, error recovery, modal/task semantics, theme contrast, hot-path queries, persistence jank, lazy boot.      | Targeted UI/a11y/perf tests and benchmarks cover changed paths.                                                      |
| Checkpoint: Stop and replan                 | High        | Future batch | Reassess scope after M5 before taking on additional broad changes.                                                                        | User approves next wave based on updated risk and verification state.                                                |
| M6: Documentation and future-agent closeout | Medium      | In progress  | Update docs to reflect actual behavior and durable decisions.                                                                             | `pnpm docs:check` passes and affected docs match code, tests, and threat model.                                      |

Current implementation status:

| Milestone                                   | Status      | Evidence                                                                                                                                                                                       |
| ------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0: Audit journal and approval              | Complete    | Plan approved as `iterative-red-team-remediation-2026-06-11-approved.md`.                                                                                                                      |
| M2: Critical security/data-loss containment | In progress | LAN startup guard, AI base URL validation, Markdown metadata path safety, web migration journal, sql.js integrity checks, and Tauri temp-file saves have been implemented with targeted tests. |
| M3: Storage/API parity hardening            | In progress | Task bulk/reorder/relation/PATCH payload validation now uses shared schemas in Hono and Vite inline routes; frontend fetch helpers now preserve status/details/headers through `ApiError`.     |
| M6: Documentation closeout                  | In progress | Security, setup, database, storage, AI, frontend API, utility/config docs, `.env.example`, and this journal are being updated with implemented behavior and remaining trust boundaries.        |

## Implementation Log

Approved containment changes made in the first build pass:

| Area                      | Files                                                                                                                                                            | Change                                                                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API exposure              | `src/config/api-exposure.ts`, `src/config/env.ts`, `src/server.ts`                                                                                               | Added a startup guard that refuses non-loopback API binds without `API_TOKEN` unless `API_ALLOW_UNAUTHENTICATED_LAN=true` is explicitly set.                                                   |
| AI base URL policy        | `src/ai/base-url-policy.ts`, `src/api/ai.ts`, `src/ui/api/ai/ai-config.ts`                                                                                       | Trim and validate AI provider base URLs on config write and before use; reject credentials, non-HTTP(S), private/link-local/wildcard/local/internal, and arbitrary hosts.                      |
| Markdown path safety      | `src/utils/safe-id.ts`, `src/storage/markdown/path-safety.ts`, `src/storage/markdown/persistence.ts`, `src/storage/markdown/metadata-ops.ts`, `src/api/tasks.ts` | Validate metadata IDs used as path segments, confine metadata paths, verify task existence before comments/activity, and remove empty task metadata files.                                     |
| Web/Tauri data loss guard | `src/db/migrate-web.ts`, `src/db/client-web.ts`, `src/db/persistence.ts`, `src-tauri/capabilities/default.json`                                                  | Import all web migrations, add an idempotent migration journal, fail closed on sql.js integrity errors, distinguish missing DB from read failures, and save via temp/backup files plus rename. |

Approved API contract changes made in the second build pass:

| Area                       | Files                                                               | Change                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared task validation     | `src/core/types.ts`, `src/api/tasks.ts`, `vite-api-routes/tasks.ts` | Added shared Zod schemas for bulk task IDs and task relation payloads; applied shared bulk/reorder/relation/PATCH validation to Hono and Vite task routes. |
| Vite task route parity     | `vite-api-routes/tasks.ts`                                          | Parsed request URLs before matching so `GET /api/tasks?...` hits the list route and query params are handled consistently.                                 |
| Frontend error propagation | `src/ui/api/helpers.ts`                                             | Added `ApiError` and changed response helpers to preserve HTTP status, structured validation details, and response headers.                                |

Targeted tests added or updated:

| Test file                                 | Coverage                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `tests/config/api-exposure.test.ts`       | Loopback/non-loopback API exposure guard behavior.                                                            |
| `tests/config/env.test.ts`                | `API_ALLOW_UNAUTHENTICATED_LAN` parsing/defaults.                                                             |
| `tests/ai/base-url-policy.test.ts`        | Allowed provider targets and rejected SSRF/key-exfiltration targets.                                          |
| `tests/api/ai-routes.test.ts`             | Hono AI config route rejects unsafe base URLs and saves/clears valid values correctly.                        |
| `tests/api/tasks-routes.test.ts`          | Hono task routes reject invalid bulk IDs, reorder payloads, and relation payloads before service calls.       |
| `tests/vite-api-routes/tasks.test.ts`     | Vite inline task route query matching plus invalid bulk/PATCH/relation payload rejection.                     |
| `tests/ui/api/ai.direct-services.test.ts` | Direct-services AI config applies the same base URL policy before persistence.                                |
| `tests/ui/api/helpers.test.ts`            | `ApiError` preserves status, validation details, and headers for response helpers.                            |
| `tests/storage/markdown-backend.test.ts`  | Markdown chat/task metadata traversal rejection, missing-task metadata rejection, and stale metadata cleanup. |
| `tests/db/migrate-web.test.ts`            | Fresh web migration to current schema, migration idempotency, and legacy current-schema journaling.           |

Verification completed during this pass:

| Command                                                                                                                                                                                                                                               | Result                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `pnpm vitest run tests/config/env.test.ts tests/config/api-exposure.test.ts tests/ai/base-url-policy.test.ts tests/api/ai-routes.test.ts tests/ui/api/ai.direct-services.test.ts tests/storage/markdown-backend.test.ts tests/db/migrate-web.test.ts` | Passed: 7 files, 97 tests.    |
| `pnpm vitest run tests/api/tasks-routes.test.ts tests/vite-api-routes/tasks.test.ts tests/ui/api/helpers.test.ts tests/ui/api/tasks.test.ts`                                                                                                          | Passed: 4 files, 45 tests.    |
| `pnpm typecheck`                                                                                                                                                                                                                                      | Passed.                       |
| `pnpm format:check`                                                                                                                                                                                                                                   | Passed.                       |
| `pnpm lint`                                                                                                                                                                                                                                           | Passed.                       |
| `pnpm docs:check`                                                                                                                                                                                                                                     | Passed for 32 markdown files. |
| `git diff --check`                                                                                                                                                                                                                                    | Passed.                       |

Remaining verification not run in this pass: full `pnpm test`, `pnpm check`, `pnpm build`, E2E, performance, and dependency/Rust audits.

## Handoff Packets

| Packet                 | Suggested Agent                                                                     | Scope                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Security containment   | `security-auditor` for review, `coder` for implementation                           | Plugin trust boundary, LAN auth, AI SSRF, Markdown traversal, network policy, secret storage, MCP threat model.          |
| Data integrity/storage | `database-engineer`                                                                 | Web migrations, sql.js load/save failure handling, SQLite FK drift, Markdown parity, transactions/import/export.         |
| API contracts          | `api-contract`                                                                      | Error envelope, Zod validation, `ApiError`, Hono/Vite parity, MCP resource errors, API versioning decision.              |
| DevOps/DX              | `devops-operator`                                                                   | Dependency audits, CI gates, `.env` loading, start/self-hosting scripts, Tauri capabilities, release workflow hardening. |
| Frontend/UI            | `frontend-ui`                                                                       | TaskContext recovery, localStorage token posture, prop/state hygiene, settings/runtime API UX.                           |
| Accessibility          | `accessibility-auditor` for review, `frontend-ui` for implementation                | Nested controls, dialogs/focus traps, tabs, contrast, progress bars, combobox, keyboard long-press.                      |
| Performance            | `performance-auditor` for review, `coder` or `database-engineer` for implementation | Query hot paths, AI/MCP repeated scans, sql.js persistence, lazy bootstrap, reorder batching.                            |
| Tests                  | `test-engineer`                                                                     | Exploit tests, storage contract suite, E2E isolation, test typecheck, CLI/MCP smokes, brittle E2E cleanup.               |
| Docs                   | `librarian`                                                                         | Security, storage, database, plugin, MCP, setup, releases, performance, roadmap, and future-agent notes.                 |
| Final proof            | `reviewer` then `verifier`                                                          | Review changed code for regressions and run proof commands against acceptance criteria.                                  |

## Verification Strategy

Minimum baseline for any approved code batch:

- `git status --short --branch`
- Targeted tests for the changed subsystem.
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- `pnpm docs:check`

Additional checks by domain:

- Security/dependency changes: `pnpm audit --prod --audit-level moderate` or stricter, `pnpm audit --audit-level high`, `cargo audit` when Rust/Tauri dependencies are touched.
- Build/runtime changes: `pnpm build`, plus `curl /api/health` and static frontend smoke when self-hosting behavior changes.
- E2E changes: `pnpm test:e2e` with isolated temp `DB_PATH`/profile only.
- Performance changes: `pnpm test:perf`, production build/preview timing, and dataset sizes larger than the current 200-task baseline.
- Accessibility changes: keyboard walkthrough and an axe/Playwright accessibility smoke for task list, modals, command/search, settings, and focus mode.

## Documentation Closeout Targets

Docs likely affected by approved remediation batches:

- `docs/guides/SECURITY.md`
- `.github/SECURITY.md`
- `docs/backend/PLUGINS.md`
- `docs/plugins/README.md`
- `docs/plugins/API.md`
- `docs/plugins/EXAMPLES.md`
- `docs/backend/STORAGE.md`
- `docs/backend/DATABASE.md`
- `docs/backend/MCP.md`
- `docs/frontend/API_LAYER.md`
- `docs/frontend/COMPONENTS.md`
- `docs/frontend/THEMES.md`
- `docs/guides/SETUP.md`
- `docs/guides/RELEASES.md`
- `docs/guides/PERFORMANCE.md`
- `docs/planning/ROADMAP.md`
- `AGENTS.md` or `CLAUDE.md` only if durable agent workflow guidance changes.

## Open Questions For Approval

- Should the first approved implementation batch be containment-only, focusing on security/data-loss risks and honest documentation, before structural refactors?
- Should community plugins be temporarily treated as trusted/disabled by default in documentation and runtime policy, or should the first batch attempt a real isolation redesign?
- Should supply-chain audit failures block all other work until dependency updates and CI gates are addressed?
- Should API versioning be introduced now, or should the project first standardize existing unversioned contracts and document instability?

## Review Findings To Recheck During Implementation

- Validate line references before editing; audit findings are based on the current `developer` branch and may drift.
- Reproduce or write tests before changing high-risk behavior where practical.
- Avoid broad refactors that touch multiple runtime paths unless parity tests are in place.
- Do not rely on docs claims as proof; verify code and tests for each claim.
- Preserve MCP stdout cleanliness while changing plugin, logging, or bootstrap behavior.
- Preserve browser/Tauri constraints: web code cannot import Node-only modules and Markdown storage is Node-only.

## Remaining Limitations

- The audit began as static/source review plus read-only verification; the first approved build pass added targeted regression tests for selected P0 containment items.
- This pass does not complete the full risk register. Supply-chain dependency updates, plugin isolation redesign, storage parity/FK corrections, Vite/Hono parity, E2E isolation, broad accessibility fixes, and performance hot paths remain future batches.
- Full `pnpm check`, `pnpm build`, E2E, performance, and dependency audit reruns may still be needed depending on final time/cost tradeoffs for this batch.
- Specialist outputs contain detailed evidence and should be consulted before implementation; this journal is the normalized planning layer, not a substitute for exact code review before edits.

## Future-Agent Notes

- Start with this file, then inspect the relevant specialist audit outputs retained in the conversation state.
- Do not overwrite `.plans/flow-codebase-cleanup.md`; it belongs to a prior flow.
- Keep batches small, especially around storage, API routing, plugin runtime, and bootstrap paths.
- After every approved batch, update this journal or create a follow-up markdown note with actual files changed, tests run, unresolved risks, and next recommended batch.
