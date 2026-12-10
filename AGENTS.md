# AGENTS.md

This repository is the active ground-up implementation of Junban. Read this file, `docs/README.md`, and `docs/rust-rewrite/execplan.md` before making material changes. `CLAUDE.md` only imports this file, so these instructions have one home.

## Product direction

Junban is a local-first task manager with an unchanged React interface and a new Rust application core. The Tailnet/web server is the first delivery priority, followed by desktop, CLI, and MCP surfaces over the same core. The server, domain, persistence, desktop integration, CLI, MCP, AI orchestration, reminders, backup/restore, and plugin runtime are one Rust workspace; the same domain rules power web, desktop, CLI, MCP, and plugin actions.

### Why the Rust core exists

The retired hosted runtime kept two Node processes resident and measured 179.25 MiB of warm cgroup memory on the baseline host. A comparable optimized Rust web process measured 13.45 MiB. Junban has a broader feature set and is not expected to match that comparison automatically, but eliminating the shipped Node runtime creates the largest credible memory improvement. Methodology and exact measurements: `docs/rust-rewrite/evidence/baseline-memory.md`.

The retired implementation is private and archived at `Artificial-Source/Junban-legacy`. Treat it only as a visual and behavioral reference. Do not copy its backend architecture into this repository.

## Non-negotiable rules

- Preserve the approved interface design. Rendering and internals may improve, but visible changes require explicit user approval.
- All shipped backend, domain, storage, server, CLI, MCP, AI orchestration, reminder, backup, and plugin-host runtime code is Rust.
- Node.js is development/build tooling for the React frontend only; no release may require or launch a Node runtime.
- SQLite is the only live database. Markdown compatibility is import/export, not a second live backend.
- Existing legacy data, command, API, MCP, and plugin contracts do not require compatibility.
- Preserve the legacy product's supported feature set unless the ExecPlan records an explicit user decision otherwise.
- Plugins use a capability-limited portable package model. Do not add an unrestricted in-process native plugin API.
- Windows, macOS, and Linux remain supported.
- AI and voice remain optional product features and must not inflate default startup when unused.
- Work in explicit phases. Each phase ends with focused validation, memory/performance evidence when runnable, documentation, review, and a clean commit.
- Delete superseded scaffolding and temporary compatibility code after its phase; do not accumulate parallel implementations.
- Follow Google's code-health standard: improve the codebase while still making progress; require good, functional code rather than theoretical perfection.
- Prefer the simplest complete design for the current requirement. Do not add speculative abstractions, future-proofing, configuration, dependencies, or generalized frameworks without a demonstrated need.
- Keep changes focused and reviewable, name things clearly, test behavior proportionately, and comment why—not what. Fix root causes instead of layering workarounds.

## Planning and evidence

The live plan is `docs/rust-rewrite/execplan.md`. Keep its progress, decisions, findings, commands, and outcomes current. Baselines and phase evidence live under `docs/rust-rewrite/evidence/`.

Use [`docs/planning-and-review.md`](docs/planning-and-review.md) for plan and review requirements. Security/plugin, storage, public-contract, accessibility, performance, release, and broad architecture work require the relevant specialist checkpoint before completion.

## Expected top-level shape

The exact workspace is finalized by the live plan. Keep these boundaries stable:

- `crates/`: reusable Rust core, persistence, server, CLI/MCP, plugin host, and shared contracts
- `src/`: React frontend only
- `src-tauri/`: thin Rust desktop shell and integration
- `tests/`: cross-surface and acceptance coverage that does not belong beside a crate
- `docs/`: canonical architecture, contributor, security, and product documentation
- `docs/rust-rewrite/`: the live execution plan and its evidence

## Working method

1. Read this file, `docs/README.md`, and the live ExecPlan.
2. Work only on the current approved phase.
3. Add the smallest complete vertical behavior for that phase.
4. Validate correctness, design fidelity, accessibility, memory, and performance as applicable.
5. Update canonical documentation and the ExecPlan.
6. Obtain the required review checkpoint.
7. Commit the completed phase with a clean working tree.

The archived repository is a specification source, not an implementation dependency. Copy approved frontend assets and behavior deliberately; do not import backend code, build history, release machinery, or compatibility complexity by default.

## Validation posture

Run the nearest relevant checks first. Before a phase commit, run all checks named by that phase's acceptance contract. Never claim checks that were not run. Optimized release binaries—not development servers—are authoritative for runtime memory comparisons.
