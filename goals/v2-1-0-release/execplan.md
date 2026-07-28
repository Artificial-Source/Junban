# Junban v2.1.0 Public Release

This ExecPlan is the live authority for preparing, publishing, and verifying the first post-v2.0.8 Junban feature release. Update it after every material gate. The closed `goals/public-v2-release/execplan.md` remains historical authority for v2.0.8 and must not be reopened as this release's live plan.

## Purpose / Big Picture

Publish the current `developer` work as immutable public v2.1.0 packages. The release adds the combined Junban Agent Skill, shared ToolRegistry CLI surfaces, hosted favicon branding, Tailnet authentication lockout hardening, and deterministic CLI/MCP contract fixes. It must preserve v2.0.8 updater-key continuity, the one local packaged SQLite authority, fail-closed release staging/publication, honest OS-unsigned labels, and exact checksums/SBOM/attestations.

The observable completion bar is one immutable, non-draft, non-prerelease `v2.1.0` GitHub release marked latest; 24 exact assets; `SHA256SUMS` covering the other 23 assets exactly once; signed updater payloads and valid `latest.json`; verified attestations; public CLI/package smoke; a successful v2.0.8-to-v2.1.0 updater path where practical; synchronized source/release docs; and a clean `developer` branch.

## Current Baseline and Evidence

- Date: 2026-07-27.
- Pre-preparation baseline: `developer` and `origin/developer` were clean at `2b21dec219834dcd5cb6c7ae44948a5efef63107` (`feat: expand Junban agent interfaces (#170)`). Preparation is on `release/v2.1.0`: metadata/changelog/plan commit `62cc9cc6`, followed by source/package-documentation commit `5ecc8383` before this evidence update.
- The immutable latest public release is v2.0.8, release ID `360367378`, tagged at commit `81fff27d2a3e6aaac158824d60a2453797fc8042` with 24 assets.
- **Preparation (this gate):** `pnpm release:prepare 2.1.0` updated package.json, `src-tauri/tauri.conf.json`, `src/config/defaults.ts`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `install.sh`, and `src/mcp/server.ts` to `2.1.0`. `sources.json` already had `lastUpdated: 2026-07-27` and an empty `plugins` array, so it needed no content change.
- `CHANGELOG.md` now has empty `[Unreleased]`, section `## [2.1.0] — 2026-07-27` with migration/trust wording plus the Agent Skill/CLI/auth/favicon/test-harness feature set, and footer compare links for `[Unreleased]`/`[2.1.0]`/`[2.0.8]`.
- README and SETUP now identify this source and expected package matrix as v2.1.0 while making `releases/latest` and the exact public release page the package authority. They do not claim that v2.1.0 is public before publication (D4).
- **Updater public-key continuity (REL-UPDATER-002):** decoded `plugins.updater.pubkey` bytes in candidate `src-tauri/tauri.conf.json` are byte-identical to immutable tag `v2.0.8:src-tauri/tauri.conf.json`. Safe public-key SHA-256 fingerprint of the decoded minisign public-key bytes: `55353eedf788b1b5a972202456311c4c8b5388fd62da5fc56aa4801bdbe101e5`. Equality: true. No private signing material was accessed or printed.
- Plugin API remains `2.0.0`, desktop wire remains `2`, durable storage/recovery markers remain `1` (unchanged by preparation).
- Merged-developer CI run `30304199910` passed after PR #170. Local PR evidence recorded in `goals/agent-interfaces/execplan.md` includes `pnpm check`, coverage, build, package/process smoke, skill installation, browser favicon proof, and API-contract closure.
- GitHub release immutability is enabled. `production-release` has `IMMUTABLE_RELEASES_ENABLED=true` and `RELEASE_ACCESS_REVIEWED=true`, requires maintainer `g0dxn4`, allows self-review, and admits only `branch:developer`.
- `release-signing` and `release-staging` admit only `branch:developer` and `tag:v*`; both have no required reviewer.
- Repository variables keep Apple and Windows OS signing disabled. The existing repository-scoped Tauri updater key pair remains the documented continuity exception tracked in issue #148.
- Active tag rulesets separately restrict `refs/tags/v*` creation and prohibit tag update/deletion without bypass.
- REL-AUTH-001 and REL-UPDATER-002 remain closed at plan level; public-key byte continuity for REL-UPDATER-002 is now recorded as preparation evidence. Draft payload/signature verification and developer-freeze/dispatch `head_sha` binding remain later-phase gates.

## Target Acceptance Contract

1. Version authority is exactly 2.1.0 in all files owned by `pnpm release:prepare` and nowhere unintentionally stale.
2. Plugin API remains 2.0.0, desktop wire remains 2, and durable storage/recovery markers remain 1.
3. The 2.1.0 changelog section is deterministic release-note input and accurately describes additive features, fixes, migration continuity, and OS-unsigned/Tauri-signed trust state.
4. The tagged commit is merged into `developer`, clean, and passes `pnpm check:ci`, Rust audit/check gates, production build, release-preparation tests, and risk-matched smoke checks.
5. The annotated `v2.1.0` tag is created once, points to that exact merged commit, and is never moved, deleted, or reused; `developer` remains exactly at that commit through publication.
6. The tag-triggered workflow completes verify, CLI packaging, five native unsigned rows, five signer rows, assembly/attestation, and exact-ID draft staging. A tag push cannot publish.
7. The staged draft has exactly 24 expected assets; checksums, signatures, metadata, SBOM, unsigned OS labels, candidate digest, remote bytes, and attestations agree.
8. A fresh `workflow_dispatch` run for `v2.1.0` repeats the pipeline. Maintainer `g0dxn4` approves `production-release` only after inspecting that dispatch-run draft and evidence.
9. The public release is immutable, latest, non-draft, non-prerelease, has stable download URLs, and passes checksum, attestation, updater metadata/signature, CLI install/version/help, and release-page verification.
10. Post-publication docs identify v2.1.0 as current without claiming unavailable OS signing or an unverified updater path.

## Progress

- [x] Audit source, release workflow, v2.0.8 evidence, GitHub Environments, activation variables, tag protection, and current changelog.
- [x] Choose v2.1.0 as the SemVer-correct target for backward-compatible new CLI and Agent Skill functionality.
- [x] Pass independent planning review of version, sequence, authority, recovery, and verification. Initial review returned REL-AUTH-001 and REL-UPDATER-002; focused recheck marked both fixed and approved the plan.
- [x] Prepare v2.1.0 metadata, changelog, this plan, and source/package documentation on `release/v2.1.0` without claiming pre-publication package availability.
- [x] Validate release preparation locally and through advisory CI. PR #171 run `30311102498` passed all seven contexts, including exact coverage on a clean runner.
- [ ] Merge the release-prep PR into `developer`.
- [ ] Create and push the immutable annotated v2.1.0 tag.
- [ ] Complete and inspect the tag-triggered native build/sign/stage run.
- [ ] Dispatch the release workflow for v2.1.0, inspect its fresh draft, and approve `production-release`.
- [ ] Verify the immutable public release, complete post-publication docs, and leave the repository clean.

## Surprises & Discoveries

- The earlier conversational shorthand called the next package v2.0.9. The shipped scope adds backward-compatible public functionality (`junban tools`, exact/direct ToolRegistry commands, and an installable Agent Skill), so SemVer requires a minor release: v2.1.0.
- v2.0.8's tag-run staging failed before a dispatch-run recovery published successfully. Current `developer` includes PRs #162 and #163, which bind all staging mutations to one exact draft ID and seal the complete staging command set; v2.1.0 must exercise those fixes from the tag itself.
- The release workflow extracts the exact matching changelog section into both GitHub release notes and `latest.json`; changelog wording is therefore release artifact input, not documentation-only prose.
- Manual dispatch executes the workflow definition from `developer`, not from the input tag. Publishing with any post-tag `developer` drift would therefore use different workflow authority than the reviewed tagged workflow. Freeze `developer` from tag creation through publication and require the dispatch run `head_sha` to equal the peeled tag commit.
- An installed v2.0.8 app resolves the public `releases/latest/download/latest.json`; GitHub drafts are not available at that endpoint and Junban exposes no supported runtime updater-endpoint override. Exact draft bytes/signatures can be checked before approval, but the real public-endpoint updater exercise is necessarily post-publication closure evidence unless an exact-package, non-mutating draft route becomes available.
- During local validation, another process created `/home/xn3/pnpm-workspace.yaml`, causing plain `pnpm audit` to audit the ancestor `/home/xn3` better-sqlite3 package rather than Junban. Running both audits with pnpm's `--ignore-workspace` flag proved Junban's production and complete dependency graphs have zero advisories; GitHub runners do not have that ancestor workspace.
- The shared development host reached 24–26 GiB of swap with double-digit load while other Pi/Playwright processes ran. Exact non-coverage tests and focused suites passed, but repeated coverage attempts failed only on changing filesystem-heavy tests exceeding their fixed 5–30 second budgets. This is retained as truthful local-environment evidence; the clean GitHub PR `Test Coverage` and `Code Quality & Tests` contexts remain mandatory before tag creation.

## Decision Log

### D1 — Release current scope as v2.1.0

Accepted. The work is backward compatible but adds public CLI commands and an Agent Skill. SemVer minor is correct. Releasing as v2.0.9 would misclassify additive functionality; holding it for an unspecified later version would not satisfy the user's request.

### D2 — Preserve the v2.0.8 updater key and unsigned OS policy

Accepted. Rotate neither updater key nor embedded public authority during this release. Apple Developer ID/notarization and Windows Authenticode remain unavailable, so release notes must label those packages OS-UNSIGNED while distinguishing mandatory Tauri updater signatures, checksums, SBOM, and attestations.

### D3 — Use the existing two-pass release workflow

Accepted. Push one annotated tag to build/sign/stage a draft, inspect it, then manually dispatch a fresh run and approve only the protected publication job. Direct `gh release create`, tag reuse, artifact reuse, or publication from the tag-triggered run are rejected.

### D4 — Keep source truth and public-package truth separate

Accepted. Version/changelog preparation may land before publication. README and SETUP may identify the source version and expected package names, but `releases/latest` plus the exact release page remain package authority and the docs must not claim v2.1.0 is public until that page proves it. A post-publication closure update records immutable evidence and identifies v2.1.0 as current.

### D5 — Merge only through an owner-authorized PR

Accepted. Required status checks were deliberately removed for the solo maintainer, but CI remains visible and local release gates remain mandatory evidence. Force pushes and branch deletion remain prohibited.

### D6 — Freeze workflow authority from tag through publication

Accepted from planning finding REL-AUTH-001. The v2.1.0 peeled commit must equal `origin/developer` immediately before dispatch, and the dispatch run `head_sha` must equal that same commit. No merge or direct commit may advance `developer` between tag creation and immutable publication. Any drift blocks dispatch/publication and requires fix-forward under a newer version rather than publishing v2.1.0 through changed workflow authority.

### D7 — Prove updater-key continuity before tag and draft compatibility before approval

Accepted from planning finding REL-UPDATER-002. Before tag creation, compare the decoded updater public-key bytes in candidate `src-tauri/tauri.conf.json` byte-for-byte with v2.0.8. Before production approval, verify dispatch-run `latest.json`, every target binding, payload, and detached signature against that unchanged authority. Because installed v2.0.8 can only resolve the public latest endpoint, record draft endpoint unavailability before approval and perform the real installed-v2.0.8 automatic-update test immediately after publication without representing it as pre-publication proof.

## Outcomes & Retrospective

Pending publication.

## Context and Orientation

- Version preparation: `scripts/prepare-release.ts`
- Release workflow: `.github/workflows/release.yml`
- Release operator guide: `docs/guides/RELEASES.md`
- Release notes: `CHANGELOG.md`
- Public install surfaces: `README.md`, `docs/guides/SETUP.md`, `docs/backend/CLI.md`
- Version authorities: `package.json`, `src-tauri/tauri.conf.json`, `src/config/defaults.ts`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `install.sh`, `src/mcp/server.ts`, `sources.json`
- Historical public-v2 evidence: `goals/public-v2-release/execplan.md`
- Feature evidence: `goals/agent-interfaces/execplan.md`

The tag-triggered workflow verifies and stages but cannot publish. Publication requires a separate `workflow_dispatch` run and the `production-release` Environment approval. Release-signing secrets are exposed only to fixed post-build signer jobs. Staging/publication jobs do not check out tagged source or execute repository scripts.

## Full Plan of Work

### Phase 1 — Preparation

1. Run `pnpm release:prepare 2.1.0` on an isolated release-prep branch.
2. Convert `[Unreleased]` into `## [2.1.0] — 2026-07-27`, restore an empty `[Unreleased]`, and add compare links.
3. Add concise 2.1.0 migration/trust wording: no new breaking change, v2.0.8 is the automatic updater baseline, v1 still requires manual replacement, Plugin API/wire/storage protocols are unchanged, OS signing remains unavailable, and Tauri updater signatures remain mandatory.
4. Point source/version and expected-matrix links at v2.1.0 while keeping `releases/latest` and the exact release page authoritative; do not claim packages are public before publication.
5. Decode the candidate updater public key and the key from immutable tag v2.0.8 using the same canonical representation, compare their bytes exactly, and record both safe public-key fingerprints without reading or exposing any private secret.
6. Run targeted version/release tests, formatting, docs checks, and `git diff --check`.

### Phase 2 — Validation and Merge

1. Run `pnpm check:ci`.
2. Run `pnpm rust:audit` and `(cd src-tauri && cargo check --locked)`.
3. Run release-focused tests and source/package smoke, including CLI package version/help, combined skill presence, and production favicon/resource checks.
4. Use one release/docs-focused reviewer on the integrated delta; fix only verified material findings and recheck named IDs once.
5. Push a release-prep PR, inspect advisory CI, and merge only from a clean, current `developer` base.

### Phase 3 — Immutable Tag and Draft

1. Re-fetch `origin/developer`; confirm clean status, version parity, changelog section, exact v2.0.8 updater-public-key byte continuity, environment policies, activation variables, immutable release setting, tag rulesets, and no existing `v2.1.0` ref/release/draft.
2. Create and push annotated tag `v2.1.0` exactly once, then freeze `developer`: no merge or direct commit is permitted until immutable publication completes or v2.1.0 is abandoned as tagged/not-published.
3. Observe the tag-triggered release workflow without retrying or mutating the tag. If it fails, record exact evidence and fix forward to a newer version rather than moving/reusing the tag.
4. After success, inspect every tag-run job and draft release. Verify exact asset inventory, SHA256 coverage, updater signatures/metadata, OS-unsigned notes, SBOM, attestations, candidate ID/digest, and numeric release ID.

### Phase 4 — Dispatch and Publication

1. Immediately before dispatch, fetch remote refs and require `git rev-parse v2.1.0^{}` to equal `git rev-parse origin/developer`; if not equal, do not dispatch or publish v2.1.0.
2. Dispatch `.github/workflows/release.yml` from `developer` with `tag=v2.1.0`, capture the run immediately, and require its GitHub `head_sha` to equal the peeled tag/developer commit before treating any job as release evidence.
3. Let the fresh run rebuild, sign, assemble, attest, and restage; never substitute tag-run artifacts.
4. Inspect the dispatch-run draft and logs. Confirm activation variables, exact draft identity, remote-byte comparison, provenance, ETag snapshots, tag re-resolution, unchanged updater public-key authority, and `latest.json` target/payload/signature compatibility against downloaded draft bytes.
5. Record before approval that an installed v2.0.8 app cannot reach a GitHub draft through its fixed public latest endpoint; do not claim a pre-publication end-to-end updater test. If an exact-package, non-mutating draft route becomes available, attempt it and preserve evidence, but do not modify the tagged v2.0.8 package or candidate.
6. Approve `production-release` as `g0dxn4` only after evidence is complete.
7. Confirm the run publishes exactly that draft and reports immutable release state.

### Phase 5 — Public Verification and Closure

1. Verify `releases/latest` resolves to v2.1.0 and the release is public, immutable, non-draft, and non-prerelease.
2. Download all assets into a private disposable directory; verify `SHA256SUMS`, expected inventory, URLs, `latest.json`, signature-to-payload relationships, SBOM shape, and GitHub attestations.
3. Install `junban-cli.tgz` in a disposable Node 22 environment; verify version, help, `tools --json`, one safe isolated tool call, and stdout purity.
4. Immediately exercise the installed v2.0.8-to-v2.1.0 automatic updater through the now-public latest endpoint on available exact-package platforms. Record each platform actually tested; any unavailable platform remains an explicit post-publication evidence gap rather than an updater-success claim.
5. Update README, SETUP, RELEASES, changelog release-trust evidence, roadmap if affected, and this plan through a closure PR.
6. Verify final advisory CI and clean synchronized `developer`.

## Concrete Steps

```bash
# preparation
pnpm release:prepare 2.1.0
pnpm exec prettier --write <changed-files>
pnpm docs:check
pnpm check:ci
pnpm rust:audit
(cd src-tauri && cargo check --locked)

# immutable tag, only after merged preparation
pnpm release:tag

# inspect the tag run and draft, then dispatch a fresh candidate
GH_PAGER=cat gh run list --workflow release.yml --branch v2.1.0
GH_PAGER=cat gh workflow run release.yml --ref developer -f tag=v2.1.0

# public verification
GH_PAGER=cat gh release view v2.1.0
gh api -H "X-GitHub-Api-Version: 2026-03-10" \
  repos/Artificial-Source/Junban/immutable-releases --jq '.enabled'
```

Exact run IDs, artifact IDs/digests, release ID, asset inventory, checksums, and approval evidence must be appended during execution.

## Validation and Acceptance

Required before tag:

- byte-identical decoded updater public-key authority between v2.0.8 and the v2.1.0 candidate
- `pnpm check:ci`
- `pnpm rust:audit`
- `(cd src-tauri && cargo check --locked)`
- release/version preparation tests
- production build/package smoke where not already included
- `pnpm docs:check`
- `git diff --check`
- one integrated release/docs review

Required before publication:

- all tag-run release jobs successful through staging
- 24 exact draft assets
- all updater payload signatures present and cryptographically verified by workflow
- `SHA256SUMS` exact coverage
- SPDX SBOM and GitHub attestations present
- release notes explicitly label macOS/Windows OS-UNSIGNED
- no duplicate exact-tag draft/release and exact numeric draft identity throughout
- peeled tag commit equals `origin/developer`, and dispatch-run `head_sha` equals that same commit
- downloaded dispatch-draft `latest.json`, target bindings, payloads, and detached signatures verify against the unchanged v2.0.8 updater authority
- draft endpoint limitation for installed v2.0.8 is recorded before approval; no pre-publication end-to-end update claim is made without exact evidence

Required after publication:

- immutable/latest/public release state
- checksum verification from downloaded public bytes
- attestation verification from downloaded public bytes
- updater metadata/signature mapping verification
- public CLI install/version/help/tool smoke
- documentation truth synchronized
- clean `developer`

## Idempotence and Recovery

- Preparation is repeatable only before tag creation; inspect diffs before rerunning `release:prepare` because `sources.json.lastUpdated` is date-derived.
- Never move, delete, recreate, or reuse v2.1.0 after tag creation.
- Never reuse Actions artifacts between tag and dispatch runs or after any failed run.
- A failed pre-tag local/PR gate is fixed on the preparation branch.
- A failed immutable-tag run means v2.1.0 remains tagged/not-published and all artifacts are non-reusable. Record evidence and fix forward to v2.1.1 or later.
- A failed dispatch before publication may be rerun only when the workflow's exact-tag/exact-draft authority proves no conflicting candidate; otherwise stop and prepare a newer version.
- A published immutable release is never edited. Corrections are a newer release.
- All temporary downloads, databases, installs, and extracted packages use private disposable directories and are removed after verification.

## Reviewers and Checkpoints

- Planning reviewer: initial review opened REL-AUTH-001 (dispatch workflow drift) and REL-UPDATER-002 (updater continuity/publication ordering). The plan now freezes `developer`, binds dispatch `head_sha`, compares candidate/v2.0.8 public-key bytes before tag, verifies draft payload/signature compatibility before approval, and reserves real public-endpoint updater evidence for closure. Focused recheck marked both IDs fixed and approved the plan.
- Release/docs reviewer: final integrated review opened `RELDOC-001` (active roadmap still called public v2.0.8 a candidate). Fixed by recording v2.0.8's immutable 24-asset publication and identifying v2.1.0 as source-only until its exact release page is public; focused recheck marked `RELDOC-001` fixed.
- Existing Agent interface API-contract review remains authoritative for the shipped feature delta; do not stack a redundant broad contract review unless release preparation changes behavior.
- GitHub native target matrix is authoritative for cross-platform packages. Local Linux checks do not substitute for macOS/Windows rows.
- Maintainer `g0dxn4`: manually inspect draft and confirm only `production-release` in the dispatch run.

## Artifacts and Notes

Record here as the release progresses:

- preparation branch: `release/v2.1.0` (pre-tag source commit pending below)
- preparation actions: `pnpm release:prepare 2.1.0`; CHANGELOG 2.1.0 section + empty Unreleased + compare links; ExecPlan evidence; decoded updater pubkey byte-equal to v2.0.8 with SHA-256 `55353eedf788b1b5a972202456311c4c8b5388fd62da5fc56aa4801bdbe101e5`
- preparation local validation: exact 2.1.0 parity across package/tauri/defaults/Cargo.toml/Cargo.lock/install.sh/mcp; PLUGIN_API_VERSION 2.0.0, desktop wire 2, durable markers 1 unchanged; updater pubkey byte-equal to v2.0.8 (SHA-256 `55353eedf788b1b5a972202456311c4c8b5388fd62da5fc56aa4801bdbe101e5`); `pnpm docs:check` (49 markdown files); release/tauri/skill focused Vitest (94 tests); exact `pnpm check` plus serial CLI process tests; `pnpm test:e2e:smoke` (36 scenarios); `pnpm rust:audit`; `cargo check --locked`; `pnpm --ignore-workspace audit --prod --audit-level low` and full audit (zero advisories); production build; format and `git diff --check`. Repeated coverage runs exercised all 392 configured files and thousands of tests but failed only on changing filesystem-heavy fixed-timeout tests while the shared host used 24–26 GiB swap; tag remains blocked until the PR's clean-runner coverage and full CI contexts pass.
- review ledger: `RELDOC-001` fixed in `docs/planning/ROADMAP.md`; focused reviewer recheck confirmed fixed
- preparation PR: #171 (`https://github.com/Artificial-Source/Junban/pull/171`); merged SHA pending
- advisory CI run: `30311102498` passed all seven contexts at head `25c2844ce69b39fbb0cedde970e284feda8cf580`: unit/type/docs/workflow trust, Rust/advisory policy, Windows native runtime, coverage, Playwright smoke, performance budgets, and production build
- annotated tag object and peeled commit: pending
- tag-triggered release run: pending
- tag-run candidate artifact ID/digest: pending
- tag-run draft release ID: pending
- dispatch release run: pending
- dispatch candidate artifact ID/digest: pending
- dispatch draft release ID: pending
- protected publication job/approval: pending
- public immutable release ID: pending
- post-public verification evidence: pending
- closure PR and merged SHA: pending
