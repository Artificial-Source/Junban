# Junban 9+ Codex Goal Instructions

> **Status (2026-07-07): historical planning artifact.** This root-level Codex goal prompt
> records a prior 9+ remediation workflow. It is not the canonical source for current
> contributor workflow or project status; use `AGENTS.md`, `CLAUDE.md`, `docs/README.md`,
> `PLANS.md`, and active plans under `.plans/` or `goals/` before acting on it.

## Objective

Raise Junban to a realistic 9+/10 codebase using `CODEX_GOALS_9_PLUS_MATRIX.md` as the controlling roadmap.

This is one unified Codex goal. Do not split it into separate goals. You may phase the work internally, use multiple commits, and keep work reviewable, but the outcome is one complete remediation program that moves every audited category to at least 9/10 or documents why a category cannot honestly reach 9 yet.

Do not use Plannotator. This is a Codex goal workflow.

## Required Context

Read these files first:

- `CODEX_GOALS_9_PLUS_MATRIX.md`
- `CODEBASE_AUDIT.md`
- `AGENTS.md`
- `CLAUDE.md`
- `docs/README.md`

Treat `CODEX_GOALS_9_PLUS_MATRIX.md` as the controlling roadmap. Treat `CODEBASE_AUDIT.md` as the evidence baseline.

## Codex Goal Method

Follow Codex goal best practices:

- Restate the goal in your own words before implementing.
- Build a plan before coding.
- Use Goal, Context, Constraints, and Done When for each internal workstream.
- Keep a live execution plan with progress, discoveries, decisions, validation, and remaining risks.
- Compare implementation approaches before choosing one for major work.
- Run relevant tests and reviews before considering any workstream done.
- Do not ask for next steps after each phase. Continue until the whole goal is complete or genuinely blocked.

## Required ExecPlan

Create and maintain:

`goals/junban-9-plus-remediation/execplan.md`

The ExecPlan must be self-contained and include:

- Purpose / Big Picture
- Current audit baseline
- Target 9+ scoring contract
- Progress
- Surprises & Discoveries
- Decision Log
- Outcomes & Retrospective
- Context and Orientation
- Full Plan of Work
- Concrete Steps
- Validation and Acceptance
- Idempotence and Recovery
- Reviewers and Checkpoints
- Artifacts and Notes

Keep `goals/junban-9-plus-remediation/execplan.md` updated after every phase.

## How To Use The Matrix

Use `CODEX_GOALS_9_PLUS_MATRIX.md` this way:

- Every remediation matrix row must become an internal workstream.
- Every workstream must have measurable 9+ acceptance criteria.
- Every Critical/High audit finding must be resolved, tested, documented, or explicitly recorded as accepted risk.
- Every workstream must list files and systems likely touched.
- Every workstream must list validation commands.
- Every workstream must name required reviewers.
- Do not mark anything 9+ without evidence.

## Required Reviewer Policy

Apply these reviewer checkpoints before considering the relevant workstream complete:

| Workstream                    | Required reviewers                             |
| ----------------------------- | ---------------------------------------------- |
| Security, plugin, auth        | Security reviewer and red-team reviewer        |
| API, MCP, CLI, tool contracts | API contract reviewer and integration reviewer |
| DB, storage, migrations       | Database reviewer and reliability reviewer     |
| Frontend accessibility        | Accessibility reviewer and frontend reviewer   |
| Performance                   | Performance reviewer                           |
| Docs, DX, CI                  | Docs auditor and test/CI reviewer              |
| Architecture or refactor      | Architecture reviewer                          |

If a specialist reviewer reports a material issue, fix it or record an explicit accepted-risk decision in the ExecPlan.

## Required Approach Comparisons

For each major implementation decision, compare alternatives before choosing. At minimum compare:

| Decision                   | Alternatives to compare                                             |
| -------------------------- | ------------------------------------------------------------------- |
| Plugin sandbox             | Disable community plugins vs trusted-only mode vs isolated runtime  |
| Local API auth             | Per-run token vs persisted token vs OS-keychain-backed token        |
| Hono/Vite contract cleanup | Shared handlers vs mounting Hono in Vite vs generated OpenAPI-first |
| Storage atomicity          | Generic transaction API vs focused task-with-tags atomic operation  |
| CI E2E rollout             | Blocking immediately vs non-blocking first then ratchet             |
| i18n foundation            | Full library vs minimal catalog first                               |

Record decisions and rationale in the ExecPlan decision log.

## Execution Constraints

- Prefer small, safe, reviewable commits or PR-sized chunks internally, but keep this as one goal.
- Preserve current behavior unless the audit identifies it as unsafe, broken, misleading, or under-tested.
- Update docs whenever behavior, APIs, workflows, security posture, or file organization changes.
- Add tests that would have failed before each fix.
- Never claim production readiness without validation evidence.
- Do not lower the bar by redefining 9+ as “better than before.”
- Do not leave Critical or High audit findings unresolved unless they are explicitly accepted with rationale.

## Validation Baseline

At minimum, run these checks before final completion:

- `pnpm lint`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm docs:check`
- `pnpm test`

Add and run targeted regression tests for each fixed audit finding.

Add E2E, coverage, security, storage-recovery, API-contract, and accessibility checks as part of the remediation when the relevant workstream reaches CI/testing phases.

## Done Conditions

The goal is done only when:

1. Every row in `CODEX_GOALS_9_PLUS_MATRIX.md` is addressed.
2. Every audited score is at least 9/10 with evidence, or has a clearly documented blocker and accepted-risk rationale.
3. Critical and High findings from `CODEBASE_AUDIT.md` are closed or explicitly accepted.
4. Tests, docs, and validation commands pass.
5. Required specialist reviewers have no unresolved material findings.
6. `goals/junban-9-plus-remediation/execplan.md` contains final outcomes, remaining risks, and updated score evidence.
