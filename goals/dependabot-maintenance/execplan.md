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
- [x] Review all 24 advertised and three unadvertised direct changes in production group #113 against actual Junban usage, upstream releases, engine/peer contracts, bundle deltas, and its exact old CI run.
- [x] Review development-tool, GitHub Action, and Cargo PR compatibility against current engines, peer ranges, source usage, release notes, and stale CI logs.
- [x] Close already-applied/superseded PRs #66, #85, #102, #103, and #104 with exact current-version evidence.
- [x] Close migration-sized or runtime-misaligned stale PRs #89, #90, #93, #98, and #99 with explicit post-release activation conditions.
- [x] Publish public follow-up issues #114, #115, and #116 for deferred toolchain, AI/voice contract, and parser/UI/Tauri release upgrades.
- [x] Build and validate the preferred safe update set in isolated worktrees, then inspect and integrate the exact commits.
- [x] Record all merge/defer decisions and synchronize changelog/release docs.
- [x] Run integrated security/release review and all local release gates.
- [x] Publish through PR #117, verify exact-head CI, close every superseded Dependabot PR with an evidence comment, and confirm the open security-alert count is zero.

### Post-merge regeneration wave

- [x] Inspect the automatic fresh-base Dependabot run after #117 and classify all newly visible action, Cargo, npm, and failed ESLint proposals.
- [x] Rebuild the compatible fresh-base subset: official action tag dereferences, libc/getrandom, Prettier/Playwright/Autoprefixer, and the current @eslint/js patch.
- [x] Close migration-sized regenerated PRs #124 and #128-#134 with exact evidence and extend issues #114-#116 with their activation criteria.
- [x] Make the deferred-major policy explicit so Dependabot does not fail trying the already-deferred ESLint 10 migration; it ignores only named semver-major updates and leaves patch/minor security fixes eligible.
- [x] Validate and review the integrated refresh, publish PR #135, verify all six exact-head CI jobs, and confirm zero open Dependabot PRs or security alerts.

### Final regenerated patch wave

- [x] Classify the proposals created by Dependabot immediately after #135 and inspect their exact diffs and checks.
- [x] Integrate only getrandom 0.4.3, ESLint 9.39.5, Node-22 ambient types 22.20.1, and the safe structured-clone patch exposed by refreshed registry metadata.
- [x] Close #139-#146 with exact activation criteria in issues #114-#116.
- [x] Validate the terminal patch set locally on Node 22.22.0 / ABI 127.
- [x] Pass the final dependency security/correctness gate with no material findings.
- [x] Publish through PR #147 after all six exact-head protected CI jobs pass, then confirm the final `developer` SHA and queue/alert state.

## Surprises & Discoveries

- Several old PR diffs include unrelated historical repository files or reference obsolete unpinned workflows, confirming that the current branch—not the old PR patch—is the integration authority.
- Current `developer` already contains `tauri-build` 2.6.3, Rust `tar` 0.4.46, `pnpm/action-setup` 6.0.9, `actions/checkout` 7.0.0, and `actions/github-script` 9.0.0 even though matching Dependabot PRs remain open.
- The grouped production PR labels `@anthropic-ai/sdk` 0.74 to 0.115 as a non-major update because the package is pre-1.0; that classification does not prove compatibility.
- Old #109/#110/#108 failures came from the now-fixed npm Hono advisory; their Rust or action paths were not the failure. Historical checks remain insufficient because the branches are behind current `developer`.
- ESLint 10, Vite 8, and jsdom 29 require Node 22.13+ while Junban currently declares Node >=22; `@types/node` 26 also conflicts with the packaged Node-22/ABI-127 authority. Accepting them would require an explicit runtime-floor or toolchain migration, not a lockfile refresh.
- Vite 8 replaces core bundling/optimization behavior with Rolldown, directly intersecting Junban's manual chunks, optimizeDeps settings, WASM/ONNX copies, Tauri hook, and bundled sidecar; it is a dedicated migration.
- `actions/setup-node` v7 changes the action's internal runtime to Node 24 but continues installing exact project Node 22.22.2. Official tag `v7.0.0` resolves to `820762786026740c76f36085b0efc47a31fe5020`; GitHub-hosted runners satisfy its runner floor.
- Production group #113 is not mergeable as one release-safe unit despite old green CI: it leaves Vitest 4.1.8 paired with coverage 4.1.10 (an explicit unsupported warning) and upgrades Tauri CLI to 2.11.4 while release finalization asserts 2.11.2/AppImage behavior.
- #113 would grow the AI vendor chunk from about 176 KB to 312 KB raw and direct ORT WASM by about 588 KB while existing provider and Piper tests mock the exact SDK/runtime stream or synthesis boundaries. Anthropic, OpenAI, and ONNX updates therefore need dedicated contract/runtime evidence.
- Chrono 2.10 changes timezone/DST and two-digit-year parsing; Tailwind 4.3 changes generated CSS; TanStack Virtual and Framer Motion touch Junban's dynamic measurement/AnimatePresence/drag paths. Those updates are valid post-release work, not safe passengers in this maintenance batch.
- While the accepted npm candidate was under validation, GitHub published high-severity `GHSA-mh99-v99m-4gvg` for every `brace-expansion <=5.0.7` (patched in 5.0.8). A global 5.0.8 override removes the vulnerability, but legacy minimatch 3 expects the old CommonJS function export while brace-expansion 5 exposes a named `expand`; this requires a narrow, machine-tested minimatch compatibility patch rather than an audit exception. The deprecated `@types/tar` 7 stub is unnecessary because tar 7 ships its own types.
- The first integrated `pnpm check` was invalid because a prior Node 24 install had compiled better-sqlite3 for ABI 137 while the acceptance shell used Node 22/ABI 127. Rebuilding that unchanged native dependency under Node 22 restored the expected environment; the exact rerun then passed 4,731 tests. This was not a source or dependency-version regression.
- Merging #117 correctly retriggered Dependabot and exposed the next ten npm proposals plus action/Cargo updates. The npm job created valid PRs but reported failure only because it also attempted the explicitly deferred ESLint 10 major and returned `unknown_error`; the configuration needs a semver-major ignore tied to #114 rather than a broad version ignore that could suppress current-major security fixes.
- Several action PRs replace annotated tag-object SHAs with the official tag's dereferenced commit SHA while retaining the same version comment. Both values are publisher-owned, but the commit dereference is the stronger immutable execution pin and is accepted.
- Final review finding `SC-DEP-001` is **fixed**: untracked major ignores for better-sqlite3, Commander, concurrently, Lucide, and jest-dom were removed; Transformers 4 received explicit local-Whisper activation criteria in #115. Every retained major-only ignore is now issue-owned, while other majors remain individually visible.
- That visibility worked as intended: after #135 merged, Dependabot successfully opened current-major ESLint/Node-type/getrandom patches and individually exposed the unignored major/runtime lines. Registry metadata also revealed that transitive `@ungap/structured-clone` 1.3.0 is deprecated for potential CWE-502 and requests 1.3.1 or newer, despite npm/GitHub audits not yet publishing an advisory.
- Targeted Cargo resolution of getrandom 0.4.3 removes its direct `wasip2`/`wasip3` edges. Cargo therefore pruned `wasip3`'s unique WIT/wasm support chain and deduplicated the formerly separate `foldhash`/`hashbrown` path; this is expected resolver cleanup, not an unrelated upgrade.

## Decision Log

### Integration strategy

- **Option A — merge every refreshed Dependabot PR:** rejected. It combines unrelated runtime, compiler, bundler, DOM, workflow-runtime, and AI SDK transitions immediately before release.
- **Option B — integrate evidence-backed compatible updates, close superseded PRs, defer migration-sized majors:** selected. It reduces stale/security surface without weakening release confidence.
- **Option C — defer all updates:** rejected as the default because small compatible lock/action/Cargo updates can be verified and leaving already-applied PRs open harms repository hygiene.

### Update and lockfile authority

Use current `developer` as authority. Apply only targeted resolution changes for ledger-approved packages; preserve every unrelated baseline direct and transitive resolution. Map and review every `pnpm-lock.yaml` and `src-tauri/Cargo.lock` delta to an accepted PR/package, and reject or separately ledger any unrelated movement. Never regenerate an unconstrained whole lock from broad declarations, transplant an old dirty PR wholesale, or trust checks bound to an obsolete base.

### GitHub Action provenance

A full 40-character hash is necessary but insufficient. Before accepting an action update, verify that the official publisher-owned repository release/tag resolves to the exact proposed commit SHA, record that tag-to-SHA mapping in the ledger, and keep the workflow comment synchronized with the verified release. For #108, `git ls-remote https://github.com/actions/setup-node.git refs/tags/v7.0.0` returned exactly `820762786026740c76f36085b0efc47a31fe5020`.

### Deferred toolchain majors

Close rather than merge stale #89, #90, #93, #98, and #99. Recreate jsdom 29 and ESLint 10 only with an explicit Node-floor decision; TypeScript 6 with a current diagnostic/peer delta; Vite 8 with the full Rolldown/Tauri artifact matrix; and Node ambient types only within the supported Node 22 major. This is scoped deferral, not a claim that the upstream releases are defective.

### Future Dependabot grouping

Replace the broad npm group with dependency-type-aware minor/patch groups for production, lint/format, tests (including aligned Vitest/coverage and Playwright), and general development tooling. Keep runtime-sensitive AI/voice/parser/UI packages plus Tauri CLI and Tailwind compiler packages individually reviewable. Major updates remain individual. Machine-check representative packages so configuration drift cannot silently recreate a mixed mega-PR.

### Production group split

Do not merge #113. Accept only its low-risk runtime patches (`@tauri-apps/api`, emoji picker, Hono, aligned React pair, sql.js/types, and tar) and coherent release tooling (`@playwright/test`, TypeScript-ESLint family, aligned Vitest/coverage, globals, drizzle-kit, tsx), combined with compatible #100 patches and standalone static-copy #91. Remove the deprecated `@types/tar` stub rather than carrying it forward. Defer Anthropic/OpenAI stream SDKs, ONNX, Chrono, TanStack Virtual, Framer Motion, Tailwind, and Tauri CLI until the focused activation evidence described above exists. Preserve Autoprefixer rather than removing an unrelated declaration.

### Post-merge regenerated proposals

Accept #118-#123 and #125-#127 only through one current-base reconstruction after verifying official action tag-to-commit provenance and exact lock movement. `getrandom` 0.4 retains Junban's sole `fill` call and passes the full Rust gate; libc is a bounded patch. Prettier, Playwright, and Autoprefixer remain current-major tooling changes and must pass the same check/build/E2E/asset gates. Include the available current-major @eslint/js patch while ignoring only named semver-major updates tracked in #114-#116, beginning with ESLint 10, so current-major security updates remain eligible. Defer sha2 0.11 because #124 demonstrably fails Junban's build-script hash formatting and expands the crypto graph; defer the regenerated parser/UI/Tailwind/Tauri CLI/runtime majors and sensitive minors to #114-#116.

### Terminal patch authority

Accept regenerated #136-#138 only through one current-base reconstruction: direct getrandom 0.4.3 retains Junban's sole `getrandom::fill` call and removes its direct WASI edges, so the targeted lock update may prune only their WIT/wasm chain and deduplicate now-unneeded foldhash/hashbrown nodes. ESLint 9.39.5 aligns the already-updated @eslint/js family; and @types/node 22.20.1 remains within the packaged Node-22 authority. The #138 check failure is treated as unrelated evidence because all 4,733 tests passed before an asynchronous Calendar test leaked a React state update after jsdom teardown; acceptance requires a clean integrated rerun. Resolve transitive `@ungap/structured-clone` to current compatible 1.3.3 within `mdast-util-to-hast`'s declared `^1.0.0` range and machine-check that exact safe resolution/no 1.3.0 without a direct dependency or broad override. Keep the remaining major/runtime proposals deferred and visible through #114-#116.

## Outcomes & Retrospective

The audit replaced a stale 16-PR queue with one current-base, reviewable maintenance branch. Ten already-applied, incompatible, or migration-sized PRs were closed with evidence; their actionable follow-ups remain public in issues #114-116. Six accepted PR intents were rebuilt rather than merged from stale heads, preserving the packaged Node 22/Tauri release authority and avoiding untested AI, parser, compiler, and UI changes.

The accepted branch updates low-risk runtime/tooling dependencies, exact-pins setup-node v7 to its verified publisher tag, applies only the expected serde/serde_json Cargo graph, and makes future Dependabot batches smaller and ownership-aware. Validation also caught a high npm advisory published during the task; official brace-expansion 5.0.8 is now universal, with one narrow tested minimatch 3 import adapter rather than an audit exception. Final integrated specialist review approved the branch with no material findings.

The post-merge refresh wave then handled every proposal exposed by Dependabot's fresh-base regeneration. Official action tags now execute their dereferenced commits; libc/getrandom and four current-major npm tools were accepted; sha2, parser/UI/compiler/Tauri migrations were closed into issues #114-#116. Autoprefixer produced byte-identical CSS, Playwright 1.62 passed smoke/accessibility/performance coverage, and every accepted stale head was replaced by current-base PR #135. Review finding `SC-DEP-001` was fixed and narrowly re-approved; no Dependabot PR or security alert remained open at that checkpoint.

The terminal patch set closes #136-#146 through PR #147: compatible getrandom, ESLint, Node-22 ambient types, and structured-clone patches were integrated; eight major/runtime proposals were deferred to owned activation issues. Local validation and specialist review passed, and all six exact-head protected CI jobs passed before merge.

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
- Integrated gate: security specialist approved the integrated branch with no material findings after independently checking the advisory fix, package/lock/patch authority, workflow provenance, deferred versions, formatting-only deltas, asset-copy behavior, and Node 22 compatibility.
- A distinct specialist is added only if the accepted set introduces a severe security, public-contract, storage, or release-authority risk.

## Dependabot Decision Ledger

| PR   | Surface                        | Decision                                | Evidence / activation condition                                                                                                                                                                                                                     |
| ---- | ------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #146 | better-sqlite3 13              | closed deferred                         | Native ABI/storage migration requiring the Node-22/ABI-127 target matrix plus unified-owner, migration, backup, and packaged-persistence evidence in #116.                                                                                          |
| #145 | ONNX Runtime Web 1.27          | closed deferred                         | Browser/WASM voice runtime and asset migration requiring real local-provider model, cancellation, resource, offline, and bundle evidence in #115.                                                                                                   |
| #144 | Commander 15                   | closed deferred                         | Public CLI parser/help/error/exit-code/JSON-stream contract migration with activation criteria in #116.                                                                                                                                             |
| #143 | jest-dom 7                     | closed deferred                         | Major Vitest matcher/setup/typing migration with activation criteria in #114.                                                                                                                                                                       |
| #142 | concurrently 10                | closed deferred                         | Major process-lifecycle update requiring signal, exit-code, and E2E/dev-server cleanup evidence in #114.                                                                                                                                            |
| #141 | OpenAI 6.49                    | closed deferred                         | Provider stream/tool contract migration requiring real mock-server, tool-call, cancellation, and error evidence in #115.                                                                                                                            |
| #140 | Lucide React 1                 | closed deferred                         | Major icon API/rendering migration requiring inventory plus visual/accessibility acceptance in #116.                                                                                                                                                |
| #139 | Framer Motion 12.42            | closed deferred                         | Runtime animation/gesture update requiring reduced-motion, keyboard, drag, and visual evidence in #116.                                                                                                                                             |
| #138 | @types/node 22.20.1            | accept terminal patch set               | Remains within Node major 22; the stale-branch Calendar teardown failure was unrelated to the package, and current-base local validation passed cleanly.                                                                                            |
| #137 | ESLint 9.39.5                  | accept terminal patch set               | Aligns @eslint/js 9.39.5 and changes only the current ESLint family/transitive graph; lint and the full suite pass.                                                                                                                                 |
| #136 | getrandom 0.4.3                | accept terminal patch set               | Sole `getrandom::fill` call is preserved; targeted Cargo resolution removes obsolete direct WASI edges and their unique WIT/wasm nodes; locked Rust validation passes.                                                                              |
| #113 | grouped production npm updates | replace with reviewed split, then close | Old green CI does not cure mixed Vitest/coverage or Tauri CLI release-pin defects. Accept low-risk runtime/coherent tooling subset; defer AI streams, ONNX, parser, virtualizer/motion, Tailwind, and Tauri CLI to focused post-release migrations. |
| #110 | serde lock 1.0.229             | accept fresh targeted update            | MSRV 1.56 (syn 3: 1.71) is below current Rust; old Rust/advisory CI passed and unrelated npm audit caused the PR failure. Permit only serde/core/derive 1.0.229 plus declared syn 3.0.3.                                                            |
| #109 | serde_json lock 1.0.151        | accept fresh targeted update            | MSRV 1.71 is below current Rust; old Rust/advisory CI passed and unrelated npm audit caused the PR failure.                                                                                                                                         |
| #108 | actions/setup-node 7           | accept fresh exact pin                  | Official publisher tag v7.0.0 maps to `820762786026740c76f36085b0efc47a31fe5020`; internal Node 24 leaves installed project Node 22.22.2 unchanged; GitHub-hosted runners satisfy the floor.                                                        |
| #104 | tauri-build 2.6.3              | closed superseded                       | Current declaration and lock already resolve 2.6.3; closed with evidence.                                                                                                                                                                           |
| #103 | pnpm/action-setup 6            | closed superseded                       | Current exact pin is 6.0.9 in active workflows; closed with evidence.                                                                                                                                                                               |
| #102 | actions/checkout 7             | closed superseded                       | Current exact pin is 7.0.0 in active workflows; closed with evidence.                                                                                                                                                                               |
| #100 | grouped dev patches            | accept fresh coherent patch batch       | Apply current-base react-hooks 7.1.1, react-refresh 0.5.3, Prettier 3.9.3, current TypeScript-ESLint 8.65 family, and exact Vitest/coverage 4.1.10 together; old failure was repository formatting unrelated to the packages.                       |
| #99  | ESLint 10 + hooks              | closed deferred                         | Requires coherent ESLint/@eslint/js/plugin migration and effectively raises Node floor to 22.13+; recreate post-release with an explicit floor decision.                                                                                            |
| #98  | Vite 8 + React plugin 5        | closed deferred                         | Rolldown migration intersects custom web/Tauri/bundled-sidecar build contracts; requires dedicated full package matrix.                                                                                                                             |
| #93  | @types/node 26                 | closed incompatible                     | Runtime and packaged sidecar authority remain Node 22/ABI 127; replace with latest compatible 22.x types.                                                                                                                                           |
| #91  | vite-plugin-static-copy 4      | accept fresh standalone update          | Supports Node 22 and Vite 6; Junban uses stable `targets[{src,dest}]`; validate copied WASM/ONNX assets and Tauri resource build.                                                                                                                   |
| #90  | TypeScript 6                   | closed deferred                         | Compiler-major migration is peer-compatible but requires a fresh current-base diagnostic and toolchain validation after release.                                                                                                                    |
| #89  | jsdom 29                       | closed deferred                         | Raises effective Node floor and changes CSSOM/computed-style semantics used in focus/recovery/layout tests; requires focused UI validation and a floor decision.                                                                                    |
| #85  | Rust tar 0.4.46                | closed superseded                       | Current Cargo lock already resolves 0.4.46; old branch also contained unrelated history.                                                                                                                                                            |
| #66  | actions/github-script 9        | closed superseded                       | Current exact pin is 9.0.0 in release workflow; closed with evidence.                                                                                                                                                                               |

## Artifacts and Notes

- Baseline CI: https://github.com/Artificial-Source/Junban/actions/runs/30126622006
- Security-alert query at baseline: zero open, 80 fixed, one documented dismissed Rust/glib advisory.
- New npm advisory discovered during validation: https://github.com/advisories/GHSA-mh99-v99m-4gvg (published 2026-07-24; patch floor 5.0.8).
- Compatibility patch retirement is linked from deferred toolchain issue #114: https://github.com/Artificial-Source/Junban/issues/114#issuecomment-5076662193
- Isolated accepted npm candidate: 4,723 tests, 5 skipped; coverage/build/copied-asset hashes/36 Playwright smokes passed before integration.
- Isolated brace-expansion remediation: 4,731 tests passed; both audits, lint, typecheck, lock-policy regression, and representative minimatch brace globs passed on Node 22.
- Integrated Node 22 validation: `pnpm check` 4,731 passed/5 skipped; coverage 77.27% statements and 79.45% lines; production build; 7/7 copied VAD/ONNX/WASM assets byte-exact at root; Playwright smoke/accessibility 36/36; performance 3/3; production/full npm audits clean; workflow pins, docs, formatting, Rust audit, Cargo check, and diff checks passed.
- Final integrated security/release review: **APPROVED**, no material findings.
- Curated integration PR: https://github.com/Artificial-Source/Junban/pull/117
- PR CI run (all six required jobs passed): https://github.com/Artificial-Source/Junban/actions/runs/30142703024
- Post-merge refresh PR: https://github.com/Artificial-Source/Junban/pull/135
- Refresh PR CI run (all six required jobs passed): https://github.com/Artificial-Source/Junban/actions/runs/30145123251
- Final queue check: every original and regenerated Dependabot PR was closed with evidence; no open Dependabot security alerts.
- Deferred toolchain migrations: https://github.com/Artificial-Source/Junban/issues/114
- Deferred AI/voice contract gates: https://github.com/Artificial-Source/Junban/issues/115
- Transformers 4 activation criteria: https://github.com/Artificial-Source/Junban/issues/115#issuecomment-5077039769
- Deferred parser/UI/Tauri dependency upgrades: https://github.com/Artificial-Source/Junban/issues/116
- Post-merge candidate local validation (Node 22.22.0): frozen install, focused Dependabot/workflow/security tests, both npm audits, workflow and Rust advisory checks, locked Cargo check, `pnpm check` (4,733 passed, 5 skipped), production build, and 36 Playwright smoke tests passed. Final `developer` publication, CI, and queue/alert verification remain pending.
- Terminal patch candidate local validation (Node 22.22.0 / ABI 127): rebuilt `better-sqlite3` after frozen install omitted its native binding; focused dependency/Dependabot policy tests (10 passed), `pnpm check` (4,734 passed, 5 skipped), both npm audits, production build, Rust audit, locked Cargo check, and 36 Playwright smokes passed.
- Terminal dependency security/correctness gate: **approved with no material findings** for `c9dd1eda..374ef21e`.
- Deferred final-wave criteria: #114 comments cover concurrently/jest-dom; #115 owns OpenAI/ONNX; #116 comments cover Framer/Lucide/Commander/better-sqlite3.
- Terminal patch publication: https://github.com/Artificial-Source/Junban/pull/147; exact-head CI run https://github.com/Artificial-Source/Junban/actions/runs/30146908086 passed all six protected jobs. Final merged-SHA and queue/alert state are confirmed immediately after merge.
