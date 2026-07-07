# Planning and Review Standard

Use this standard for non-trivial Junban changes: security boundaries, persistence/migrations, API/MCP/CLI/tool contracts, plugin runtime behavior, frontend accessibility, performance budgets, CI/release workflow, or any refactor spanning multiple subsystems.

## When to create an ExecPlan

Create a self-contained plan under `goals/<slug>/execplan.md` when a change:

- closes Critical/High audit or security findings;
- changes storage, migrations, recovery, or data portability;
- changes public contracts for Hono, Vite inline API, CLI, MCP, AI tools, or plugins;
- changes plugin trust boundaries, permissions, install, or network behavior;
- introduces shared frontend primitives or accessibility remediation across views;
- adds CI/release gates or changes contributor workflow;
- requires multiple specialist review checkpoints.

Small, single-file bug fixes can use an issue/PR checklist instead, but still need tests and docs when behavior changes.

## Required ExecPlan sections

An ExecPlan must include:

- Purpose / Big Picture
- Current baseline and evidence
- Target scoring or acceptance contract
- Progress
- Surprises & Discoveries
- Decision Log with alternatives compared
- Outcomes & Retrospective
- Context and Orientation
- Full Plan of Work
- Concrete Steps
- Validation and Acceptance
- Idempotence and Recovery
- Reviewers and Checkpoints
- Artifacts and Notes

Keep the plan live: update it after each phase with discoveries, decisions, validation output, reviewer findings, and remaining risks.

## Reviewer gates

| Risk surface | Required reviewers/checkpoints |
| --- | --- |
| Security, plugin, auth | Security reviewer and red-team reviewer |
| API, MCP, CLI, tool contracts | API contract reviewer and integration reviewer |
| DB, storage, migrations | Database reviewer and reliability reviewer |
| Frontend accessibility | Accessibility reviewer and frontend reviewer |
| Performance | Performance reviewer |
| Docs, DX, CI | Docs auditor and test/CI reviewer |
| Architecture or refactor | Architecture reviewer |

Fix material findings before completion or record an explicit accepted-risk decision with rationale.

## Review guidelines

- Flag as P0 any change that introduces unauthenticated data mutation, plugin sandbox bypass, secret exposure, migration data loss, or destructive dev/test endpoints outside test mode.
- Flag as P1 any public API, CLI, MCP, plugin, Vite, or Hono route change without shared runtime validation or contract tests.
- Flag as P1 any database migration without rollback/recovery reasoning and tests for migrated schema behavior.
- Flag as P1 any accessibility regression in keyboard reachability, focus management, contrast, labels, or dialog semantics.
- Flag as P1 missing tests for changed behavior, especially security, storage, API, and accessibility fixes.
- Require docs updates when behavior, APIs, workflows, security posture, or file organization changes.

## Validation baseline

Before marking a non-trivial plan complete, run the narrow targeted tests first, then the relevant broad checks. The default broad local gate is:

```bash
pnpm check
```

For CI/release/security-sensitive work, also run or justify:

```bash
pnpm test:coverage
pnpm test:e2e:smoke
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
```

If a required command cannot run in the current environment, record the blocker and the closest available evidence in the ExecPlan.
