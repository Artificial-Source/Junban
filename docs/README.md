# Documentation

This is the canonical documentation entry point for Junban contributors and AI agents.

## Start Here

| You want to...                    | Read this first                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Understand the project            | [`../CLAUDE.md`](../CLAUDE.md)                                                                                     |
| Find the right doc quickly        | [`../AGENTS.md`](../AGENTS.md)                                                                                     |
| Choose a released desktop package | [`guides/SETUP.md#v208-source-and-release-package-matrix`](guides/SETUP.md#v208-source-and-release-package-matrix) |
| Install the released CLI          | [`backend/CLI.md#install-the-released-cli`](backend/CLI.md#install-the-released-cli)                               |
| Use the agent skill (CLI + MCP)   | [`../.agents/skills/junban/SKILL.md`](../.agents/skills/junban/SKILL.md)                                           |
| Set up local development          | [`guides/SETUP.md`](guides/SETUP.md)                                                                               |
| Recover from storage errors       | [`guides/TROUBLESHOOTING.md`](guides/TROUBLESHOOTING.md)                                                           |
| Start contributing publicly       | [`../CONTRIBUTING.md`](../CONTRIBUTING.md)                                                                         |
| Contribute safely                 | [`guides/CONTRIBUTING.md`](guides/CONTRIBUTING.md)                                                                 |
| Find support routes               | [`../.github/SUPPORT.md`](../.github/SUPPORT.md)                                                                   |
| Understand architecture           | [`guides/ARCHITECTURE.md`](guides/ARCHITECTURE.md)                                                                 |
| Understand reminder delivery      | [`guides/NOTIFICATIONS.md`](guides/NOTIFICATIONS.md)                                                               |
| Review architecture records       | [`adr/README.md`](adr/README.md)                                                                                   |
| Understand performance            | [`guides/PERFORMANCE.md`](guides/PERFORMANCE.md)                                                                   |
| Run accessibility checks          | [`guides/ACCESSIBILITY.md`](guides/ACCESSIBILITY.md)                                                               |
| Check roadmap and status          | [`planning/ROADMAP.md`](planning/ROADMAP.md)                                                                       |
| Review security model             | [`guides/SECURITY.md`](guides/SECURITY.md)                                                                         |
| Review Rust audit policy          | [`guides/RUST_AUDIT.md`](guides/RUST_AUDIT.md)                                                                     |
| Operate a release                 | [`guides/RELEASES.md`](guides/RELEASES.md)                                                                         |
| Plan non-trivial changes          | [`../PLANS.md`](../PLANS.md)                                                                                       |

## Structure

```text
docs/
├── README.md        Canonical docs index and maintenance policy
├── guides/          Setup, contributing, architecture, accessibility, performance, security, releases
├── adr/             Architecture decision records for durable architecture posture
├── frontend/        UI reference docs for views, components, context, hooks, themes
├── backend/         Core, database, parser, AI, voice, MCP, CLI, storage, backup, plugins
├── plugins/         Plugin-author onboarding, API docs, and examples
└── planning/        Public roadmap and project status
```

## Audit and Planning Artifacts

The 9+ closure effort also keeps root-level audit inputs (`CODEBASE_AUDIT.md`, `CODEX_GOALS_9_PLUS_MATRIX.md`, `CODEX_9_PLUS_GOAL_INSTRUCTIONS.md`, and `CODEX_9_PLUS_RECHECK_GOAL_INSTRUCTIONS.md`) plus live plans under `goals/` and `.plans/`. Treat them as historical/planning artifacts, not canonical product/user documentation or current health scores unless they have been revalidated against the code and active plan status.

The root `sources.json` file is the curated community plugin registry seed. Keep it aligned with the plugin registry docs and contribution workflow when registry entries or schema expectations change.

## Architecture Decision Records

Lightweight ADRs live in [`adr/README.md`](adr/README.md). Use them for durable architecture posture and guardrails; keep operational details in the owning subsystem docs.

## Ownership Map

| If you change...                                | You must update...                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `src/ui/App.tsx`                                | `docs/frontend/COMPONENTS.md`, `docs/frontend/VIEWS.md`, `docs/guides/SECURITY.md`             |
| `src/ui/app/**`                                 | `docs/frontend/COMPONENTS.md`, `docs/frontend/VIEWS.md`, `docs/guides/SECURITY.md`             |
| `src/ui/components/**`                          | `docs/frontend/COMPONENTS.md`                                                                  |
| `src/ui/views/**`                               | `docs/frontend/VIEWS.md`                                                                       |
| `src/ui/context/**`                             | `docs/frontend/CONTEXT.md`                                                                     |
| `src/ui/hooks/**`                               | `docs/frontend/HOOKS.md`                                                                       |
| `src/ui/shortcuts.ts`, shortcut hooks/settings  | `docs/frontend/SHORTCUTS.md`                                                                   |
| `src/ui/themes/**` or design tokens             | `docs/frontend/THEMES.md`                                                                      |
| `src/ui/i18n/**`                                | `docs/frontend/VIEWS.md`, `docs/frontend/COMPONENTS.md`                                        |
| `src/ui/api/**`                                 | `docs/frontend/API_LAYER.md`                                                                   |
| `vite-api-plugin.ts`, `vite-api-routes/**`      | `docs/frontend/API_LAYER.md`                                                                   |
| `src/core/**`                                   | `docs/backend/CORE.md`                                                                         |
| `src/utils/**`, `src/config/**`                 | `docs/backend/UTILS.md`                                                                        |
| `src/db/**`                                     | `docs/backend/DATABASE.md`                                                                     |
| `src/storage/**`                                | `docs/backend/STORAGE.md`, `docs/backend/COMPLETE_BACKUP.md`                                   |
| `src/parser/**`                                 | `docs/backend/PARSER.md`                                                                       |
| `src/ai/**`                                     | `docs/backend/AI.md`                                                                           |
| `src/ai/voice/**`                               | `docs/backend/VOICE.md`                                                                        |
| `src/mcp/**`                                    | `docs/backend/MCP.md`                                                                          |
| `src/plugins/**` internals                      | `docs/backend/PLUGINS.md`                                                                      |
| Plugin author API surface                       | `docs/plugins/README.md`, `docs/plugins/API.md`, and `docs/plugins/EXAMPLES.md`                |
| `sources.json` community plugin registry seed   | `docs/backend/PLUGINS.md`, `docs/guides/CONTRIBUTING.md`                                       |
| `screenshots/` public README assets             | `../screenshots/README.md`, `README.md`, `guides/CONTRIBUTING.md`                              |
| `src/cli/**`                                    | `docs/backend/CLI.md`                                                                          |
| `.agents/skills/junban/**`                      | `.agents/skills/junban/SKILL.md`, `docs/backend/CLI.md`, `docs/backend/MCP.md`, `../README.md` |
| Accessibility tests or gate configuration       | `guides/ACCESSIBILITY.md`, `guides/CONTRIBUTING.md`                                            |
| High-level structure, startup, deployment shape | `guides/ARCHITECTURE.md`, `planning/ROADMAP.md`, `../CLAUDE.md`                                |

## Documentation Maintenance Policy

Documentation is part of the feature, not follow-up work.

Rules:

1. Any change to public behavior, exported API, file organization, or user-facing workflow must update the corresponding documentation in the same PR.
2. If code changes touch one of the source areas in the ownership map above, the mapped doc must be reviewed and updated or explicitly confirmed unchanged.
3. Keep one canonical source per topic. Link across docs instead of copying the same explanation into multiple files.
4. Prefer durable docs over brittle inventories. When counts/examples drift easily, update wording to describe the system accurately without depending on fragile exact numbers unless the number is intentionally tracked.
5. Remove scratch/debug artifacts from the repo root after debugging sessions.

## Practical Workflow

Before opening a PR:

1. Run `git diff --name-only`.
2. Check whether any changed source path maps to a doc in the ownership table.
3. Update that doc in the same PR.
4. If roadmap/status claims changed, update `docs/planning/ROADMAP.md` too.
5. If contributor or agent workflow changed, update `AGENTS.md` and/or `CLAUDE.md`.

## Open Source Release Notes

For external readers:

- Product overview and downloads live in [`../README.md`](../README.md)
- Public contribution entry point lives in [`../CONTRIBUTING.md`](../CONTRIBUTING.md)
- Public support routes live in [`../.github/SUPPORT.md`](../.github/SUPPORT.md)
- Security reporting policy lives in [`../.github/SECURITY.md`](../.github/SECURITY.md)
- Full security model lives in [`guides/SECURITY.md`](guides/SECURITY.md)
- Release process lives in [`guides/RELEASES.md`](guides/RELEASES.md)
