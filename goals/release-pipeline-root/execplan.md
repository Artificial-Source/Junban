# Release Pipeline Root Recovery

This ExecPlan is the live authority for fixing Junban's release controller after the tagged-but-unpublished v2.1.0 attempt. It deliberately does not choose or create another application version. The closed attempt is recorded in `goals/v2-1-0-release/execplan.md`; immutable public v2.0.8 remains package authority.

## Purpose / Big Picture

Make release-controller behavior cheap to prove before Junban spends roughly 40 minutes building five native targets or consumes another immutable SemVer tag. The pipeline must bind every draft mutation to one exact numeric release ID, tolerate only the observed bounded post-create visibility delay, reject duplicate or contradictory authority immediately, and exercise live create/list/delete behavior through a non-publishing rehearsal.

Completion is observable when static workflow invariants and normal CI pass, a manual rehearsal on `developer` creates and deletes only one uniquely identified synthetic draft without creating a git tag or public release, the real release workflow runs that same protected preflight before verification/native work, the abandoned v2.1.0 draft is absent while its immutable tag and evidence remain, `releases/latest` still resolves to immutable v2.0.8, and no new SemVer tag/version has been selected.

## Current Baseline and Evidence

- Date: 2026-07-27 local / 2026-07-28 UTC.
- `developer` is `c2582235a0032bbf4e4c2f851a3006c290b9d585`, the squash merge of PR #171.
- v2.0.8 is the immutable latest public release, release ID `360367378`, with 24 assets.
- Immutable annotated v2.1.0 tag object `9cd5fb002b5ca96a6e6a59c517ca38162382d2ef` peels to `c2582235a0032bbf4e4c2f851a3006c290b9d585`. It is tagged/not-published and must not be moved, deleted, recreated, reused, or published.
- Tag run `30319396571` passed Verify, CLI, five target-native unsigned builds, five signer jobs, and Assemble/Inventory/Checksum/Attest. The 12 retained artifacts are non-reusable.
- `Stage Verified Draft Release` called `createRelease`, received numeric release ID `360793559`, then immediately called paginated `listReleases`. That authenticated list returned zero exact-tag releases and the job failed with `Post-mutation exact-tag release count is 0, expected 1 for v2.1.0`.
- The same draft became list-visible afterward with exact tag v2.1.0, `draft: true`, `immutable: false`, `published_at: null`, and zero assets. This is direct run evidence of post-create list visibility delay, not a behavior or timing guarantee documented by GitHub.
- Exact metadata was captured, then zero-asset draft `360793559` was deleted by exact ID to prevent accidental publication. The v2.1.0 tag still resolves unchanged, v2.1.0 has no release, and `releases/latest` still resolves to v2.0.8.
- The stage write-token job has no checkout and is enforced by `scripts/check-workflow-pins.mjs` plus adversarial tests in `tests/scripts/workflow-invariants.test.ts`.
- Release concurrency is exact-tag scoped and non-canceling. `release-staging` admits only `developer` and `v*`; `production-release` admits only `developer` and requires owner approval.
- Official REST authority: create returns a release object with required unique integer `id`; get/update/delete and asset operations accept that `release_id`; list exposes drafts to push-authorized callers and requires pagination; get-by-tag is documented for published releases. GitHub does not document immediate list-after-create consistency or clearly guarantee that draft creation cannot materialize a tag ref, so rehearsal verifies ref absence explicitly. Sources: <https://docs.github.com/en/rest/releases/releases> and <https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api>.
- Official Actions authority: reusable workflows cannot elevate beyond caller token permissions; protected Environment rules apply at the called job; workflow dispatch runs a chosen ref; concurrency serializes the group without guaranteed FIFO ordering. Sources: <https://docs.github.com/en/actions/sharing-automations/reusing-workflows>, <https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch>, and <https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/control-the-concurrency-of-workflows-and-jobs>.
- Old private drafts prove duplicate exact-tag releases are possible in GitHub Releases. Duplicate rejection must remain fail-closed.

## Target Acceptance Contract

1. No new SemVer version, tag, draft candidate, or public release is created by this plan.
2. v2.1.0's tag is untouched and has no release; v2.0.8 remains immutable/latest/public.
3. Stage creation/update captures one safe positive numeric release ID and validates that exact object by `getRelease` before any asset deletion or upload.
4. Post-mutation exact-tag enumeration polls only while the result count is zero, with a fixed attempt count and fixed delay. It fails immediately on more than one exact-tag release, wrong numeric ID, wrong tag, published/non-draft state, or malformed authority.
5. Poll exhaustion fails closed before asset mutation. There is no unbounded retry, generic API retry, fallback to `getReleaseByTag`, or acceptance of the first duplicate.
6. A lightweight write-token preflight runs before `verify-release` and therefore before CLI/native/signing/assembly work. It performs no checkout and executes only fixed inline controller code. The reusable-workflow caller and called job both grant exactly `contents: write`; neither may grant broader authority, because a called workflow cannot elevate beyond its caller.
7. The preflight uses a run-unique, non-SemVer synthetic draft identity; creates exactly one private draft; proves exact-ID get plus bounded list visibility; deletes only the exact validated zero-asset draft whose positive numeric ID this execution retained from `createRelease`; proves absence; and never publishes or creates/moves/deletes a git ref.
8. The same preflight is manually dispatchable on `developer` as a non-publishing controller rehearsal. The release workflow calls it as a reusable workflow so the live release gate and rehearsal cannot drift.
9. Preflight cleanup is fail-closed: an unknown, published, wrong-tag, asset-bearing, duplicate, or outcome-unknown object is never deleted automatically and is surfaced with exact safe metadata for owner containment. Marker/tag equality without a retained create-response ID is diagnostic, not ownership authority.
10. Static workflow checks reject removal or weakening of exact-ID validation, duplicate rejection, bounded polling, cleanup, no-checkout/write-token separation, preflight dependency ordering, and non-public rehearsal behavior.
11. Documentation and changelog identify v2.1.0 as tagged/not-published, v2.0.8 as current public package authority, and the pipeline recovery as unreleased work without advertising a future version.
12. Targeted tests, `pnpm check`, coverage, audits, Rust checks, docs/format checks, and advisory PR CI pass. One release/CI-focused integrated reviewer reports no open material findings.

## Progress

- [x] Stop version creation and confirm no v2.1.1 or later tag/release exists.
- [x] Capture v2.1.0 tag, run, artifact, draft, and failure evidence.
- [x] Delete only the confirmed zero-asset private v2.1.0 draft; preserve immutable tag and Actions evidence.
- [x] Review implementation alternatives and pass the high-risk planning gate. Initial `RPR-001`/`RPR-002` were fixed in the plan; focused recheck approved both.
- [x] Implement exact-ID bounded visibility confirmation in stage-draft.
- [x] Add the reusable/manual non-publishing live controller preflight ahead of expensive release jobs.
- [x] Add adversarial workflow invariants and synchronize release/operator documentation.
- [x] Validate locally: 85 workflow invariant tests; `pnpm check`; coverage; 36-scenario Playwright smoke; production build; npm/Rust audits; Cargo format/check; workflow/docs/format/diff checks.
- [x] Merge through owner-authorized PR #172 after all seven advisory contexts passed; implementation merged as `a2843137592f6a5cab458e1bca07a684341f89ab`.
- [x] Dispatch and verify non-publishing rehearsal run `30325859922` on that exact merged `developer` SHA.
- [x] Close this recovery plan with immutable v2.0.8 still latest, v2.1.0 still tagged/not-published, and no next release version chosen.

## Surprises & Discoveries

- GitHub's create response and exact numeric release ID were authoritative before paginated release enumeration exposed the same draft.
- The controller discovered its cheapest and most API-specific defect only after all expensive jobs. Dependency ordering—not native build duration alone—caused most wasted elapsed time.
- Private history contains duplicate exact-tag drafts, so replacing enumeration with `getReleaseByTag` or trusting the first match would fix availability by weakening authority. The root fix must keep both exact-ID validation and duplicate enumeration.
- A write-token job intentionally cannot checkout repository code. Rehearsal logic must remain fixed in workflow YAML or a called reusable workflow, with exact static enforcement; moving it to an unchecked repository script would reopen the trust boundary.

## Decision Log

### D1 — Do not delete or reuse immutable failed tags

Accepted. Deleting a remote tag would not erase fetched refs, Actions provenance, or attestations and would rewrite release history. v2.1.0 remains an immutable tagged/not-published record. The zero-asset mutable draft was safe to delete after evidence capture because it was not a release artifact and represented accidental-publication risk.

### D2 — Do not choose a fix-forward version during pipeline repair

Accepted. Application version metadata remains as-is until the release controller and rehearsal are proven. A later release-planning change will choose the SemVer version once, after this plan closes.

### D3 — Poll only zero visibility; fail contradictions immediately

Preferred over three rejected alternatives: immediate re-list (observably false-negative), trusting only create/get-by-ID (cannot detect duplicates), or generic retries (can mask authority changes). Use an exact-ID `getRelease`, then a small bounded loop over paginated exact-tag enumeration. Zero can be transient; duplicates, wrong ID/tag, or non-draft state are contradictions and never retry.

### D4 — Add a reusable live preflight before verification/builds

Preferred over another real tag and over a static-only test. A reusable workflow with both `workflow_call` and `workflow_dispatch` exercises GitHub's live draft API without a SemVer tag. The release workflow must require it before `verify-release`; manual dispatch proves the same job from `developer` before release preparation. The calling reusable-workflow job and the called job both declare exactly `contents: write`, because the called workflow cannot elevate beyond the caller's token grant.

### D5 — Rehearse controller mutations, not native packages

Accepted. The expensive matrix already passed on v2.1.0 and is still mandatory for a future release. This recovery targets the controller defect: unique draft create, exact-ID read, eventual list visibility, exact cleanup, and absence. It never signs, publishes, or claims package evidence.

### D6 — Keep write-token execution checkout-free

Accepted. Stage-draft, the reusable-workflow caller, and the called preflight job use exactly `permissions: contents: write`; privileged jobs use a protected Environment, pinned `actions/github-script`, and no checkout or repository-script execution. Static contracts exact-match both caller/callee permission grants, privileged step bodies, and the dependency boundary.

### D7 — Cleanup requires retained create-response authority

Accepted from planning finding RPR-002. A synthetic tag/name/marker is not ownership. Automatic cleanup is allowed only when this execution retains the positive numeric ID returned by `createRelease` and exact-ID validation proves the object remains the expected zero-asset private draft. If the response is lost or the outcome is unknown, enumeration is diagnostic only; no object is deleted and owner containment is required.

## Outcomes & Retrospective

Completed 2026-07-28 UTC. Stage-draft now binds create/update to exact `getRelease(release_id)` and a fixed 15×2s zero-only list visibility window before asset mutation; `.github/workflows/release-controller-preflight.yml` provides reusable/manual non-publishing rehearsal; `release.yml` requires that preflight before `verify-release`; static pin checks and adversarial tests freeze the contracts; docs/changelog truthfully mark v2.1.0 tagged/not-published with v2.0.8 as public package authority.

PR #172 merged implementation SHA `a2843137592f6a5cab458e1bca07a684341f89ab` after all seven advisory CI contexts passed on both the PR (`30324551290`) and exact merged SHA (`30325195579`). Manual workflow run `30325859922` then executed that exact head SHA and completed its only protected job in eight seconds. It created exact draft ID `360820631` under synthetic non-SemVer identity `junban-controller-preflight-1158335543-30325859922-1`, proved exact-ID/list visibility and absent git ref, deleted that same zero-asset draft by retained ID, and proved list/ref absence. Exact release ID, synthetic ref, and v2.1.0 release-by-tag all return 404; paginated enumeration has zero entries for v2.1.0 or the synthetic identity. Immutable v2.0.8 release ID `360367378` remains latest with 24 assets; annotated v2.1.0 tag object `9cd5fb002b5ca96a6e6a59c517ca38162382d2ef` remains unchanged and peels to `c2582235a0032bbf4e4c2f851a3006c290b9d585`. No future version or release was created.

## Context and Orientation

- Release workflow: `.github/workflows/release.yml`
- New reusable/manual preflight: `.github/workflows/release-controller-preflight.yml`
- Static workflow authority checker: `scripts/check-workflow-pins.mjs`
- Adversarial checker tests: `tests/scripts/workflow-invariants.test.ts`
- Release operator guide: `docs/guides/RELEASES.md`
- Setup/package truth: `README.md`, `docs/guides/SETUP.md`
- Release history: `CHANGELOG.md`, `docs/planning/ROADMAP.md`
- Failed attempt: `goals/v2-1-0-release/execplan.md`
- Public v2.0.8 authority: `goals/public-v2-release/execplan.md`

`stage-draft` currently enumerates exact-tag releases, creates or updates one draft, immediately re-enumerates, then deletes existing assets and uploads the assembled 24-asset candidate. Its write-token job does not checkout source. The new preflight must execute before `verify-release`, use its own run-unique synthetic identity, and be callable manually without invoking any release job.

## Full Plan of Work

### Phase 1 — Seal the abandoned attempt

1. Record exact v2.1.0 tag/run/artifact/draft evidence and failure wording.
2. Verify draft zero assets, draft state, exact tag, no publication, and mutable state; save safe metadata.
3. Delete only that exact draft ID; verify v2.1.0 tag unchanged, no v2.1.0 release, and v2.0.8 latest.
4. Update v2.1.0's ExecPlan and public docs without deleting failed tags.

### Phase 2 — Correct stage authority

1. Keep pre-mutation paginated exact-tag enumeration and duplicate rejection.
2. Capture and validate one numeric release ID from the existing draft or create response.
3. Read the selected release through exact `getRelease(release_id)` and reject wrong tag, non-draft state, or wrong ID before asset mutation.
4. Replace immediate post-mutation re-list with a bounded helper: enumerate all exact-tag releases; fail immediately on count greater than one; for count one validate exact ID/tag/draft and return; for count zero wait a fixed short interval until fixed exhaustion; then fail closed.
5. Retain exact tag re-resolution, exact candidate digest, exact upload release ID, remote-byte comparison, ETag snapshots, and no-checkout constraints.

### Phase 3 — Add cheap live controller rehearsal

1. Add `.github/workflows/release-controller-preflight.yml` with `workflow_call` and manual `workflow_dispatch`, default permissions empty, one `release-staging` job, and job-local `contents: write` only.
2. Derive a run-unique non-SemVer tag/name from repository ID, run ID, and run attempt. Refuse pre-existing exact-tag releases. Treat this identity as collision detection only, never deletion ownership.
3. Create one draft with an explicit rehearsal marker and no assets. Retain the positive numeric response ID as the sole cleanup authority, then validate exact `getRelease` state.
4. Use the same bounded exact-tag visibility algorithm as stage-draft.
5. In `finally`, cleanup only when this execution retained the positive numeric `createRelease` response ID: fetch that exact ID, refuse cleanup if tag/state/marker/assets differ, delete only the validated draft ID, and poll bounded exact-tag absence. If response authority is absent, enumerate for diagnostics but delete nothing. Confirm the synthetic git ref remains absent.
6. Add a `controller-preflight` reusable-workflow job to `.github/workflows/release.yml` with exactly `permissions: { contents: write }`; keep the called preflight job at the same exact grant; make `verify-release` require it. A failure therefore prevents verify, CLI, native, signing, assembly, staging, and publication.
7. Keep release concurrency and protected Environment admission unchanged.

### Phase 4 — Static and behavioral validation

1. Extend `scripts/check-workflow-pins.mjs` to parse both workflows and exact-match privileged step sets, permissions, Environment, no-checkout rule, bounded constants/loops, contradiction branches, cleanup, and release dependency.
2. Extend `tests/scripts/workflow-invariants.test.ts` with adversarial mutations for unbounded polling, retrying contradictions, first-duplicate acceptance, wrong-ID acceptance, checkout, excess permissions, omitted cleanup, delete-before-validation, public release/update, git-ref mutation, non-unique identity, and bypassed dependency.
3. Update release docs, roadmap, changelog, README, setup, and both ExecPlans.
4. Run focused workflow tests first, then docs/format/workflow checks and broad gates.
5. Use one integrated release/CI reviewer; track findings by stable ID and recheck only material fixes.

### Phase 5 — Merge and live rehearsal

1. Open an owner-authorized PR; do not create a release tag.
2. Require every advisory PR context and merged-SHA context to pass.
3. Manually dispatch `release-controller-preflight.yml` from exact merged `developer`.
4. Verify successful run, protected Environment, checkout-free write-token job, unique synthetic identity, draft create/visibility/exact cleanup, zero residual release, zero synthetic tag ref, and unchanged v2.0.8 latest.
5. Close this plan. A separate future release plan may then choose one new version and use the proven pipeline.

## Concrete Steps

```bash
# targeted static gates
pnpm exec vitest run --project unit tests/scripts/workflow-invariants.test.ts
pnpm workflow:check
pnpm docs:check
pnpm format:check
git diff --check

# broad gates
pnpm check
pnpm test:coverage
pnpm test:e2e:smoke
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm rust:audit
(cd src-tauri && cargo check --locked)

# after merged CI, rehearsal only—never release.yml and never a SemVer tag
GH_PAGER=cat gh workflow run release-controller-preflight.yml --ref developer
```

Record the rehearsal run immediately from its exact `head_sha`; never infer it from "latest run" alone.

## Validation and Acceptance

Required before merge:

- stage-draft exact-ID get and bounded zero-only visibility polling
- duplicate/wrong-ID/wrong-tag/non-draft immediate rejection
- preflight `workflow_call` plus manual dispatch, checkout-free protected write token, unique synthetic identity, retained-ID-only cleanup, no publish/ref mutation
- reusable-workflow caller and called job both grant exactly `contents: write`; no broader or missing caller grant
- release `verify-release` depends on successful preflight
- adversarial checker tests for every privileged invariant
- focused workflow tests and `pnpm workflow:check`
- `pnpm check`, coverage, smoke E2E, dependency audits, Rust audit/check, docs/format/diff checks
- one integrated release/CI review with no open material findings

Required after merge:

- exact merged developer SHA and all advisory CI contexts successful
- manual preflight run `head_sha` equals merged developer
- live synthetic draft create plus bounded visibility succeeds
- exact-ID cleanup succeeds and no exact synthetic release or ref remains
- no SemVer tag/release created
- v2.1.0 tag unchanged and no v2.1.0 release
- `releases/latest` remains immutable v2.0.8
- clean synchronized developer

## Idempotence and Recovery

- The rehearsal identity includes run ID and attempt, so each execution owns one distinct namespace.
- A normal successful rehearsal deletes its own validated zero-asset draft. Rerunning creates a new identity rather than reusing a prior object.
- If creation returns an ID but later validation fails, cleanup may delete only that exact object after proving draft state, exact synthetic tag/marker, and zero assets. Contradictory objects remain untouched and block completion for manual inspection.
- If create response authority is lost, enumerate the unique synthetic identity for diagnostics only. Delete nothing automatically: marker/tag equality does not prove ownership, so the run fails closed for owner containment.
- Never delete or mutate a git ref from rehearsal.
- Never rerun or publish v2.1.0 and never reuse run `30319396571` artifacts.
- A failed rehearsal does not consume a version. Diagnose and fix on the same branch/PR or a new PR, then run a fresh unique rehearsal.
- A failed future immutable release tag still requires fix-forward; this plan reduces controller risk but does not authorize tag reuse.

## Reviewers and Checkpoints

- High-risk planning reviewer: initial verdict REVISE with `RPR-001` (caller omitted required reusable-workflow write grant) and `RPR-002` (cleanup inferred ownership without retained create-response ID). The plan now grants exactly `contents: write` on both caller and called job, and allows automatic deletion only under retained positive numeric create-response authority. Focused recheck marked both fixed and returned APPROVE.
- Final integrated reviewer: use the release/docs or security specialist matching the dominant implementation risk, not a stacked review wave.
- Final security review `RELSEC-001`: fixed with a SHA-256 exact-source seal over the complete normalized privileged preflight workflow plus adversarial mutations for an extra pinned step, shell run, secret environment binding, and generic `github.request` ref/release mutations; focused recheck APPROVE.
- Maintainer `g0dxn4`: inspect the manual rehearsal run and confirm no residual draft/ref/publication before closing the plan.
- Native target runners are not rerun by this plan; v2.1.0's successful native rows are failure diagnosis only and remain non-reusable for any future release.

## Artifacts and Notes

- failed immutable tag: v2.1.0 object `9cd5fb002b5ca96a6e6a59c517ca38162382d2ef`, peeled `c2582235a0032bbf4e4c2f851a3006c290b9d585`
- failed tag run: `30319396571`
- failed stage job: `90157894009`
- non-reusable candidate artifact: `8674127589`, `sha256:b1950294783b817736891a7be80ba6f3dcfe8788806e33e0e2f0650c5fb07441`
- deleted zero-asset draft evidence: ID `360793559`
- public latest before recovery: immutable v2.0.8, release ID `360367378`
- planning review ledger: `RPR-001` fixed (exact `contents: write` caller and callee grants); `RPR-002` fixed (retained create-response ID is sole cleanup authority); focused recheck APPROVE
- implementation commit: `5a4bb9827a94a497ff7d55fe17e9f81b35910dbd` on `agent/release-pipeline-root`
- local validation under Node 22.22.0: `pnpm check` (392 test files, 4,889 passed + 5 skipped; CLI process 16 passed); `pnpm test:coverage` (thresholds passed); `pnpm test:e2e:smoke` (36 passed); `pnpm build`; focused workflow invariants (85 passed); `pnpm workflow:check`; `pnpm docs:check`; npm audit (0 known vulnerabilities); `pnpm rust:audit`; Cargo fmt/check; Prettier; `git diff --check`
- final review ledger: `RELSEC-001` fixed by complete normalized preflight exact-source seal and adversarial tests; focused recheck APPROVE
- merged implementation: PR #172, developer SHA `a2843137592f6a5cab458e1bca07a684341f89ab`; PR CI `30324551290` and exact merged-SHA CI `30325195579` each passed all seven contexts
- live rehearsal: run `30325859922`, job `90171045548`, exact head SHA `a2843137592f6a5cab458e1bca07a684341f89ab`, success in 8 seconds
- rehearsal authority/cleanup: synthetic tag `junban-controller-preflight-1158335543-30325859922-1`; created/validated/deleted draft ID `360820631`; exact release ID and synthetic git ref return 404; paginated exact-tag count is zero
- post-rehearsal release truth: v2.1.0 release absent; v2.1.0 annotated tag object unchanged; immutable v2.0.8 release ID `360367378` remains latest with 24 assets; no next version/tag/release exists
