# Dependabot Maintenance and Release-Boundary Audit

This ExecPlan is a living document. Update Progress, Surprises & Discoveries, Decision Log, Outcomes, validation evidence, and the decision ledger as work proceeds.

## Purpose / Big Picture

Review every Dependabot pull request open against `developer` after the v1.0.19 release-readiness work. Remove stale repository noise, integrate only upgrades that are compatible with Junban's Node 22, Tauri, browser, CLI, MCP, AI-provider, and release contracts, and defer ecosystem migrations that would expand release scope without a demonstrated need. The result must leave GitHub dependency state understandable and the exact delivered `developer` commit green under all required CI checks.

## Current Baseline and Evidence

Baseline commit: `8f365dec0734512fd2e9c482ab06b0faa26582ce` on local and `origin/developer`.

- Exact-SHA CI run `30126622006` passed all six required jobs.
- GitHub reports no open Dependabot security alert: 80 fixed; Rust/glib alert 42 is the one documented, machine-checked `tolerable_risk` exception expiring 2026-10-12.
- Sixteen Dependabot version-update PRs are open: #66, #85, #89, #90, #91, #93, #98, #99, #100, #102, #103, #104, #108, #109, #110, and #113.
- Most PRs predate the unified-desktop and release-hardening work. Their old green checks do not authorize merging a dirty or behind branch.
- Current package authority is pnpm 10.29.1 on Node 22; packaged desktop sidecars require Node 22 / ABI 127. GitHub Actions are exact-commit pinned. Rust dependencies are locked.

## Target Acceptance Contract

1. Every open Dependabot PR has an evidence-backed `merge`, `replace`, `close-superseded`, or `defer` decision.
2. A dirty/behind PR is never merged based on stale checks.
3. Already-applied updates are closed as superseded with an exact current-version explanation.
4. Runtime, type-system, bundler, test-DOM, and GitHub Action major upgrades are not mixed into a release-boundary patch merely because an old PR was green.
5. Any accepted production update is tested against Junban's actual provider/parser/UI/build usage and Node/Tauri engine constraints.
6. Any accepted workflow action remains full-SHA pinned, maps an official publisher-owned release tag to that exact commit, carries the matching release comment, and passes workflow-trust validation.
7. Any accepted npm or Cargo update changes only ledger-approved direct and transitive resolutions; every lockfile delta is mapped to an accepted package or separately ledgered and reviewed.
8. Any accepted Cargo update passes locked Rust check and the machine-checked advisory policy.
9. `pnpm install --frozen-lockfile`, production/development audits, `pnpm check`, coverage, build, CI-mode Playwright smoke, and task-appropriate provider/parser/native checks pass on the integrated candidate.
10. The final `developer` SHA passes the six protected GitHub CI jobs; no open security alert remains.
11. Changelog, release documentation, and this decision ledger accurately distinguish integrated upgrades from explicit deferrals.

## Progress

- [x] Inventory all sixteen open Dependabot PRs and capture their base SHA, current merge state, changed files, and historical checks.
- [x] Confirm the security-alert baseline and current direct/resolved npm, workflow-action, and Cargo versions.
- [ ] Review production group #113 against Junban usage and authoritative upstream migration/release evidence.
- [ ] Review development-tool, GitHub Action, and Cargo PR compatibility.
- [x] Close already-applied/superseded PRs #66, #85, #102, #103, and #104 with exact current-version evidence.
- [ ] Build and validate the preferred safe update set in an isolated branch/worktree.
- [ ] Record all merge/defer decisions and synchronize changelog/release docs.
- [ ] Run integrated review and all local release gates.
- [ ] Publish through the normal protected flow when possible and verify exact-SHA CI plus final alert/PR state.

## Surprises & Discoveries

- Several old PR diffs include unrelated historical repository files or reference obsolete unpinned workflows, confirming that the current branch—not the old PR patch—is the integration authority.
- Current `developer` already contains `tauri-build` 2.6.3, Rust `tar` 0.4.46, `pnpm/action-setup` 6.0.9, `actions/checkout` 7.0.0, and `actions/github-script` 9.0.0 even though matching Dependabot PRs remain open.
- The grouped production PR labels `@anthropic-ai/sdk` 0.74 to 0.115 as a non-major update because the package is pre-1.0; that classification does not prove compatibility.

## Decision Log

### Integration strategy

- **Option A — merge every refreshed Dependabot PR:** rejected. It combines unrelated runtime, compiler, bundler, DOM, workflow-runtime, and AI SDK transitions immediately before release.
- **Option B — integrate evidence-backed compatible updates, close superseded PRs, defer migration-sized majors:** selected. It reduces stale/security surface without weakening release confidence.
- **Option C — defer all updates:** rejected as the default because small compatible lock/action/Cargo updates can be verified and leaving already-applied PRs open harms repository hygiene.

### Update and lockfile authority

Use current `developer` as authority. Apply only targeted resolution changes for ledger-approved packages; preserve every unrelated baseline direct and transitive resolution. Map and review every `pnpm-lock.yaml` and `src-tauri/Cargo.lock` delta to an accepted PR/package, and reject or separately ledger any unrelated movement. Never regenerate an unconstrained whole lock from broad declarations, transplant an old dirty PR wholesale, or trust checks bound to an obsolete base.

### GitHub Action provenance

A full 40-character hash is necessary but insufficient. Before accepting an action update, verify that the official publisher-owned repository release/tag resolves to the exact proposed commit SHA, record that tag-to-SHA mapping in the ledger, and keep the workflow comment synchronized with the verified release.

## Outcomes & Retrospective

Pending.

## Context and Orientation

- npm declarations and overrides: `package.json`
- npm lock authority: `pnpm-lock.yaml`
- Dependabot policy: `.github/dependabot.yml`
- CI and release action pins: `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- workflow trust checks: `tests/config/workflow-trust.test.ts` and related config tests
- Rust declarations/lock: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`
- Rust advisory policy: `src-tauri/audit-allowlist.json`, `scripts/check-rust-audit.mjs`
- AI providers: `src/ai/providers/`, with tests under `tests/ai/`
- date parser: `src/parser/`, with tests under `tests/parser/`
- Vite/Tauri packaging: `vite.config.ts`, `scripts/build-desktop-server.mjs`, `scripts/prepare-tauri-desktop-server.mjs`, `src-tauri/`
- release guidance: `docs/guides/RELEASES.md`

## Full Plan of Work

### Phase 1 — Triage and upstream evidence

For each PR, compare the old patch with current declarations and resolved versions. Read authoritative release/migration notes for compatibility-sensitive transitions. Trace Junban imports before deciding whether generic upstream changes are reachable.

### Phase 2 — Repository hygiene

Close PRs whose requested version and behavior are already present, citing the exact current file/version and replacement commit where available. Defer migration-sized upgrades with a concrete reason and activation plan rather than a vague risk label.

### Phase 3 — Safe update candidate

Create one isolated candidate from current `developer`. Use targeted npm/Cargo update commands for ledger-approved packages only, then inspect every direct and transitive lock delta against the baseline; unrelated movement is rejected or separately ledgered before validation. Keep workflow actions full-SHA pinned only after official tag-to-commit provenance verification. Add or adjust focused tests only where an upgraded dependency changes a Junban-owned compatibility boundary.

### Phase 4 — Validation, review, and delivery

Run focused tests first, then all broad release gates. Review the integrated diff once for material runtime, toolchain, CI, lockfile, documentation, and release risk. Deliver only with a clean tree and exact-SHA CI evidence.

## Concrete Steps

1. Query open PR metadata, patches, checks, and base/head SHAs.
2. Query current npm and Cargo resolved versions and workflow action pins.
3. Build the PR decision ledger below.
4. Close superseded PRs.
5. Create a focused update branch/worktree from current `developer` for accepted changes.
6. Apply targeted resolution updates only, diff both lockfiles, and map every changed resolution to the accepted ledger; revert or separately review unrelated movement.
7. For each accepted GitHub Action, verify the official upstream tag resolves to the exact pinned SHA and record the mapping.
8. Run the narrow provider/parser/workflow/Rust/build checks appropriate to accepted dependencies.
9. Run `pnpm install --frozen-lockfile`, both npm audits, `pnpm check`, `pnpm test:coverage`, `pnpm build`, `CI=true pnpm test:e2e:smoke`, `pnpm test:perf`, `pnpm rust:audit`, and `cargo check --locked`.
10. Update `CHANGELOG.md`, `docs/guides/RELEASES.md` if the supported toolchain/workflow changes, and this plan.
11. Run the integrated reviewer gate.
12. Publish and verify all six CI jobs on the exact final SHA, then re-query Dependabot alerts and PRs.

## Validation and Acceptance

Focused gates depend on the accepted set but must include:

```bash
pnpm install --frozen-lockfile
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm check
pnpm test:coverage
pnpm build
CI=true pnpm test:e2e:smoke
pnpm test:perf
pnpm rust:audit
cargo check --locked --manifest-path src-tauri/Cargo.toml
pnpm docs:check
pnpm format:check
git diff --check
```

Historical PR checks are supporting evidence only. Acceptance requires current-base local validation and final exact-SHA GitHub Actions.

## Idempotence and Recovery

- Closing a superseded PR changes no source and can be reversed by reopening it.
- Apply targeted lock updates from a clean current-base worktree; compare every resolution against baseline and discard the worktree if any unexplained or incompatible movement appears.
- Keep migration-sized deferrals as separate PRs/issues rather than partially applying them.
- If delivery fails, do not bypass failed checks. Repair on the focused branch and rerun the exact gate.
- Never modify a published release tag during this maintenance.

## Reviewers and Checkpoints

- Planning gate: DBMA-01 and DBMA-02 required targeted lock-delta authority and official action tag-to-SHA provenance; both are incorporated before implementation.
- Upstream/usage audit: evidence-backed dependency compatibility review before implementation.
- Integrated gate: one material-risk reviewer covering runtime compatibility, CI/toolchain correctness, lockfile integrity, tests, and docs.
- A distinct specialist is added only if the accepted set introduces a severe security, public-contract, storage, or release-authority risk.

## Dependabot Decision Ledger

| PR | Surface | Decision | Evidence / activation condition |
| --- | --- | --- | --- |
| #113 | grouped production npm updates | pending | Re-evaluate on current base; split pre-1 AI SDK and parser/runtime-sensitive changes if needed. |
| #110 | serde lock 1.0.229 | pending | Current lock is 1.0.228. |
| #109 | serde_json lock 1.0.151 | pending | Current lock is 1.0.150. |
| #108 | actions/setup-node 7 | pending | Current exact pin is 6.4.0; verify runtime and release-workflow compatibility. |
| #104 | tauri-build 2.6.3 | closed superseded | Current declaration and lock already resolve 2.6.3; closed with evidence. |
| #103 | pnpm/action-setup 6 | closed superseded | Current exact pin is 6.0.9 in active workflows; closed with evidence. |
| #102 | actions/checkout 7 | closed superseded | Current exact pin is 7.0.0 in active workflows; closed with evidence. |
| #100 | grouped dev patches | pending | Refresh or reproduce on current base; do not merge old lockfile. |
| #99 | ESLint 10 + hooks | pending/defer candidate | Major lint-runtime transition; verify plugin and Node compatibility separately. |
| #98 | Vite 8 + React plugin 5 | pending/defer candidate | Major bundler transition affects Tauri/desktop artifact pipeline. |
| #93 | @types/node 26 | pending/defer candidate | Runtime and packaged sidecar authority remain Node 22. |
| #91 | vite-plugin-static-copy 4 | pending | Node 22 compatible; validate Vite 6 config and artifact copies. |
| #90 | TypeScript 6 | pending/defer candidate | Compiler migration; validate typescript-eslint and repository error delta. |
| #89 | jsdom 29 | pending | Test-runtime major; validate full suite and DOM semantics. |
| #85 | Rust tar 0.4.46 | closed superseded | Current Cargo lock already resolves 0.4.46; old branch also contained unrelated history. |
| #66 | actions/github-script 9 | closed superseded | Current exact pin is 9.0.0 in release workflow; closed with evidence. |

## Artifacts and Notes

- Baseline CI: https://github.com/Artificial-Source/Junban/actions/runs/30126622006
- Security-alert query at baseline: zero open, 80 fixed, one documented dismissed Rust/glib advisory.
