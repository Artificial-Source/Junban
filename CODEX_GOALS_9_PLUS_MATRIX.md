# Codex Goals Matrix for a 9+ Junban Codebase

> **Status (2026-07-07): historical planning artifact.** This matrix translated the
> superseded `CODEBASE_AUDIT.md` baseline into prior Codex remediation goals. Treat it as
> planning history and a scoring reference, not as current project health; verify live status
> through the code, tests, `docs/README.md`, `PLANS.md`, and active `.plans/` or `goals/`
> entries.

## Purpose

This file turns `CODEBASE_AUDIT.md` into a Codex-ready remediation program. The goal is not to ask a model to “fix everything.” The goal is to split the audit into realistic, reviewable Codex goals that can move every scored area to at least **9 / 10** with evidence.

The current audit score is **6.4 / 10**. A 9+ score is realistic, but only if the work is sequenced as a set of focused goals with explicit acceptance criteria, strong validation, and specialist review gates.

## Research Summary: What Makes a Good Codex Goal

Current Codex guidance supports the following operating model:

| Practice                                                 | What it means for this repo                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Use structured prompts                                   | Each goal should include Goal, Context, Constraints, and Done When.                                                                                          |
| Use plan mode for complex work                           | Security isolation, API contract consolidation, storage reliability, and i18n should start with a plan, not code.                                            |
| Use `AGENTS.md` for durable guidance                     | Put recurring review rules, commands, docs ownership, and “9+ bar” expectations in repo guidance instead of repeating them in every prompt.                  |
| Use ExecPlans / `PLANS.md` for multi-hour work           | Large changes should have a self-contained living plan with progress, discoveries, decisions, concrete steps, validation, recovery, and acceptance criteria. |
| Keep tasks narrow                                        | One Codex goal should usually produce one reviewable PR. Avoid bundling unrelated domains.                                                                   |
| Validate before accepting                                | Codex should run relevant lint, typecheck, tests, docs checks, e2e, security probes, and focused regression tests.                                           |
| Review the diff                                          | Use Codex `/review`, GitHub `@codex review`, and specialist reviewers before merging high-risk work.                                                         |
| Customize review guidance                                | Add review guidelines to `AGENTS.md` so Codex reviews serious repo-specific issues consistently.                                                             |
| Use subagents / reviewers for specialized domains        | Security, database, API, accessibility, performance, and docs work should get domain-specific review passes.                                                 |
| Use MCP/skills only where they remove a real manual loop | GitHub review, browser/axe runs, issue tracker context, and release checks are good candidates.                                                              |

Research sources used:

- OpenAI Codex best practices: `https://developers.openai.com/codex/learn/best-practices`
- OpenAI Codex `AGENTS.md` guidance: `https://developers.openai.com/codex/guides/agents-md`
- OpenAI Codex GitHub code review guidance: `https://developers.openai.com/codex/integrations/github`
- OpenAI Codex GitHub review use case: `https://developers.openai.com/codex/use-cases/github-code-reviews`
- OpenAI Codex ExecPlans / `PLANS.md` cookbook: `https://developers.openai.com/cookbook/articles/codex_exec_plans`

## Standard Codex Goal Template

Use this shape for every remediation task.

```md
Goal: <one observable improvement, scoped to one domain>

Context:

- Start with CODEBASE_AUDIT.md and CODEX_GOALS_9_PLUS_MATRIX.md.
- Read the listed source files and docs before editing.
- Preserve current repo conventions from AGENTS.md, CLAUDE.md, and docs/README.md.

Constraints:

- Compare at least two viable implementation approaches before choosing one.
- Prefer the smallest safe change that moves the score toward 9+.
- Do not change unrelated behavior.
- Update docs required by docs/README.md ownership rules.
- Add or update tests that would fail before the fix.
- Keep the change reviewable as one PR unless the ExecPlan says otherwise.

Done When:

- Acceptance criteria in the goal are met.
- Required tests/checks pass.
- The relevant specialist reviewer has no material findings.
- The Codex or human review pass has no P0/P1 findings.
- The score impact is recorded in the goal or PR summary.
```

## Reviewer and Model Policy

| Work type                             | Model / mode                                          | Required reviewers                                          | Review command or checkpoint                                                |
| ------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Critical security or plugin isolation | Highest-reasoning Codex model available; use ExecPlan | Security reviewer, red-team reviewer, architecture reviewer | `@codex review for security regressions`; require exploit regression tests. |
| API contracts, MCP, CLI, tool args    | High reasoning; plan first if cross-cutting           | API contract reviewer, integration reviewer                 | Review request must compare old/new request and response shapes.            |
| DB, storage, migrations, persistence  | High reasoning; ExecPlan                              | Database reviewer, reliability reviewer                     | Review migration safety, rollback, parity, and data-loss scenarios.         |
| Frontend accessibility / UX           | Medium-high reasoning                                 | Accessibility reviewer, frontend reviewer                   | Browser/keyboard walkthrough plus axe checks where possible.                |
| Performance                           | Medium-high reasoning                                 | Performance reviewer, frontend/backend owner                | Include baseline and post-change measurements or budgets.                   |
| Docs / DX / CI                        | Medium reasoning                                      | Docs auditor, CI/release owner                              | Verify commands and docs match actual scripts/workflows.                    |
| Large refactors                       | High reasoning; ExecPlan                              | Architecture reviewer plus domain owner                     | Require staged PRs and “no unrelated behavior change” review.               |

Use GitHub Codex review in two modes:

| Mode                                  | When to use                                                         |
| ------------------------------------- | ------------------------------------------------------------------- |
| Automatic `@codex review` on every PR | Once repo review guidelines are updated and signal is good.         |
| Focused `@codex review for <domain>`  | For security, API, DB, accessibility, performance, and release PRs. |

## 9+ Scoring Contract

Do not mark an area as 9+ just because code was changed. An area reaches 9+ only when it satisfies the relevant evidence bar.

| Area type            | 9+ evidence bar                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Security             | No known Critical/High exploit paths in reviewed threat model; security tests cover the former issues; docs accurately describe residual risks. |
| API / contracts      | Shared schemas or contract tests cover all public adapters; Hono/Vite/CLI/MCP/tool/plugin paths are consistent or intentionally documented.     |
| Storage / DB         | Migrations are safe and tested; crash recovery works; SQLite/Markdown/web parity gaps are closed or explicitly unsupported.                     |
| Testing / CI         | Unit, integration, E2E, docs, typecheck, lint, format, dependency audit, and coverage gates are either enforced or intentionally documented.    |
| Accessibility        | Keyboard, focus, labels, dialog behavior, contrast, and route-change feedback pass manual and automated checks.                                 |
| Performance          | Budgets exist for startup, route changes, large task lists, background polling, and CI detects regressions.                                     |
| DX / docs            | Local commands match CI expectations; onboarding docs are accurate; developer mistakes are caught by tooling.                                   |
| Production readiness | Deployment, backup/recovery, auth, update integrity, observability, and incident diagnostics are documented and tested.                         |

## Remediation Matrix

| Audit area                   | Current -> target | Codex goals to reach 9+                                                                                                                                              | Required comparison by model                                                                                                          | Required reviewers                                         | Validation / evidence                                                                                                      |
| ---------------------------- | ----------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Overall                      |        6.4 -> 9.0 | Complete all P0/P1 safety goals, then contract/reliability/a11y/CI goals. Re-score after every phase.                                                                | Compare “stabilize first” vs “refactor first”; choose safety-first unless there is a blocker.                                         | Architecture, security, database, API, accessibility, docs | Updated scorecard, all phase gates green, no open Critical/High findings.                                                  |
| Architecture                 |        7.0 -> 9.0 | Create transport-neutral operation handlers; split server app construction from process entry; clarify plugin built-in boundaries; split broad storage capabilities. | Compare shared handlers vs mounting one Hono app in Vite; compare repository split vs service-owned persistence.                      | Architecture, API, database                                | Hono/Vite parity tests, smaller adapter diffs, docs architecture update.                                                   |
| Project Structure            |        7.5 -> 9.0 | Add planning standards (`PLANS.md` or equivalent), optional domain `AGENTS.md` overrides, and ownership docs for new boundary modules.                               | Compare root-only guidance vs nested domain guidance; avoid bloating root `AGENTS.md`.                                                | Docs auditor, architecture                                 | `docs:check`, onboarding walkthrough, no stale ownership map entries.                                                      |
| Code Quality                 |        6.5 -> 9.0 | Remove high-risk casts at external boundaries; reduce god-hooks during touched work; add targeted lint/test patterns for repeated mistakes.                          | Compare broad refactor vs opportunistic extraction; prefer extraction only where it reduces risk.                                     | Code-quality, architecture                                 | Lower `any`/cast count in touched paths, tests pass, no behavior drift.                                                    |
| Type Safety                  |        6.0 -> 9.0 | Split create/update schemas; add runtime validation for AI/tool/plugin/CLI inputs; make invalid states unrepresentable where practical.                              | Compare validation at adapters vs core boundaries; choose shared core schemas plus thin adapter wrappers.                             | API contract, security                                     | Regression tests for PATCH, CLI invalid priority, AI memory category, tool arg validation.                                 |
| API Contracts                |        5.0 -> 9.0 | Centralize request/response schemas; fix Hono/Vite drift; implement recursive MCP schema conversion; normalize error envelopes.                                      | Compare OpenAPI generation vs contract tests first; compare JSON Schema passthrough vs recursive converter.                           | API contract, integration                                  | Route parity tests, MCP bulk tool schema tests, malformed JSON returns 400, voice proxy parity.                            |
| Security                     |        4.0 -> 9.0 | Replace plugin `vm` sandbox with isolated process/worker model; require local API token/Host validation; guard test-reset; add plugin signing/network hardening.     | Compare disabling plugins, trusted-only plugins, and isolated runtime; compare token-only vs token+Host+CSRF/local confirmation.      | Security, red-team, architecture                           | Sandbox escape test fails safely, local API auth tests, DNS rebinding/Host tests, plugin SSRF tests, updated threat model. |
| Auth / Authorization         |        4.0 -> 9.0 | Require auth on all API modes; add Host validation; align Vite/Hono auth; add explicit local confirmation for dangerous plugin actions.                              | Compare per-run token, persisted token, and OS-keychain token; choose least user-hostile secure default.                              | Security, API contract                                     | Auth matrix tests for Hono, Vite, LAN, loopback, missing/invalid token, plugin install/approve.                            |
| Secrets Management           |        5.0 -> 9.0 | Move provider secrets to OS keychain/Tauri Stronghold or user-protected key; migrate existing stored secrets; fix docs claims.                                       | Compare OS keychain, Tauri Stronghold, user passphrase, and current AES-GCM helper.                                                   | Security, desktop/Tauri reviewer                           | Migration tests, secrets unavailable from DB-only read, docs threat model updated.                                         |
| Database / Storage Integrity |        5.2 -> 9.0 | Add sql.js `.bak`/`.tmp` recovery; corrective FK migration; targeted indexes; task/tag transactions; Markdown parity fixes.                                          | Compare DB transaction API designs; compare migration rebuild strategies; compare Markdown parity vs documented unsupported behavior. | Database, reliability                                      | Crash-window tests, FK pragma tests, index existence tests, duplicate-tag atomicity tests, Markdown parity tests.          |
| Testing                      |        7.0 -> 9.0 | Add E2E CI, coverage reporting/thresholds, contract tests, storage recovery tests, adversarial plugin tests, a11y smoke tests.                                       | Compare gating all E2E vs split functional/perf jobs; compare hard coverage thresholds vs ratcheting.                                 | Test strategy, CI owner                                    | CI workflow proves lint/format/docs/typecheck/unit/e2e/coverage gates; flakes documented and fixed.                        |
| CI/CD                        |        6.8 -> 9.0 | Add Playwright job, coverage job/report, cargo audit, release checksums/SBOM, consistent pnpm caching, optional Tauri smoke matrix.                                  | Compare blocking vs non-blocking early rollout for E2E/perf/cargo audit.                                                              | CI/release, security                                       | CI green on clean branch; release docs match workflow; release artifact integrity checks recorded.                         |
| DX / Onboarding              |        7.8 -> 9.0 | Align `pnpm check` with CI or document subset; update PR template; add Codex review guidelines; make performance docs discoverable.                                  | Compare expanding `pnpm check` vs adding `pnpm check:ci`; choose fastest accurate local loop.                                         | Docs auditor, developer experience reviewer                | `docs:check`, new contributor dry run, PR template matches workflow.                                                       |
| Frontend UX                  |        6.5 -> 9.0 | Standardize modal behavior, visible focus, menus/comboboxes, task action labels, route focus, mobile AI button behavior.                                             | Compare component-by-component fixes vs shared primitives; prefer shared primitives after first two fixes prove pattern.              | Frontend, accessibility                                    | Keyboard walkthrough, UI tests, E2E flow tests, no visual regressions.                                                     |
| Accessibility                |        4.0 -> 9.0 | Apply focus traps/restoration; fix route focus; fix contrast tokens; add labels/roles; add axe and manual screen-reader checklist.                                   | Compare quick fixes vs introducing dialog/menu/combobox primitives; sequence immediate blockers first.                                | Accessibility, frontend                                    | axe smoke passes, keyboard-only checklist passes, WCAG AA contrast evidence, screen-reader spot checks.                    |
| Performance                  |        6.8 -> 9.0 | Pause plugin polling when hidden; split context subscriptions; avoid redundant preloads; add large-dataset benchmarks and budgets.                                   | Compare context split vs selector hook vs external store; require profiler evidence before large refactor.                            | Performance, frontend                                      | React Profiler trace, Playwright perf budgets, large task dataset benchmark.                                               |
| Observability / Reliability  |        5.5 -> 9.0 | Add structured diagnostics for storage recovery, migration failures, auth failures, plugin failures, AI provider errors; improve error classification.               | Compare lightweight logs/status panel vs full telemetry; preserve local-first/no-tracking posture.                                    | Operability, security                                      | Error-path tests, health/status output, no noisy MCP stdout, docs for troubleshooting.                                     |
| i18n Readiness               |        2.0 -> 9.0 | Introduce message catalog and `t()`/format helpers; replace new strings first, then high-traffic views; add Intl plural/date formatting and RTL plan.                | Compare react-intl, i18next, Lingui, and tiny custom catalog; choose based on extraction, plural rules, bundle cost.                  | Frontend, accessibility, docs                              | Pseudo-locale test, plural tests, no mixed locale in converted views, RTL smoke plan.                                      |
| Production Readiness         |        5.5 -> 9.0 | Harden API/plugin/secrets/storage; add backup/restore docs; add release integrity artifacts; document self-hosting limits and operational runbooks.                  | Compare “trusted local app” target vs “multi-user service” target; do not mix architectures.                                          | Architecture, security, release, docs                      | Threat model updated, recovery drills pass, release integrity checks, production-readiness checklist.                      |

## Recommended Goal Backlog

### Goal 0: Add the Codex Planning and Review Standard

Target score impact: Project Structure, DX, Maintainability, Overall.

Prompt:

```md
Create a repo planning standard for Junban based on CODEX_GOALS_9_PLUS_MATRIX.md. Compare adding a root PLANS.md, adding docs/planning/CODEX_PLANS.md, and extending AGENTS.md only. Choose the smallest durable approach. Add review guidelines for Codex/GitHub reviews that prioritize P0/P1 security, data-loss, contract, accessibility, and missing-test findings. Done when docs:check passes and the new guidance clearly says when to create an ExecPlan, which sections it must contain, and which checks/reviewers are required.
```

Reviewers: docs auditor, architecture reviewer.

### Goal 1: Emergency Safety Patch

Target score impact: Security, Auth, API Contracts, Testing, Overall.

Scope:

- Guard Vite `/api/test-reset`.
- Fix PATCH schemas so updates do not apply create defaults.
- Add regression tests for both.
- Update docs if public behavior changes.

Prompt:

```md
Fix the two highest-confidence safety bugs from CODEBASE_AUDIT.md: Vite /api/test-reset is unguarded, and PATCH schemas materialize create defaults. Compare a minimal direct fix with a shared-schema refactor, then choose the smallest safe change for this PR. Add tests that fail before the fix. Run lint, format:check, typecheck, targeted tests, and docs:check. Request API-contract and security review before finalizing.
```

Reviewers: security reviewer, API contract reviewer.

### Goal 2: Local API Trust Boundary Hardening

Target score impact: Security, Auth, Production Readiness.

Scope:

- Require token or generated per-session secret for loopback.
- Add Host validation.
- Align Hono and Vite auth behavior.
- Add local confirmation for plugin install/permission approval if needed.

Prompt:

```md
Harden Junban's local API trust boundary. Compare per-run token, persisted token, and OS-keychain token designs; compare Host validation alone vs token+Host validation. Preserve local-first developer ergonomics while closing DNS rebinding and unauthenticated loopback risks. Produce an ExecPlan before coding. Done when Hono and Vite auth behavior is covered by tests and security review has no material findings.
```

Reviewers: security reviewer, red-team reviewer, API contract reviewer.

### Goal 3: Plugin Execution and Supply-Chain Hardening

Target score impact: Security, Architecture, Production Readiness.

Scope:

- Replace or disable Node `vm` isolation for untrusted plugins.
- Define trusted vs community plugin policy.
- Add artifact signing/checksum/provenance plan.
- Add DNS-aware plugin network fetch policy.

Prompt:

```md
Design and implement the first safe step for plugin hardening. Start with an ExecPlan. Compare disabling community plugins, trusted-only plugins, child-process isolation, worker isolation, and external sandboxing. Choose the smallest step that removes the false security boundary. Include tests that prove the previous vm escape no longer works or that untrusted plugins cannot execute. Include migration/docs for users.
```

Reviewers: security reviewer, red-team reviewer, architecture reviewer.

### Goal 4: Storage Integrity and Recovery

Target score impact: Database / Storage, Reliability, Production Readiness.

Scope:

- sql.js `.bak`/`.tmp` startup recovery.
- FK corrective migration.
- targeted indexes.
- task/tag transaction or atomic domain method.
- Markdown parity tests/fixes.

Prompt:

```md
Create an ExecPlan to bring storage reliability to a 9+ bar. Compare correcting SQLite migrations in place vs rebuild migration, and compare a generic transaction API vs focused task-with-tags atomic operation. Implement in stages so every PR is reviewable. Done when crash recovery, FK parity, index existence, duplicate-tag atomicity, and Markdown-vs-SQLite parity tests pass.
```

Reviewers: database reviewer, reliability reviewer.

### Goal 5: API Contract Consolidation

Target score impact: API Contracts, Type Safety, Architecture, Testing.

Scope:

- Shared Zod schemas and operation handlers.
- Hono/Vite parity.
- MCP recursive schema conversion.
- tool/CLI/plugin runtime validation.
- normalized error handling.

Prompt:

```md
Move API contracts toward a single source of truth. Compare mounting the Hono app in Vite, shared transport-neutral handlers, and generated OpenAPI-first contracts. Choose an incremental path that first prevents further drift. Add parity tests for representative routes and schema tests for MCP bulk tools. Done when Hono/Vite behavior for selected routes is identical or intentionally documented.
```

Reviewers: API contract reviewer, integration reviewer, architecture reviewer.

### Goal 6: Accessibility Baseline to WCAG AA

Target score impact: Accessibility, Frontend UX, Testing.

Scope:

- Bottom-nav AI keyboard activation.
- modal focus traps/restoration.
- route focus.
- contrast tokens.
- visible focus rings.
- ARIA labels/roles for task actions, date picker, tags, menus.

Prompt:

```md
Bring Junban's core UI accessibility to a 9+ baseline. Compare quick component fixes vs shared dialog/menu/combobox primitives. Fix the keyboard blockers first, then standardize reusable patterns. Add tests for focus trap, route focus, bottom-nav activation, and labels. Run a keyboard-only walkthrough and automated axe smoke checks if available.
```

Reviewers: accessibility reviewer, frontend reviewer.

### Goal 7: CI, Coverage, and E2E Gate

Target score impact: Testing, CI/CD, Production Readiness.

Scope:

- Playwright CI job.
- date-stable E2E.
- coverage provider/threshold/report.
- cargo audit if available.
- release checksums/SBOM plan.

Prompt:

```md
Improve CI from good unit coverage to production-grade regression gates. Compare blocking vs non-blocking rollout for Playwright, coverage, performance, and cargo audit. Start with functional E2E and coverage visibility, then ratchet thresholds. Done when the workflow is green, documented, and not unreasonably flaky.
```

Reviewers: test strategy reviewer, CI/release reviewer.

### Goal 8: Performance and Observability Baseline

Target score impact: Performance, Observability / Reliability.

Scope:

- Pause polling when hidden.
- profile large task datasets.
- split hot context state only where evidence supports it.
- add diagnostics for storage/auth/plugin/AI failure paths.

Prompt:

```md
Create measurable performance and reliability baselines before refactoring. Compare context-splitting strategies with profiler evidence. Fix low-risk waste first, such as hidden-tab plugin polling and redundant preloads. Add diagnostics that preserve Junban's local-first/no-tracking posture. Done when budgets and failure-path tests exist.
```

Reviewers: performance reviewer, operability reviewer.

### Goal 9: i18n Foundation

Target score impact: i18n Readiness, Frontend UX, Accessibility.

Scope:

- choose i18n library or minimal catalog.
- add formatting helpers for plurals/dates.
- convert high-traffic views.
- add pseudo-locale and RTL plan.

Prompt:

```md
Introduce a realistic i18n foundation without rewriting the whole UI. Compare react-intl, i18next, Lingui, and a tiny custom catalog against Junban's needs. Choose the smallest approach that supports plural rules, date formatting, extraction, and future RTL. Convert one high-traffic vertical slice and document the migration pattern.
```

Reviewers: frontend reviewer, accessibility reviewer, docs auditor.

### Goal 10: Production Readiness Re-score

Target score impact: Overall and Production Readiness.

Scope:

- Re-run the audit after Goals 1-9.
- Verify score evidence.
- Document remaining risks.
- Decide whether target is trusted local desktop or exposed multi-user service.

Prompt:

```md
Re-audit Junban against CODEBASE_AUDIT.md and CODEX_GOALS_9_PLUS_MATRIX.md. Do not assume fixed means solved. Re-run safe checks, inspect changed boundaries, compare current evidence against the 9+ scoring contract, and produce an updated scorecard. Call out any remaining blockers honestly.
```

Reviewers: all domain reviewers that owned a goal.

## Phase Plan

| Phase                                  | Goals     | Why this order                                                                   | Exit criteria                                                          |
| -------------------------------------- | --------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Phase 0: Planning system               | Goal 0    | Makes all later Codex work repeatable and reviewable.                            | Planning/review guidance exists and docs check passes.                 |
| Phase 1: Stop known safety bugs        | Goals 1-2 | Removes confirmed destructive and auth/contract risks first.                     | No unguarded test-reset, PATCH tests pass, local API trust tests pass. |
| Phase 2: Remove false boundaries       | Goal 3    | Plugin sandbox is the most severe security issue.                                | No claim of untrusted plugin sandboxing unless actually isolated.      |
| Phase 3: Data and contract correctness | Goals 4-5 | Prevents data loss and drift before larger UX/product changes.                   | Storage recovery/parity and route contract tests pass.                 |
| Phase 4: User-facing quality           | Goals 6-9 | Accessibility, performance, observability, and i18n become durable quality bars. | E2E/a11y/perf/i18n evidence exists.                                    |
| Phase 5: Re-score                      | Goal 10   | Confirms the codebase actually reached 9+, not just completed tasks.             | Updated audit shows every area at least 9 or names remaining blockers. |

## Suggested `AGENTS.md` Review Guidelines

If Codex GitHub review is enabled, add a concise section like this to `AGENTS.md` or a nested review guidance file:

```md
## Review Guidelines

- Flag as P0 any change that introduces unauthenticated data mutation, plugin sandbox bypass, secret exposure, migration data loss, or destructive dev/test endpoints outside test mode.
- Flag as P1 any public API, CLI, MCP, plugin, or Vite/Hono route change without shared runtime validation or contract tests.
- Flag as P1 any database migration without rollback/recovery reasoning and tests for migrated schema behavior.
- Flag as P1 any accessibility regression in keyboard reachability, focus management, contrast, labels, or dialog semantics.
- Flag as P1 missing tests for changed behavior, especially security, storage, API, and accessibility fixes.
- Require docs updates when behavior, APIs, workflows, security posture, or file organization changes.
```

## Definition of Done for the 9+ Program

The program is complete only when all of these are true:

1. `CODEBASE_AUDIT.md` is superseded by a fresh audit or updated scorecard showing every area at 9+.
2. No Critical or High security findings remain open without explicit accepted-risk documentation.
3. Hono, Vite, CLI, MCP, AI tools, and plugin APIs have shared contracts or contract tests.
4. SQLite, web/sql.js, and Markdown storage behavior is tested for supported parity and documented where intentionally different.
5. CI runs lint, format, typecheck, docs, unit/integration tests, E2E tests, coverage reporting, and dependency/security checks appropriate to the repo.
6. Accessibility has automated and manual evidence for keyboard, focus, labels, contrast, and dialogs.
7. Release artifacts have integrity checks and release docs match the actual workflow.
8. Docs and onboarding accurately describe setup, checks, security posture, plugin trust, and production limits.
9. Codex and human reviewers have reviewed the high-risk PRs with no unresolved material findings.
