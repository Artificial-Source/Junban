# Release Native-Gate Root Recovery

## Purpose / Big Picture

The immutable `v2.1.1` tag reached the exact prepared `developer` commit, but its first and only tag run failed before signing or release mutation because two target-native build gates were nondeterministic: the Linux abrupt-parent harness treated listener closure as owner-lock release, and the Intel macOS package path delegated DMG creation to Tauri's opaque attach/detach script. This plan fixes those root causes, moves both proofs into ordinary pre-tag CI, and shortens release wall time by running immutable-source verification in parallel with secretless native builds. It deliberately creates no new tag and does not rerun `v2.1.1`.

Immutable public `v2.0.8` remains the only package and updater authority. Immutable tagged/not-published `v2.1.1` is evidence, never a candidate for reuse or publication.

## Current Baseline and Evidence

- Exact source prep merged as `c47619293e68f4e6f9b03bcae7f3b7c0cd21c63e`; exact merged-SHA CI run `30330254092` passed all seven then-configured jobs.
- Annotated tag object `5f6adc0e6b8ebe5ff25cf2a099a31b4e9acc323c` peels to that commit. Active no-bypass update/deletion tag rules make it immutable.
- First and only tag run `30331167326` passed controller preflight, source verification, CLI packaging, Windows x64, Windows ARM64, and macOS ARM64. Linux x64 and macOS Intel failed; signing, assembly, staging, and publication were skipped.
- Retained internal artifacts are only CLI (`8677750923`), macOS ARM64 unsigned (`8677953210`), Windows x64 unsigned (`8678055540`), and Windows ARM64 unsigned (`8678085440`). They are partial, non-reusable evidence.
- There is no `v2.1.1` GitHub Release or draft. `releases/latest` remains immutable release ID `360367378`, tag `v2.0.8`.
- Linux job `90189234731` failed when the abrupt-parent relaunch raced sidecar disposal and received `OWNER_ACTIVE`. Twelve local reproductions showed listener closure while the child PID remained alive and its SQLite owner guard remained locked.
- macOS Intel job `90189234729` built `Junban.app`, then Tauri CLI 2.11.2's generated `bundle_dmg.sh` failed after about 32 seconds and left `diskimages-help` for runner cleanup. The same tag's ARM64 row and the prior Intel row passed, isolating the opaque attach/detach DMG path rather than app compilation or content.

## Target Scoring / Acceptance Contract

1. No command reruns run `30331167326`; no workflow dispatch targets `v2.1.1`; no new SemVer tag or release is created in this plan.
2. Linux abrupt-parent proof joins the exact reported sidecar PID before relaunch. Listener closure remains a separate assertion; diagnostic owner-marker polling, sleeps, retries, and production lock-order weakening remain forbidden.
3. macOS unsigned packaging asks Tauri for the app bundle/updater archive only, then creates the exact DMG with one explicit `hdiutil create -srcfolder ... -format UDZO` operation whose stdout/stderr are visible and whose temporary input is always removed. No attach/detach choreography or blind retry is used.
4. The release inventory, checksums, updater archive/signature names, bundle-resource verifier, and future Apple signing/notarization path retain their exact public filenames and authority.
5. Ordinary CI proves the Linux staged runtime lifecycle and the exact Intel macOS DMG assembly before any future tag. The macOS smoke mounts the image read-only, verifies `Junban.app` plus the Applications link, detaches it, and verifies the image.
6. Release metadata/tag validation remains the first release gate. The full immutable-source check and all secretless package builds may run in parallel, but signing depends on both source verification and all native builds. Staging/publication trust boundaries do not move or weaken.
7. Targeted tests, workflow invariants, `pnpm check`, coverage, smoke E2E, audits, build, Linux stress, new CI jobs, final merged-SHA CI, and required review checkpoints pass.
8. Documentation and changelog state exactly that `v2.1.1` is tagged/not-published failed history and that `v2.0.8` remains public authority.

## Progress

- [x] Captured exact immutable tag, run, job, artifact, and no-release evidence.
- [x] Reproduced and diagnosed Linux owner-lifetime race.
- [x] Diagnosed the Intel DMG failure boundary and replaced guesswork with a deterministic design.
- [x] Implement Linux child-lifetime join and pre-tag staged-runtime CI.
- [x] Implement explicit macOS DMG assembly and Intel pre-tag CI.
- [x] Parallelize secretless source verification and native builds without weakening signer dependencies.
- [x] Run targeted and broad local validation.
- [x] Pass docs/test-CI review checkpoints and close findings.
- [x] Merge through PR and pass exact merged-SHA CI.
- [x] Synchronize failed-attempt truth; stop without another tag.

## Surprises & Discoveries

- `assertClosed(port)` proves only that `server.close()` completed. Junban intentionally releases the authoritative SQLite owner guard later, after runtime disposal. The abrupt-parent test knew the exact sidecar PID but did not join it before proving relaunch.
- The Linux failure was not cross-test AppData collision and not leakage from `test:desktop-server`; each harness used a private data root. It was an in-scenario post-listener/pre-lock-release race.
- Tauri's default macOS DMG bundler pipes the generated script's stdout/stderr and exposes it only at debug verbosity. The GitHub log therefore contained only the wrapper failure even though `diskimages-help` survived the attach/detach path.
- Current unsigned macOS packaging uses a more complex DMG path than the existing future Apple-signing path, which already rebuilds a plain `hdiutil create -srcfolder` image.
- The release waited about 18 minutes for `pnpm check:ci` and Rust audit before starting independent secretless native builds. This sequencing protects nothing that cannot instead be expressed by making signers depend on both branches.
- Adding the Linux CI job made two older mutation tests' unscoped string replacement hit Linux instead of the intended Windows job. A job-scoped mutation helper restored the tests' exact authority and keeps both jobs independently checked.
- The first integrated `pnpm check` used host Node 24 (ABI 137) after the release worker had rebuilt `better-sqlite3` for pinned Node 22 (ABI 127), so SQLite tests failed before application assertions. Re-running the exact command with `~/.nvm/versions/node/v22.22.0/bin` first in `PATH` passed all 4,923 tests/process checks.
- The first PR coverage run exposed a pre-existing asynchronous selector race in `DailyReviewModal.test.tsx`: `findByRole("alert")` immediately returned the still-mounted pending alert instead of waiting for the late rejection alert. The assertion now waits for the rejection text itself and then proves it is the alert; the focused case passed 25/25 serial runs and full coverage passed locally.

## Decision Log

1. **Keep v2.1.1 immutable and terminal.** Rejected rerunning the failed workflow, dispatching the same tag, moving/deleting the tag, publishing partial artifacts, or immediately consuming another version.
2. **Join exact process authority.** Use the controller's validated positive child PID and bounded process-exit polling before relaunch. Rejected owner-marker deletion polling because the SQLite guard, not marker existence, is authority.
3. **Replace Tauri DMG choreography only, not Tauri app bundling.** Use documented `tauri build --bundles app` with `createUpdaterArtifacts: true`, then one explicit DMG assembly tool. Rejected timeout inflation, hidden retries, and a second opaque wrapper.
4. **Add small pre-tag native proofs.** Ordinary CI gets a Linux staged-runtime job and an Intel macOS DMG assembly/mount job. Rejected another tag-based rehearsal because it would repeat the exact version-consuming failure mode.
5. **Parallelize only secretless gates.** Split lightweight tag/metadata validation from full source verification and let native/CLI builds fan out after metadata. Signing still waits for full source verification and every native output; no write-token job is advanced.
6. **Bound DMG proof separately from compilation.** Keep Tauri app compilation and explicit DMG assembly as separate release steps; both release assembly and the Intel smoke give the DMG operation a five-minute GitHub step bound. Remove any pre-existing regular output before invoking `hdiutil`, so stale bytes cannot satisfy post-command output validation.

## Finding Ledger

- **NATIVE-REL-001 — fixed.** Final review found README, Setup, and Roadmap still describing immutable failed `v2.1.1` as a release candidate awaiting publication. Those surfaces now identify both v2.1 tags as terminal tagged/not-published history, forbid reuse/publication of their internal artifacts, retain v2.0.8 as package/updater authority, and defer any release to a separately planned later version. `pnpm docs:check`, Prettier, `git diff --check`, and targeted stale-language scans pass. The requested same-reviewer named-ID recheck could not resume because the completed reviewer session had already been cleaned up; direct evidence verification closes the finding without launching a second broad review.
- **NATIVE-CI-001 — fixed.** The late-rejection modal test now waits for the target content instead of accepting the already-mounted pending alert as an asynchronous query success. This fixes the observed coverage-only timing race without changing application behavior or weakening the assertion.

## Outcomes & Retrospective

Implementation, review, merge, and exact merged-SHA validation are complete. PR #175 merged as `249fe2001ff0320c50acc0aaded07705a01f4260`; both merged-SHA CI run `30338695853` and the real `macos-15-intel` hdiutil run `30338695658` passed. The root fixes now live on `developer`, including the exact Linux PID join, deterministic explicit DMG assembly, and pre-tag native proofs. No release was created or mutated: `v2.0.8` remains public authority, `v2.1.1` has no release/draft, and no later tag exists. Any later release requires a separate plan.

## Context and Orientation

- Release orchestration: `.github/workflows/release.yml`
- Ordinary pre-tag CI: `.github/workflows/ci.yml`
- Workflow trust invariants: `scripts/check-workflow-pins.mjs`, `tests/scripts/workflow-invariants.test.ts`
- Abrupt-parent acceptance harness: `scripts/test-unified-desktop-runtime.mjs`
- Harness contract tests: `tests/desktop-server/unified-runtime-harness.test.ts`
- Tauri release override: `src-tauri/tauri.release.conf.json`
- Release artifact inventory: `scripts/release-assets.mjs`, `tests/scripts/release-assets.test.ts`
- New explicit DMG assembler/tests: `scripts/assemble-macos-dmg.mjs`, `tests/scripts/assemble-macos-dmg.test.ts`
- Release documentation: `docs/guides/RELEASES.md`, `CHANGELOG.md`

## Full Plan of Work

### Phase 1 — Linux authority lifecycle

Add a bounded `waitForPidExit` helper based on `process.kill(pid, 0)`. Validate the reported PID before use, keep listener closure proof, then wait for the exact sidecar process to disappear before relaunching against the same private data directory. Extend source-contract tests to enforce ordering and forbid marker polling. Add a Linux native desktop-runtime CI job using the exact build/prepare/verify and staged/runtime/package harness sequence.

### Phase 2 — Deterministic macOS DMG

Implement a Node 22 assembler with a narrow CLI and testable exported function. It validates an exact `Junban.app` directory and release DMG basename, copies with `/usr/bin/ditto`, creates the Applications link, runs `/usr/bin/hdiutil create -volname Junban -srcfolder ... -ov -format UDZO`, streams diagnostics, validates nonempty output, and always removes its private temporary root.

For macOS release rows, call documented Tauri `--bundles app`, then invoke the assembler with the existing x64/aarch64 filename. Keep all non-macOS target behavior unchanged. Add a Linux unit test with injected command execution and an Intel macOS CI smoke that creates a minimal app fixture, assembles/verifies/mounts the DMG, verifies contents, and detaches it.

### Phase 3 — Release critical-path sequencing

Keep controller preflight and lightweight exact tag/metadata validation first. Move dependency install, `pnpm check:ci`, Playwright, and Rust audit into a separate secretless source-verification job. Allow CLI and unsigned native matrix jobs to start after metadata validation. Make every signer depend explicitly on source verification and native builds. Preserve all Environment, permissions, no-checkout signer, artifact digest, checksum, signature, SBOM, attestation, exact-release-ID, ETag, and manual publication gates.

### Phase 4 — Truth, review, and merge

Update release docs/changelog with the failed v2.1.1 evidence and new gate design. Run focused tests, Linux stress, broad checks, docs/test-CI reviews, and final delta review. Merge via PR only after CI, then require exact merged-SHA CI including both new native pre-tag jobs. Stop; do not create another tag.

## Concrete Steps

1. Implement and test Linux PID-exit ordering.
2. Implement/test explicit macOS DMG assembly and release workflow integration.
3. Add Linux runtime and Intel DMG CI jobs.
4. Split release source verification from metadata and seal signer dependencies.
5. Update `docs/guides/RELEASES.md`, `CHANGELOG.md`, and this plan.
6. Run targeted tests, workflow pins/invariants, formatter/lint/typecheck, full check, coverage, build, E2E smoke, audits, and Linux stress.
7. Run test/CI and docs review checkpoints; close material findings.
8. Open/merge one remediation PR and verify all exact merged-SHA CI jobs.
9. Confirm no `v2.1.1` release/draft, no later tag, and `releases/latest == v2.0.8`.

## Validation and Acceptance

Minimum evidence:

```bash
pnpm exec vitest run tests/desktop-server/unified-runtime-harness.test.ts tests/scripts/assemble-macos-dmg.test.ts tests/scripts/workflow-invariants.test.ts
pnpm workflow:check
pnpm build
pnpm test:desktop-server
pnpm test:unified-desktop-runtime
pnpm test:packaged-runtime
pnpm check
pnpm test:coverage
pnpm test:e2e:smoke
pnpm audit --prod --audit-level low --ignore-workspace
pnpm audit --audit-level low --ignore-workspace
```

Run the Linux staged/unified sequence repeatedly against private disposable roots (at least 20 serial abrupt-parent executions or an equivalent targeted stress mode). On `macos-15-intel`, assemble, `hdiutil verify`, mount read-only, inspect exact contents, and detach. Exact PR and merged-SHA CI must pass the new Linux and Intel jobs.

## Idempotence and Recovery

All tests use private disposable roots and `finally` cleanup. PID polling is bounded and never kills unrelated processes; the PID originates from the exact launched controller protocol. DMG assembly creates into an explicit output with overwrite authority, owns only its unique temporary root, and removes it on success/failure. CI jobs are secretless/read-only.

If validation fails, fix the same untagged `developer` remediation branch and rerun ordinary CI. Do not rerun release run `30331167326`, dispatch `v2.1.1`, mutate its tag, reuse its artifacts, or create a later version under this plan.

## Reviewers and Checkpoints

- Test/CI checkpoint: verify lifecycle ordering, macOS command behavior, workflow dependency graph, target parity, failure diagnostics, and no trust-boundary regression.
- Docs audit checkpoint: verify public package authority, failed-attempt history, commands, target matrix, and unsigned OS-signing language.
- Final main-agent inspection: verify actual integrated diff and every claimed check before merge.

## Artifacts and Notes

- Failed tag run: `30331167326`
- Linux failed job: `90189234731`
- macOS Intel failed job: `90189234729`
- Annotated v2.1.1 tag object: `5f6adc0e6b8ebe5ff25cf2a099a31b4e9acc323c`
- Peeled source commit: `c47619293e68f4e6f9b03bcae7f3b7c0cd21c63e`
- Public authority: v2.0.8 release ID `360367378`
- No release/draft exists for v2.1.1.
- Linux worker commit/stress evidence: `a85fec153200b4003fd28e304d6960be40aa5999`, 20/20 serial unified-runtime passes.
- macOS/release worker commit: `1243612bb5ecc67675013ff0839d4886fcbd9b2b`.
- Integrated local focused suite: 102/102 tests passed.
- Integrated Node 22 `pnpm check`: 395 files / 4,907 unit-UI tests passed, five skipped; 16/16 CLI process tests passed.
- Integrated coverage passed twice: 4,907 tests passed, five skipped; statements 77.33%, branches 68.09%, functions 78.11%, lines 79.49%. After NATIVE-CI-001, the focused late-rejection case also passed 25/25 serial runs.
- PR run `30336355744` proved the real `macos-15-intel` Tauri app build plus explicit `hdiutil` DMG assembly, verification, mount, and inspection in 40 seconds.
- Integrated Linux gates: desktop-server staged smoke passed; unified runtime passed; packaged-runtime 80/80 passed.
- Integrated Playwright smoke: 36/36 passed.
- Both pnpm audits report no known vulnerabilities; Rust policy reports zero vulnerabilities and 17 individually reviewed warnings through 2026-10-12.
- Final review: one material documentation finding, NATIVE-REL-001, fixed and evidence-verified; no code/workflow findings.
- PR #175 merged as `249fe2001ff0320c50acc0aaded07705a01f4260`.
- Exact merged-SHA CI run `30338695853` passed every job, including Linux and Windows native runtime smoke, full check, coverage, E2E, performance, Rust policy, and production build.
- Exact merged-SHA macOS Intel run `30338695658` assembled, verified, mounted, inspected, and detached the real DMG successfully.
- Final authority check: `releases/latest == v2.0.8`; no release/draft exists for v2.1.1; remote v2.1 tags remain exactly v2.1.0 and v2.1.1.
