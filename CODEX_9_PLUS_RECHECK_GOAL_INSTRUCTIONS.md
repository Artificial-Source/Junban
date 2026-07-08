# Junban 9+ Recheck Codex Goal Instructions

> **Status (2026-07-07): historical planning artifact.** This root-level Codex recheck
> prompt records a prior verification workflow. It is not the canonical source for current
> contributor workflow or project status; use `AGENTS.md`, `CLAUDE.md`, `docs/README.md`,
> `PLANS.md`, and active plans under `.plans/` or `goals/` before acting on it.

## Objective

Independently verify whether the current Junban remediation worktree honestly reaches 9+/10 across all audit areas.

This is a verification goal, not a broad implementation goal. Do not fix issues unless the user explicitly asks for fixes after the recheck. Your output should be a clear acceptance/rejection of the 9+ claim with evidence.

Do not use Plannotator. This is a Codex goal workflow.

## Required Context

Read these files first:

- `CODEBASE_AUDIT.md`
- `CODEX_GOALS_9_PLUS_MATRIX.md`
- `CODEX_9_PLUS_GOAL_INSTRUCTIONS.md`
- `goals/junban-9-plus-remediation/execplan.md`
- `AGENTS.md`
- `CLAUDE.md`
- `docs/README.md`

Treat `CODEBASE_AUDIT.md` as the original evidence baseline. Treat `CODEX_GOALS_9_PLUS_MATRIX.md` as the scoring contract. Treat `goals/junban-9-plus-remediation/execplan.md` as a claim to verify, not as proof.

## Required ExecPlan

Create and maintain:

`goals/junban-9-plus-recheck/execplan.md`

The ExecPlan must include:

- Purpose / Big Picture
- Scope and non-goals
- Verification matrix
- Progress
- Surprises & Discoveries
- Decision Log
- Reviewer checkpoints
- Validation evidence
- Final verdict and honest rescoring

## Core Rule

Passing tests is necessary but not sufficient for 9+.

For each area, verify:

- The relevant code actually implements the claimed behavior.
- Tests cover the risky edge cases, not only happy paths.
- Docs match current behavior and accepted risks.
- Remaining risks are correctly scored and not hidden under a 9+ claim.
- The score is realistic for Junban's stated target: trusted local-first desktop/local-network use, not public multi-user SaaS or untrusted plugin marketplace unless explicitly implemented.

## Areas To Recheck

Use this matrix as the mandatory checklist. Each row needs a verdict: `9+ supportable`, `conditional`, or `not 9+`.

| Area                      | Must verify                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Overall                   | Whether the full diff supports a realistic 9+/10 or only a trusted-local-first 8-ish score                      |
| Security                  | Auth, local API exposure, plugin trust boundary, secrets, Tauri capabilities, supply-chain posture, docs claims |
| Auth/Authz                | No unauthenticated token bootstrap or misleading same-host boundary claims                                      |
| Secrets                   | Whether stored provider credentials are protected by OS/user secret or still deterministic local obfuscation    |
| Plugin Trust              | Whether community plugins are honestly treated as trusted local code, not hostile-code sandboxed                |
| API Contracts             | Hono/Vite/direct-services parity, validation, body limits, error envelopes, MCP/CLI/tool/plugin contracts       |
| Type Safety               | Runtime validation at public JS/plugin/CLI/API/tool boundaries, not only TypeScript signatures                  |
| Database/Storage          | Migration parity, sql.js recovery, task/tag atomicity, Markdown/SQLite parity, indexes used by real queries     |
| Reliability/Observability | Durable diagnostics/status surfaces for recovery, plugin load, auth, AI, and migration failures                 |
| Frontend UX               | Keyboard navigation, route focus, modal behavior, visible actions, mobile AI/voice paths                        |
| Accessibility             | WCAG contrast across all live themes, focus rings, focus traps, labels, route focus tests                       |
| Performance               | Whether budgets and tests support the claimed score despite large AI/voice chunks                               |
| i18n Readiness            | Catalog/helper coverage, pseudo-locale, docs, locale switching or honest future-work scope                      |
| Docs/DX                   | Docs ownership compliance, setup/contributing/security/API/MCP docs matching code                               |
| Testing/CI                | CI/local parity, coverage thresholds, E2E smoke/full E2E strategy, meaningful regression tests                  |
| Architecture              | Whether duplicated transport/storage/plugin boundaries are resolved or still a 9+ blocker                       |
| Production Readiness      | Release, build, audit, Tauri, security, recovery, and accepted-risk posture                                     |

## Known Blockers To Verify

The previous independent recheck found these likely blockers. Confirm whether each is still present, fixed, or intentionally accepted with a lower score.

### Security / Auth / Secrets

- `src/server.ts` and `vite-api-routes/security.ts`: default no-`API_TOKEN` mode may expose a generated bearer token through unauthenticated `/api/session-token`.
- `src/utils/crypto.ts`: provider secrets may still use deterministic local derivation instead of OS keychain, Tauri Stronghold, or user-protected keys.
- `src-tauri/capabilities/default.json`: default filesystem scope may still include Documents/Downloads and broad write/remove/rename capabilities.
- `src-tauri/tauri.conf.json`: renderer CSP may still permit broad `connect-src https:` egress.
- `docs/guides/SECURITY.md` and related docs: plugin network permissions must not claim per-domain prompts unless implemented.
- Plugin runtime docs must state community plugins are trusted local code and Node `vm` is not a hostile-code sandbox.

### API / Contracts / Type Safety

- `vite-api-routes/misc.ts`: `/api/tasks/import` must match Hono/direct rollback semantics and validation.
- Vite inline routes must share body-size limits with Hono, including non-voice JSON routes.
- Vite routes for sections/comments/projects/templates/plugins/AI must use shared runtime validation and consistent malformed-JSON errors.
- Direct-services AI config updates must validate the whole payload before mutating partial state.
- `src/plugins/api.ts`: public plugin task/project/tag APIs must runtime-validate JS plugin inputs.
- `src/utils/json-schema-to-zod.ts` and `src/mcp/schema-converter.ts`: MCP schema conversion must preserve real nested tool schemas and docs must match the implementation.

### Database / Storage / Reliability

- `src/core/tasks.ts`: task create/update/updateMany with tags must be atomic or honestly documented as not 9+.
- Markdown storage must enforce SQLite-equivalent uniqueness, FK existence, task-tag constraints, and relation constraints or be scored lower as best-effort storage.
- Added SQLite indexes must be used by common query paths, not only exist in schema.
- Web migration `isApplied` checks and docs must align on exactly what FK/index parity is verified.
- Storage recovery and migration failures should surface through durable diagnostics, not only console logs, for a 9+ reliability claim.

### Frontend / Accessibility / i18n

- `src/ui/themes/nord.css`: muted text contrast must meet WCAG AA on live Nord backgrounds, and tests must cover it.
- Primary inputs in `SearchModal`, `CommandPalette`, `ChatInput`, and `ChatHistory` must have visible keyboard focus indicators.
- High-traffic dialogs must trap focus and restore focus: `CommandPalette`, `SearchModal`, `ConfirmDialog`, `AddProjectModal`, `TaskDetailPanel`, `TaskJar`, and `FocusMode` were previously still missing coverage or implementation.
- Route focus behavior must be tested, not only implemented.
- Bottom-nav AI long-press voice affordance must have an honest accessible path or label that does not imply keyboard users can hold.
- `src/ui/i18n/**` must be documented according to `docs/README.md` ownership rules.
- i18n should be scored as foundation/readiness only unless locale switching and broader string migration exist.

### Docs / DX / Architecture

- `docs/guides/CONTRIBUTING.md` must not call the plugin VM a security sandbox.
- `docs/backend/MCP.md` must describe the actual recursive schema converter and correct test coverage.
- `README.md`, `AGENTS.md`, and `CLAUDE.md` should make `docs/guides/PERFORMANCE.md` discoverable if the matrix required it.
- `CHANGELOG.md` should include the `[1.0.19]` reference link if it uses a reference heading.
- `docs/backend/UTILS.md` should not contain stale fragile line counts and should document `JUNBAN_PROFILE` if env docs claim completeness.
- The architecture score must account for remaining Hono/Vite/direct-services duplication and any still-broad storage/plugin boundaries.

## Required Reviewer Checkpoints

Use specialist reviewers or equivalent focused reviews before final verdict:

| Area                                | Required reviewer                                        |
| ----------------------------------- | -------------------------------------------------------- |
| Security/auth/plugins/secrets/Tauri | Security reviewer and red-team reviewer                  |
| API/MCP/CLI/tool/plugin contracts   | API contract reviewer and integration reviewer           |
| DB/storage/migrations/recovery      | Database reviewer and reliability reviewer               |
| Frontend/a11y/i18n/performance      | Accessibility/frontend reviewer and performance reviewer |
| Docs/DX/CI/testing                  | Docs auditor and test strategy reviewer                  |
| Architecture/maintainability        | Architecture reviewer                                    |

Record material reviewer findings in `goals/junban-9-plus-recheck/execplan.md`.

## Required Validation Commands

Run the full validation bundle unless genuinely blocked:

- `git status --short`
- `git diff --stat`
- `git diff --check`
- `pnpm check`
- `pnpm test:coverage`
- `pnpm test:e2e:smoke`
- `pnpm audit --prod --audit-level low`
- `pnpm audit --audit-level low`
- `pnpm build`
- `pnpm docs:check`

Also run targeted tests or probes for each blocker you evaluate. Examples:

- API parity tests for Vite import rollback and oversized body handling.
- Plugin API validation tests for invalid JS plugin inputs.
- Storage failure-injection tests for task/tag atomicity.
- Markdown-vs-SQLite parity tests for duplicate/FK/relation invalid states.
- Theme contrast tests for all live themes and surfaces.
- Focus trap/restore tests for high-traffic dialogs.
- Docs grep/read checks for stale sandbox, MCP, i18n, performance, changelog, and env documentation.

If `cargo audit` is available, run it in `src-tauri`; otherwise record that it was unavailable.

## Final Output Required

Produce a concise report with:

1. Final verdict: accept or reject the 9+ claim.
2. Honest score table by area.
3. Confirmed blockers with file/line references.
4. Areas that are genuinely 9+.
5. Areas that are conditional on trusted-local-first scope.
6. Validation commands and results.
7. Exact remaining work needed to make every non-9+ area supportable.
8. Whether `goals/junban-9-plus-remediation/execplan.md` should be updated, and with what corrections.

## Done Conditions

This recheck goal is complete only when:

1. Every area in the checklist has a verdict.
2. Every known blocker is confirmed, disproven, fixed by someone else, or explicitly accepted with a lower score.
3. The validation bundle has been run or blockers are documented.
4. Specialist reviewer findings are incorporated.
5. The final report clearly says whether the remediation can be called 9+ without overstating the codebase.
