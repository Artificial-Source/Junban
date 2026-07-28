# Publish v2.1.1 Through the Proven Release Pipeline

This ExecPlan is a live document. Progress, discoveries, decisions, validation evidence, exact remote identities, and outcomes must remain current while the work proceeds. It follows `PLANS.md` and `docs/guides/RELEASES.md`.

## Purpose / Big Picture

Publish exactly one fix-forward Junban release, v2.1.1, containing the v2.1 CLI/MCP agent-interface improvements, branded hosted favicon, hosted-token correction, and the release-controller root fix. The immutable v2.1.0 tag is tagged/not-published history and is never moved, deleted, recreated, rerun, attached to a release, or reused. Immutable v2.0.8 remains public package authority until v2.1.1 is proven and published.

The user explicitly authorized making the release and, after the v2.1.0 late staging failure, directed us to stop consuming versions and fix the root cause before trying once more. The root fix and tagless live rehearsal are complete. This plan permits one new SemVer identity only: v2.1.1.

## Current Baseline and Evidence

As of 2026-07-28 UTC:

- clean `developer` is `d9044b2faade13b5a1c1712bc03c87d7c20ddd3c`;
- release-controller root fix PR #172 merged at `a2843137592f6a5cab458e1bca07a684341f89ab` and closure PR #173 merged at the current SHA;
- final developer CI run `30325967989` passed all seven contexts;
- manual tagless controller-preflight run `30325859922` executed exact merged SHA `a2843137592f6a5cab458e1bca07a684341f89ab`, created and cleaned exact draft ID `360820631`, and completed in eight seconds;
- immutable public v2.0.8 release ID `360367378` remains latest with 24 assets;
- immutable annotated v2.1.0 tag object `9cd5fb002b5ca96a6e6a59c517ca38162382d2ef` peels to `c2582235a0032bbf4e4c2f851a3006c290b9d585`, and no release exists for it;
- source application metadata is set to 2.1.1; prep commit `710681a0` owns canonical generated metadata, `38dacc4d` plus `55be6f0c` own the public source-candidate docs, and `62a98603` makes the extracted v2.1.1 changelog section suitable as immutable final release notes;
- Apple Developer ID/notarization and Windows Authenticode remain disabled and must be labeled OS-UNSIGNED; Tauri updater signatures, checksums, SBOM, and provenance remain mandatory.

## Acceptance Contract

The work is complete only when all are true:

1. One annotated immutable tag `v2.1.1` exists and peels to an exact reviewed `developer` merge SHA whose source metadata is uniformly 2.1.1.
2. The tag-triggered release run starts with the controller preflight, passes verify/CLI/five native builds/five signers/assembly, stages one exact private 24-asset draft, and cannot publish.
3. A separately captured manual dispatch for that same tag rebuilds fresh artifacts, stages the exact draft, and enters protected publication only after owner evidence review.
4. The final GitHub release is non-draft, non-prerelease, immutable, latest, and has exactly 24 flat assets; `SHA256SUMS` exactly covers the other 23.
5. `latest.json` contains the documented 11 platform entries and binds every signed payload correctly; updater signatures are nonempty and verified by the workflow.
6. `junban.spdx.json`, GitHub provenance attestations, public download URLs, public Node 22 CLI install/version/help, and release notes all verify.
7. v2.1.0 remains unchanged and without a release; no speculative fallback tag/version is created.
8. Release evidence and user-facing source/public-version language are synchronized in this plan and canonical documentation, and the final `developer` tree is clean with advisory CI green.

## Progress

- [x] Release-controller root cause fixed, merged, CI-proven, and rehearsed without a SemVer tag.
- [x] Planning review completed; V211-PLAN-001 fixed by separating required docs and test/CI checkpoints.
- [x] Prepare 2.1.1 metadata, changelog, README/setup/release/plugin/roadmap truth, and review the exact generated diff.
- [x] Pass local release-preparation gates and the separate docs and test/CI review checkpoints; close V211-DOCS-001 and V211-DOCS-002.
- [ ] Open the prep PR, pass advisory PR CI, merge, and pass exact merged-SHA CI.
- [ ] Freeze the merged SHA and create/push the sole annotated v2.1.1 tag.
- [ ] Verify the automatic tag-triggered build and exact staged draft without publication.
- [ ] Dispatch a fresh release run for the same tag and inspect exact fresh evidence.
- [ ] Approve protected publication and verify immutable public release evidence.
- [ ] Close documentation/evidence with no extra version or tag.

## Surprises & Discoveries

- v2.1.0 consumed its immutable identity after all expensive jobs passed because GitHub temporarily returned zero exact-tag list results immediately after `createRelease` returned draft ID `360793559`. The root fix now retains the exact numeric ID, confirms it directly, and tolerates only bounded zero-count eventual visibility.
- The complete tag-triggered native/signing/assembly path legitimately takes roughly 40–45 minutes because five native build rows and five signing rows must produce target-native packages. The avoidable defect was placing an un-rehearsed fragile API check after that work, not the target-native matrix itself.
- GitHub CI takes roughly 13–14 minutes because ordinary developer validation includes Node checks/coverage, Playwright, performance, Rust, and a Windows native runtime lane. These are advisory after the owner-policy change but remain evidence; optimizing docs-only path filtering is a separate CI design task, not a release-authority change to mix into this release.
- The local `pnpm check:ci` reached the Playwright smoke stage after all Node/coverage gates passed, then one final About-tab axe scan hit its 30-second timeout while the host was heavily loaded. The exact test passed immediately with its unchanged timeout and the complete smoke suite then passed 36/36. No application failure or source regression was observed.
- A newly created unrelated `/home/xn3/pnpm-workspace.yaml` causes plain local `pnpm audit` to include `/home/xn3/package.json` and report that external better-sqlite3 development tree. Repository-isolated Node 22/pnpm 10.29.1 audits use `--ignore-workspace`; production and full audits both report no known vulnerabilities. GitHub runners do not have that parent workspace.
- PR run `30328625289` exposed a second aggregate-timeout defect in the Windows packaged-runtime gate: nine independent durable publication boundaries shared one 15-second per-test budget and a loaded runner took 16.188 seconds, while the same case took 2.0–3.5 seconds in the preceding six green developer runs. Commit `163c1e38` replaces the aggregate loop with one deterministic `it.each` case per boundary, preserving the existing 15-second Windows/5-second POSIX limit, assertions, no-retry policy, and per-case cleanup rather than hiding the issue with a larger timeout.

## Decision Log

1. **Use v2.1.1 as the one fix-forward identity.** v2.1.0 is immutable and unavailable. Deleting/moving/reusing it would damage provenance and would not erase fetched history. v2.1.1 is the next valid SemVer and the first public package in the v2.1 line if publication succeeds.
2. **Do not reuse v2.1.0 Actions artifacts.** Every release candidate is rebuilt from its exact immutable tag and bound to its own run, digest, attestations, signatures, and draft.
3. **Retain the two-run publication model.** Tag push builds/stages but cannot publish. Manual dispatch rebuilds fresh evidence and only its protected publication job may publish after owner confirmation.
4. **Do not optimize the native matrix during release prep.** All five supported target rows are first-class. Duration reduction can be planned later using evidence, without weakening target-native or supply-chain gates during an active release.
5. **No blind reruns or fallback version loop.** Any failure after immutable tag creation is terminal for v2.1.1. Preserve evidence, contain drafts by exact authority, and stop for a separately reviewed decision rather than creating another tag.
6. **Split independent crash boundaries instead of raising the Windows timeout.** One case per durable publication boundary retains the calibrated per-case bound and no-retry policy while removing aggregate runtime as false failure authority.

## Outcomes & Retrospective

Pending publication. Final outcome must record the prep PR and merge SHA, tag object and peeled SHA, tag-run and dispatch-run IDs, exact release/draft ID, 24-asset inventory and total bytes, checksum/updater/SBOM/attestation/CLI results, protected approval, latest/immutable response, final CI, and remaining OS-signing limitations.

## Context and Orientation

- Canonical operator contract: `docs/guides/RELEASES.md`
- Release workflow: `.github/workflows/release.yml`
- Controller preflight: `.github/workflows/release-controller-preflight.yml`
- Canonical version updater: `scripts/prepare-release.ts`
- Release metadata: `package.json`, `src/config/defaults.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `install.sh`, `src/mcp/server.ts`, `sources.json`
- User-facing release truth: `CHANGELOG.md`, `README.md`, `docs/guides/SETUP.md`, `docs/guides/RELEASES.md`
- Root-fix evidence: `goals/release-pipeline-root/execplan.md`

## Full Plan of Work

### Phase 1 — Prepare reviewed source metadata

From clean current `developer`, establish a dedicated branch, prove v2.1.1 is absent remotely, run `pnpm release:prepare 2.1.1`, and review every generated replacement. Add a substantive 2.1.1 changelog section that carries the v2.1 feature summary plus release-controller correction while preserving v2.1.0 as tagged/not-published history. Before publication, README/setup/release docs must call 2.1.1 a source candidate and continue to identify v2.0.8 as public authority.

Run local checks and obtain the required reviews as distinct checkpoints rather than stacking reviewers at one gate: a docs auditor reviews release/version truth and a subsequent test/CI-focused general reviewer evaluates the integrated preparation delta, validation, and execution gates. Merge through an owner-authorized PR only after both checkpoints close and advisory PR CI passes, then require exact merged-SHA CI. Freeze `developer` against unrelated merges until publication completes.

### Phase 2 — Create the sole immutable candidate

Re-fetch tags, prove local HEAD equals `origin/developer`, prove source versions equal 2.1.1, prove remote `refs/tags/v2.1.1` and exact release enumeration are absent, and reconfirm tag rulesets/environments/immutability/access variables. Create one annotated tag with `git tag -a v2.1.1 -m "ASF Junban v2.1.1"` and push that exact ref once. Record tag object and peeled commit.

Any conflict, ambiguous push outcome, or unexpected remote state is a stop condition. Do not move, delete, recreate, or retry the tag blindly.

### Phase 3 — Inspect tag-run draft evidence

Capture the tag-triggered release run by exact event, tag, head SHA, and run ID. Require the controller preflight to pass before expensive jobs. Let the pipeline complete through staging only; verify publication is skipped for a tag event.

Bind the staged draft by numeric stage output ID. Require one private unpublished v2.1.1 draft, exact 24-asset set, exact checksum coverage, SBOM, 11 updater platforms, mandatory updater signatures, signing/wrong-key evidence, attestation success, exact remote byte comparison, and no synthetic-preflight residue. Download and independently inspect the draft assets where practical. A material discrepancy blocks dispatch.

### Phase 4 — Fresh manual dispatch and protected publication

Dispatch `.github/workflows/release.yml` from exact `developer` with input `tag=v2.1.1`. Capture the returned/new run ID immediately; require `workflow_dispatch`, exact intended head SHA, and tag peeled SHA parity. It must rebuild and restage fresh candidate evidence rather than reuse tag-run artifacts.

Before approving `production-release`, re-check environment policy, release immutability, access review, activation variables, exact draft ID/asset bytes/attestations, and the one-step no-checkout publication job. The owner confirms publication only after those checks. Never use `gh release create`, `gh release edit --draft=false`, or another interface to bypass the protected job.

### Phase 5 — Verify and close

After protected publication, verify exact release ID, tag, immutable/latest/non-draft state, 24 assets, total size, downloads, checksum coverage, updater metadata/signatures, SBOM, attestations, and public CLI installation under Node 22. Confirm v2.1.0 remains unchanged/absent as a release. Update README/setup/releases/changelog and this plan from candidate language to exact published evidence in one documentation-only closure PR; merge and verify final developer CI.

## Concrete Steps

```bash
# Before prep
git fetch origin --prune --tags
git status --short --branch
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/developer)"
test -z "$(git ls-remote --tags origin refs/tags/v2.1.1)"
pnpm release:prepare 2.1.1

# Prep validation
pnpm check:ci
pnpm rust:audit
(cd src-tauri && cargo check --locked)
pnpm docs:check
git diff --check

# Before the single tag
git fetch origin --prune --tags
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/developer)"
test -z "$(git ls-remote --tags origin refs/tags/v2.1.1)"
git tag -a v2.1.1 -m "ASF Junban v2.1.1"
git push origin refs/tags/v2.1.1

# After exact tag-run draft evidence
GH_PAGER=cat gh workflow run release.yml --ref developer -f tag=v2.1.1

# Public closure uses downloaded assets in a private disposable directory
sha256sum --check SHA256SUMS
gh attestation verify junban-cli.tgz \
  --repo Artificial-Source/Junban \
  --signer-workflow Artificial-Source/Junban/.github/workflows/release.yml
```

All GitHub run/release/tag queries must bind exact numeric IDs and SHAs; do not infer authority from “latest run.”

## Validation and Acceptance

### Release-preparation source gates

| Gate                                                     | Result                                                                                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:ci`                                          | All lint/format/docs/workflow/DB/typecheck, 4,904 tests (5 skipped), CLI process suites, and coverage thresholds passed; Playwright then had one load-sensitive 30-second axe timeout documented below. |
| Exact failed Playwright test                             | Passed 1/1 immediately with its unchanged default timeout.                                                                                                                                              |
| `pnpm test:e2e:smoke` rerun                              | Passed 36/36.                                                                                                                                                                                           |
| `pnpm --ignore-workspace audit --prod --audit-level low` | Passed under Node 22/pnpm 10.29.1; no known vulnerabilities.                                                                                                                                            |
| `pnpm --ignore-workspace audit --audit-level low`        | Passed under Node 22/pnpm 10.29.1; no known vulnerabilities.                                                                                                                                            |
| `pnpm build`                                             | Passed for v2.1.1.                                                                                                                                                                                      |
| `pnpm rust:audit`                                        | Passed: zero vulnerabilities and 17 policy-reviewed warnings through 2026-10-12.                                                                                                                        |
| `cargo check --manifest-path src-tauri/Cargo.toml`       | Passed for `asf-junban v2.1.1`.                                                                                                                                                                         |
| `pnpm docs:check` / `git diff --check`                   | Passed.                                                                                                                                                                                                 |
| Updater key continuity                                   | Source exact canonical key string and SHA-256 match immutable v2.0.8.                                                                                                                                   |
| Docs checkpoint                                          | V211-DOCS-001 and V211-DOCS-002 fixed and narrowly rechecked.                                                                                                                                           |
| Test/CI checkpoint                                       | No material findings; source prep approved for merge/tag sequencing.                                                                                                                                    |
| Windows boundary timeout root fix                        | Targeted storage-authority plus hardening contract tests passed 39/39 under Node 22; formatting, ESLint, and diff checks passed.                                                                        |

The exact merge-SHA GitHub CI remains mandatory before tag creation and will provide the clean hermetic `check:ci` authority without the host-only parent workspace or concurrent local load.

### Remote release gates

- prep PR and exact merged-SHA advisory CI all green;
- exact tag object/peeled SHA/source version parity;
- tag-run preflight and full candidate jobs green, publication skipped;
- dispatch-run preflight and full fresh candidate jobs green;
- exact draft/release ID and 24-asset inventory;
- `SHA256SUMS` covers every other asset exactly once;
- `latest.json` has exact 11 safe target mappings;
- SBOM has npm and Cargo package URLs;
- every updater signature is present and workflow-verifies against tagged authority;
- GitHub attestations verify against `.github/workflows/release.yml`;
- production approval occurs only after evidence capture;
- release reports immutable/latest/non-draft/non-prerelease;
- public CLI install/version/help pass on Node 22;
- v2.1.0 release remains absent and its tag object remains unchanged.

## Idempotence and Recovery

Release preparation is ordinary branch work and may be corrected before merge. Before tag creation, version metadata may be regenerated from a clean branch using `pnpm release:prepare 2.1.1`.

After tag creation, v2.1.1 identity is immutable. Any failed, canceled, ambiguous, or outcome-unknown tag workflow blocks publication and further version creation. Do not rerun the failed tag, force-push/move/delete/recreate it, reuse artifacts, attach a release manually, or create another version under this plan. Preserve exact evidence and contain only a draft whose positive numeric authority is proven by that execution.

The tag-triggered draft is mutable by design but not publication authority. Manual dispatch must build a fresh candidate. Only the protected one-step publication job may make the exact draft public. If owner approval is rejected or times out, leave the draft private and investigate; do not publish through another path.

## Reviewers and Checkpoints

- Planning gate: one `planning-reviewer` before metadata mutation.
- Preparation docs checkpoint: one `docs-auditor` before merge because version truth, release notes, operator workflow, and user guidance dominate the source delta.
- Test/CI checkpoint: one subsequent test/CI-focused `reviewer` after local integrated validation and before merge, covering version validation, workflow evidence, and publication sequencing. This is a distinct gate, not a stacked duplicate review; PR and exact merged-SHA CI remain separate executable gates.
- Remote checkpoints: owner review of exact tag-run draft; owner review of exact dispatch-run draft and environment policy before production approval.
- Any confirmed release-authority, provenance, artifact-integrity, or user-trust finding is blocking.

## Artifacts and Notes

Record here as evidence becomes available:

- planning review: V211-PLAN-001 (High) fixed by adding separate docs-auditor and test/CI-focused reviewer checkpoints; reviewer stated no additional planning round was needed after this correction
- docs checkpoint: V211-DOCS-001 (immutable release-body truth) and V211-DOCS-002 (README package-matrix anchor) fixed in `62a98603` and narrowly rechecked as fixed
- test/CI checkpoint: no material findings; source prep approved for merge/tag sequencing
- local prep commits through finalized release-note fixes: `39d25cc1`, `710681a0`, `38dacc4d`, `55be6f0c`, `62a98603`; local gates recorded in Validation and Acceptance
- prep PR: #174 at head `b58cb49c`; first CI run `30328625289` passed six jobs but failed Windows packaged-runtime on the aggregate 15-second boundary test; root fix `163c1e38` splits one case per boundary and awaits replacement PR CI
- merge SHA / exact merged-SHA CI: pending
- v2.1.1 tag object / peeled SHA: pending
- tag-triggered run / draft ID / artifact ID+digest: pending
- dispatch run / production approval / release ID: pending
- release asset count / total bytes / checksum/updater/SBOM/attestation evidence: pending
- public CLI and updater checks: pending
- final documentation PR / merge SHA / CI: pending
