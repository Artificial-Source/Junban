# ASF Junban v2.0.5 Windows Rust Gate Recovery

This ExecPlan is a living document. Keep `Progress`, `Surprises & Discoveries`, `Decision Log`, validation evidence, reviewer findings, and `Outcomes & Retrospective` current while the release proceeds.

## Purpose / Big Picture

Publish the work accumulated after `v1.0.19` as a secure, reproducible, truthfully documented v2 release. The immutable `v2.0.0` through `v2.0.4` tags did not produce a public package or draft, so the first public v2 target is now fix-forward `v2.0.5`. The `v2.0.2`, `v2.0.3`, and `v2.0.4` runs each produced four internal partial Actions artifacts only, which must not be reused or published. The release must preserve one immutable source/tag identity from reviewed preparation through five target-native desktop builds, updater signing, checksums, SBOM, attestations, automatically staged draft creation, manual package inspection, and a separately confirmed immutable publication.

This is a SemVer-major release because the accumulated work intentionally changes public authentication, API response/status, idempotency, plugin-management, and storage downgrade contracts. Apple Developer ID/notarization and Windows Authenticode are not available; those channels will be explicitly labeled **UNSIGNED**. Tauri updater signatures remain mandatory.

## Current Baseline and Evidence

Baseline commit: `3b7d5602bb90ee1a4ec7973644bee86d01d6fe52`, clean `developer` after the dependency-maintenance closure.

Historical baseline observed on 2026-07-25:

- Latest public release/tag is `v1.0.19` at peeled commit `b7d05d2`; current source is 268 commits ahead.
- All six protected CI jobs passed on the baseline. Local closure evidence records 4,734 passing tests, 36/36 Playwright smoke scenarios, clean npm audits, and no open Dependabot security alert.
- `package.json`, Tauri, Cargo, `APP_VERSION`, installer, and MCP authorities still say `1.0.19`.
- `CHANGELOG.md` names multiple public contracts as breaking while claiming SemVer. Releasing these changes as `1.1.0` is rejected.
- Linux x64 packaged/unified storage and Tailnet behavior have real dogfood evidence. The release workflow's macOS Intel/ARM64 and Windows x64/ARM64 preview rows have not yet produced first-run evidence.
- GitHub has no release Environments, no tag ruleset, and immutable releases are disabled.
- Only `g0dxn4` has repository write/admin authority; `ClintonEmok`, `percy-raskova`, `Majyasin`, and `sudorest` are read-only collaborators.
- Repository secrets named `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` exist. Their values are not locally recoverable. No Apple or Windows OS-signing credentials exist.
- The maintainer then delegated the safest release decisions: use `v2.0.0`, publish OS-unsigned packages, and configure independent approval from existing read-only collaborators. This historical approval model is superseded by D6.

## Immutable `v2.0.3` Windows Durability Failure and `v2.0.4` Fix-Forward Addendum

The annotated `v2.0.3` tag object `a3d0716392a76e7e227e0fde7874e34c3634761b` peels to merged commit `04ebe8193a7768fa2016bf64abe5e5cf72dd7e87`. Tag run `30189054552` passed release verification, CLI packaging, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows passed target-native desktop input preparation and manifest verification, then failed during packaged desktop-server startup before unified runtime, packaged runtime, Rust, or Tauri package gates. Signing, assembly, staging, and publication were skipped. The run retained four internal Actions artifacts—CLI and unsigned Linux/macOS build inputs—but produced no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata. Those internal partial artifacts are not release candidates and must not be reused or published.

Both Windows rows received a protocol-valid `STARTUP_FAILED` immediately after SQLite initialization. A Windows Node 22.22.2/ABI 127 reproduction established that `fsync` on read-only directory and file handles returns `EPERM`, while file sync through a writable handle succeeds. The first migration restore/live-lease directory syncs therefore fail before the database opens; bypassing only those directory syncs reaches the two later desktop recovery/authority file-sync seams. The native addon, migrations, manifest verifier, protocol, and architecture were ruled out. Wine supports this syscall diagnosis but is not target-native release evidence.

Fix-forward contract for `v2.0.4`:

1. Skip directory `fsync` only on Windows in both migration restore/live-lease paths, matching existing desktop authority policy; preserve exact directory sync and fail-closed errors on POSIX.
2. Keep file durability on every host: open ordinary recovery/authority files read/write for sync only on Windows and read-only on POSIX; never swallow arbitrary `EPERM` or disable file sync.
3. Emit only a bounded allowlist-only structured startup diagnostic on sidecar stderr; keep stdout's exact protocol line and exclude messages, stacks, paths, tokens, environment values, and task content. Make smoke failures report the already-validated protocol kind/code.
4. Add a permanent Windows x64 CI job that mirrors release artifact preparation/verification and the staged, unified, and packaged runtime gates. Require its exact GitHub Actions context on the PR and merged SHA before another tag.
5. Run `pnpm release:prepare 2.0.4`, preserve Plugin API `2.0.0`, update release-facing truth, pass focused/full local gates and database/release review, protected PR CI, merge, and merged-SHA CI.
6. Never rerun, move, delete, release, or attach public assets to `v2.0.3`; never promote its partial artifacts. Only a fresh immutable `v2.0.4` tag may execute the complete two-pass sequence.

This addendum supersedes every still-pending `v2.0.3` command or publication reference below; completed earlier evidence remains historical.

## Immutable `v2.0.2` Partial-Matrix Failure and `v2.0.3` Fix-Forward Addendum

The annotated `v2.0.2` tag object `8763a6cb291388a1e097530415bb68b9164deff7` peels to merged commit `137dcdf46b48ed7b7bef34e358246f5e237b0ccd`. Tag run `30186830760` passed release verification, CLI packaging, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows failed before Rust/package gates because `scripts/test-desktop-server.mjs` retained a second obsolete manifest verifier that still compared Windows-emulated physical POSIX mode bits to the new canonical manifest mode. Signing, assembly, staging, and publication were skipped. The run retained four internal Actions artifacts—CLI and unsigned Linux/macOS build inputs—but produced no draft, GitHub Release, public packages, signed assets, checksums, SBOM, attestations, or updater metadata. Internal partial artifacts are not release candidates and must not be published or reused.

Debugger review confirmed the canonical exported `verifyManifestFiles` already preserves sorted unique exact inventory, symlink/special-entry rejection, canonical executable-role modes, size, and SHA-256 on every host, plus actual mode equality/world-write rejection on POSIX. The stale smoke-local implementation duplicated only a weaker subset and omitted the Windows policy. No later Windows verifier retains the same unconditional mode assertion.

Fix-forward contract for `v2.0.3`:

1. Delete the smoke-local duplicate verifier and delegate staged smoke verification to exported `verifyManifestFiles(artifact, manifest)` so preparation, smoke, and final bundle validation share one authority.
2. Add a source regression that requires the desktop-server smoke to call the shared verifier and rejects reintroduction of its old local physical-mode comparison; retain the existing direct Windows/POSIX semantic tests.
3. Run `pnpm release:prepare 2.0.3`; keep Plugin API `2.0.0`; update release-facing truth so `v2.0.0` through `v2.0.2` remain immutable unpublished attempts and `v2.0.3` is the first public v2 candidate.
4. Pass focused/full local validation, integrated release-integrity review, protected PR CI, and merge before creating a new immutable annotated tag.
5. Never move/delete/reuse or rerun `v2.0.2` as a publication attempt. Never promote its partial Actions artifacts. Only `v2.0.3` may execute a fresh complete two-pass native draft/publication sequence.

This addendum supersedes every still-pending `v2.0.2` command or publication reference below; completed earlier evidence remains historical.

## Immutable `v2.0.1` Failure and `v2.0.2` Native-Matrix Fix-Forward Addendum

The annotated `v2.0.1` tag object `a65f99e35ecf33c07334be355a87c0380298834a` peels to merged commit `5f577293063871fc5dacae372acd1f8452f8cfe4`. Tag run `30184760081` passed its 16m52s release-verification gate, then failed independently in CLI packaging and all five target-native desktop rows. Signing, assembly, staging, and publication were skipped. The run produced zero Actions artifacts and no GitHub Release or draft. The immutable tag must never be moved, deleted, reused, rerun as a publication attempt, or given a GitHub Release.

Root-cause evidence is bounded to three cross-platform release-contract defects:

1. The CLI smoke command passed `release-output/junban-cli.tgz` to npm without `./`; npm interpreted the bare slash-containing spec as a GitHub shorthand and attempted `ssh://git@github.com/release-output/junban-cli.tgz.git`, failing with exit 128. The packed tarball itself completed.
2. The target-native Rust toolchain setup installed toolchain 1.93.0 and each target but omitted `rustfmt` and `clippy`. Linux and both macOS rows therefore reached the real gate and failed because `cargo-fmt` was absent. The components must be explicitly installed and mutation-tested before any target-native Cargo gate.
3. Windows reports compatibility POSIX mode bits such as `0666` even after `chmod`; the artifact builder recorded those host-emulated bits and immediately rejected its own otherwise regular checksum-bound executable as world-writable. POSIX mode authority must remain exact on POSIX hosts, while Windows must validate canonical manifest modes plus exact regular-file set, size, and SHA-256 without pretending emulated mode bits are ACL evidence.

Fix-forward contract for `v2.0.2`:

1. Use the explicit local tarball spec `./release-output/junban-cli.tgz` and machine-check that exact release command.
2. Install `rustfmt` and `clippy` in the target-native toolchain action and machine-check their presence before the Cargo gate.
3. Generate canonical manifest modes from the known executable-path authority; accept only canonical `0644`/`0755` manifest values; on POSIX continue to reject actual world-write and actual/manifest mismatch; on Windows ignore emulated actual mode bits while retaining symlink/type/path/size/hash/executable-role checks. Directly test both platform policies and tampering.
4. Run `pnpm release:prepare 2.0.2`; keep Plugin API `2.0.0`; make the self-contained release notes state that immutable `v2.0.0` and `v2.0.1` produced no packages and that `v2.0.2` is the first public v2 candidate.
5. Pass focused workflow/artifact tests, full local validation, one integrated review, protected PR CI, and merge before creating a new immutable annotated `v2.0.2` tag.
6. Never rerun either failed tag as a publication attempt. Only `v2.0.2` may execute the original two-pass draft/manual-dispatch/native-evidence/publication sequence.

This addendum supersedes every still-pending `v2.0.1` command or publication reference below; completed `v2.0.0`/`v2.0.1` evidence remains historical.

## Immutable `v2.0.0` Failure and `v2.0.1` Fix-Forward Addendum

The annotated `v2.0.0` tag object `b69b52875b6bc24805e0c1e20b5f21632d0cfdd8` peels to merged commit `af17aacd6a34de3fde8ee73d0bab13128ffcb3b7`. Tag run `30180314841` failed in `Verify Release Candidate`; all downstream build, signing, assembly, staging, and publication jobs were skipped. No draft, installer, CLI archive, updater metadata, checksum file, SBOM, attestation, or public release was produced. The tag is immutable and must never be moved, deleted, reused, rerun as a publication attempt, or given a GitHub Release.

Root-cause evidence:

- Release verification used Ubuntu 22.04/p7zip 16.02. That tool deterministically returns exit 2 for the synthetic zip-backed `.exe` verifier fixture, requesting a nonexistent same-base `.zip`; Ubuntu 24.04/7-Zip 23.01 accepts the same bounded fixture. Ordinary CI on the same commit passed on Ubuntu 24.04.
- The slow release runner made two fsync-heavy Markdown durability tests exceed Vitest's implicit 5-second timeout (9.116 seconds and 5.352 seconds). Both pass isolated in under 400 ms and have no demonstrated domain failure; nearby durability coverage already uses explicit 30-second bounds.
- Developer CI run `30179920820` masked a real Markdown performance command failure because `pnpm measure:markdown-transactions 2>&1 | tee ...` lacked `pipefail`. The command reported median single-task latency 1182.9 ms above the declared 1000 ms budget, but `tee` returned zero.
- Protected PR run `30182212297` then proved the fail-closed Ubuntu 24.04 command still exceeded the unsupported 1000 ms claim twice (1028.5 ms and 1058.3 ms). Investigation recovered 37 historical artifacts: median 1199.1 ms, P95 1345.6 ms, maximum 1354.1 ms, and only four unusually fast results at 534.0–659.5 ms. The old gate had not established a passing CI baseline.
- Profiling found no recovery-delta production regression: each authoritative 15,000-file mutation intentionally revalidates the whole vault under lock, with about 166,313 `lstatSync` and 75,579 `openSync`/`fstatSync` calls locally while still parsing/hashing only one changed file. Small shortcuts would weaken migration or anti-symlink/TOCTOU semantics and do not explain cross-runner coefficient variance.

Fix-forward contract for `v2.0.1`:

1. Pin release verification and the canonical Markdown performance job to `ubuntu-24.04`; add `set -euo pipefail` to the measurement pipeline. After fail-closed evidence disproved the inherited 1000 ms CI baseline, calibrate the median task/renewal bound to 1500 ms (11% above the 37-run observed maximum), use five samples, and require 15,000/5,000 task-latency growth below 4.0 while retaining every structural/read/journal/history gate.
2. Enforce both runner pins and fail-closed tee pipelines in workflow invariants and mutation tests.
3. Add only per-test 30-second bounds to the two identified durability tests; do not increase Vitest's global timeout or change storage behavior.
4. Run `pnpm release:prepare 2.0.1`; preserve Plugin API `2.0.0`; make `v2.0.1` release notes contain concise v1 migration/breaking guidance plus the release-gate correction because the workflow extracts only the current changelog section. Retain `v2.0.0` as tagged/not-published history with no packages.
5. Require protected PR CI to prove the now-fail-closed Ubuntu 24.04 performance command stays within the evidence-calibrated absolute and growth budgets before creating `v2.0.1`; output complete JSON before assertion so any failure remains diagnosable.
6. After merge, create a new immutable annotated `v2.0.1` tag and execute the original two-pass draft/manual-dispatch/publication evidence sequence against only that tag and its exact bytes.

This addendum supersedes every still-pending `v2.0.0` command or publication reference below; completed `v2.0.0` preparation/tag evidence remains historical.

## Immutable `v2.0.4` Rust Gate Failure and `v2.0.5` Fix-Forward Addendum

The annotated `v2.0.4` tag object `d171d9c147e431a0a70d1d7e0d8ea914521665f0` peels to developer SHA `8c19f24a88814188bb4f5fd5f3c8edfa645e10cb`. Tag run `30200946520` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows failed at `Run target-native Rust gates`: `cargo check` E0277 traced the raw `windows_sys` Job `HANDLE` retained by `PlatformContainment` through `ManagerInner` and Tauri state, making manager state non-`Send`/`Sync` and invalidating both Tauri state and the monitor thread. Follow-on method and command errors cascade from that root cause. Windows also warned that `std::fs::File` is unused in `durable_persistence.rs`; release Clippy denies warnings. Signing, assembly, staging, and publication were skipped. The four internal partial artifact IDs `8631754130`, `8631932003`, `8631876018`, and `8631821389` are CLI and unsigned Linux/macOS inputs only; they are non-reusable. No GitHub Release, draft, public package, checksum, SBOM, attestation, or updater metadata exists. Never rerun, move, delete, reuse, or attach a release to `v2.0.4`.

Fix-forward contract for `v2.0.5`:

1. Retain the successful unique Job `HANDLE` as `std::os::windows::io::OwnedHandle` in `_job`; transfer it once only after successful setup and assignment, retain manual `CloseHandle` on pre-transfer error paths, and let `OwnedHandle` close it on drop. Do not add unsafe `Send`, casts, duplication, leaks, or containment weakening.
2. Import `std::fs::File` only under `cfg(not(windows))`, without changing persistence behavior.
3. Extend permanent `Windows Native Desktop Runtime Smoke` with the release-pinned `dtolnay/rust-toolchain` 1.93.0 `x86_64-pc-windows-msvc` toolchain and `rustfmt, clippy`; after unchanged staged/unified/packaged runtime gates, run exact release format, locked check, warning-denying Clippy, and test commands. Machine-check exact setup/order and mutation-test removal, target/components, check/Clippy/test, warning denial, and reordering.
4. Run `pnpm release:prepare 2.0.5`, preserve Plugin API `2.0.0`, desktop wire `2`, and durable marker `1`; update release-facing truth and current-version test fixtures.
5. Pass local Linux validation, protected PR CI, and merged-SHA CI, then create only a fresh immutable `v2.0.5` tag. Tag and publication remain pending.

This addendum supersedes every still-pending `v2.0.4` command or publication reference below; historical `v2.0.4` evidence remains immutable.

## Target Acceptance Contract

1. **SemVer and documentation truth.** Every application version authority is `2.0.5` while Plugin API v2 remains `2.0.0`; breaking changes lead the release notes with migration guidance. Tagged README/Setup use live publication authority: the exact v2.0.5 page and `releases/latest`; until that exact page is public, `v1.0.19` remains the prior stable release. The immutable `v2.0.0` through `v2.0.4` tags are labeled not-published with no packages; the four internal partial artifacts from each of `v2.0.2`, `v2.0.3`, and `v2.0.4` are never reused or published. Stable `v2.0.5` package/trust claims are activated only after assets exist.
2. **Protected authority.** `release-signing` and `release-staging` have no required human reviewers and admit only `branch:developer` and `tag:v*`; signing/staging run automatically after their upstream gates. `production-release` admits only `branch:developer` and requires only `g0dxn4`, with Prevent self-review false, for deliberate solo-maintainer final confirmation. This is not independent review. Two active `refs/tags/v*` rulesets separate authority: creation ruleset `19737250` admits `OrganizationAdmin` as its sole bypass actor (currently only `g0dxn4`), while no-bypass update/deletion ruleset `19737251` remains unchanged. Creation authority therefore cannot bypass tag immutability.
3. **Immutable publication.** GitHub immutable releases are enabled and verified by API before activation variables are set. Only `g0dxn4` retains write/release authority; access, automation, deploy keys, apps, and Environment configuration are recorded. No independent co-maintainer is currently configured; add one as a required reviewer when Junban has a confirmed active release maintainer.
4. **Updater continuity.** Every updater payload has a detached signature verified against the exact public key embedded in the tagged source. The existing repository-scoped updater secrets may be used only as a bounded continuity exception because their original values cannot be moved. The fixed post-build signer job, its Environment/ref policy, and its no-checkout/no-dependency-build design isolate the only workflow steps that reference them. No workflow change may expose or print them. Create a tracked post-release key-custody/rotation follow-up; do not rotate in a way that strands `v1.0.19` clients.
5. **Unsigned OS honesty.** `APPLE_SIGNING_ENABLED` and `WINDOWS_SIGNING_ENABLED` remain absent/false. Release notes, README, Setup, and generated candidate metadata explicitly state that macOS and Windows lack OS code-signing/notarization while updater signatures, SHA-256 checksums, SBOM, and attestations remain verified.
6. **Five-row native evidence.** Linux x64, macOS Intel, macOS ARM64, Windows x64, and Windows ARM64 preview each pass artifact preparation, target-native runtime/ABI checks, unified and packaged runtime gates, Rust gates, unsigned packaging, bundle-resource verification, updater signing, and candidate assembly.
7. **Two-pass solo-maintainer authority.** A tag-triggered run automatically signs/stages only a draft and cannot publish. Publication requires a fresh manual dispatch for the same immutable tag; signing/staging repeat automatically; exact remote-byte/provenance and manual evidence are then required before `g0dxn4` confirms `production-release`. This confirmation is not independent review.
8. **No ambiguous rollback.** Before tag, preparation is ordinary Git history. After tag, never move/delete/reuse it. After `v2.0.5` publication, any correction must fix forward as a newer patch release.

## Progress

- [x] Confirmed the clean release baseline and latest public release.
- [x] Audited version authorities, GitHub access, secrets, environments, tag rules, immutable-release state, and native matrix status.
- [x] Corrected the proposed version from `v1.1.0` to SemVer-major `v2.0.0`.
- [x] Recorded maintainer authorization for OS-unsigned channels and delegated safest release controls.
- [x] Obtained independent planning approval after correcting REL-TAG-001, REL-ARTIFACT-002, REL-DOC-003, and REL-REVIEW-004.
- [x] Configured and verified GitHub release Environments, immutable releases, split tag rulesets, metadata, Actions SHA pinning, activation variables, and access review.
- [x] Prepared the reversible `v2.0.0` version, changelog, publication-safe documentation, policy, and version-sensitive test changes in an isolated worktree.
- [x] Committed, reviewed, passed protected CI, and merged the `v2.0.0` release-preparation PR #149 as `af17aacd`.
- [x] Pushed immutable annotated `v2.0.0`; tag run `30180314841` failed before builds/draft and established the fix-forward evidence above.
- [x] Implement the bounded `v2.0.1` recovery and pass focused plus integrated local validation.
- [x] Implement D8/PERF-BASELINE-012 locally with the typed five-sample/1,500 ms/exact-growth policy, complete pre-assertion JSON, focused boundary tests, and a passing pipefail-protected local measurement.
- [x] Close PERF-BASELINE-013 by requiring exactly one canonical 5,000 row and one canonical 15,000 row before evaluating the growth gate.
- [x] Obtain specialist review and pass protected PR CI, including the fail-closed Ubuntu 24.04 performance budget.
- [x] Merge the protected `v2.0.1` recovery PR into `developer`.
- [x] Push immutable annotated `v2.0.1`; run `30184760081` established the three bounded native-matrix failures and produced zero artifacts or draft.
- [x] Implement REL-MATRIX-014 through REL-MATRIX-016 and prepare application version `2.0.2` locally without broadening timeouts or gates.
- [x] Record `v2.0.2`'s partial target-native run: two Windows smoke failures, four internal partial Actions artifacts, and no draft, GitHub Release, public package, signed asset, or trust artifact.
- [x] Implement REL-MATRIX-017, prepare application version `2.0.3`, pass protected PR and merged-SHA CI, and preserve the immutable tag.
- [x] Record `v2.0.3`'s partial target-native run: both Windows rows reached startup then failed on Windows `fsync` semantics; four internal partial artifacts and no draft, GitHub Release, public package, signed asset, or trust artifact.
- [x] Implement REL-MATRIX-018 through REL-MATRIX-020 and prepare application version `2.0.4` without weakening durability, privacy, or POSIX behavior.
- [x] Close database-review finding WIN-FSYNC-001 across synchronous Markdown commit/rollback and migration fsync; protected run `30198018901` later passed the exact native Windows gate.
- [x] Record PR run `30192981126`: all six existing checks passed; the permanent Windows context failed only at early EOF after healthy startup and WIN-FSYNC-001 passed. Add diagnostic-only bounded evidence; do not claim a behavioral fix or confirm the admission-race hypothesis.
- [x] Confirm REL-NATIVE-021 in diagnostic run `30193916386`: Windows exited `0` with validated `ready`, created the database, and then closed the listener after pre-admission EOF; plan protocol-v2 explicit startup admission.
- [x] Implement and review protocol-v2 startup admission without weakening parent-death, control validation, storage authority, recovery, or shutdown behavior; protected run `30198018901` later passed the exact native early-EOF and full runtime gates.
- [x] Fix D15-ARCH-001 so the first complete exact admit line immediately and irrevocably settles startup authority independent of chunk boundaries or later control; retain zero-effect guarantees only before that line.
- [x] Diagnose PR run `30196715842`: the permanent Windows job passed WIN-FSYNC-001, target artifact verification, and full staged desktop-server smoke including explicit early EOF/admission, then unified runtime failed only because abrupt-parent acceptance waited for best-effort `owner.lock` diagnostic cleanup after listener closure. Implement D16/REL-NATIVE-022: retain listener closure, then prove guard release by fresh sidecar relaunch and clean stop; protected runs `30197688820` and `30198018901` later passed native unified acceptance.
- [x] Diagnose PR run `30197052995`: its first Windows native staged sidecar smoke pass remains valid (WIN-FSYNC-001, artifact verification, and full staged admission/early-EOF smoke passed), but the full job did not pass because unified runtime failed only creating the historical sql.js fixture in `runFixture`, whose generic wrapper reported nonzero. Implement D17/REL-NATIVE-023: convert the Node-only sql.js asset URL with `fileURLToPath`, not `.pathname`; protected runs `30197688820` and `30198018901` later passed native unified and full runtime acceptance.
- [x] Diagnose PR run `30197688820`: Windows passed WIN-FSYNC-001, target artifact verification, full staged sidecar smoke, and unified desktop runtime acceptance for `x86_64-pc-windows-msvc`, then stopped at two packaged-runtime portability assertions. Implement D18/REL-NATIVE-024 locally: normalize Rust source newlines before renderer structural slicing, and distinguish POSIX graceful `SIGTERM` from Windows forced termination while proving release through listener closure, guarded restart, and clean API/data access.
- [x] Pass all seven protected checks on implementation SHA `1df18455` in PR run `30198018901`, including the first complete green `Windows Native Desktop Runtime Smoke`: WIN-FSYNC-001, artifact verification, staged admission/early-EOF, unified runtime, and 72/72 packaged-runtime tests all passed on native Windows x64.
- [x] Final PR-head run `30198432920` passed all seven protected checks; PR #153 merged as `fbafe68d`.
- [x] D19/CI-COV-025: merged-SHA run `30198820591` passed Windows Native Desktop Runtime Smoke, Rust, lint/unit, Playwright, and performance; Coverage executed all 4,789 tests successfully but failed on exactly two late `Project` dynamic-import `EnvironmentTeardownError` rejections, and Build Web App was skipped. Settle the two project-route recovery tests with `vi.dynamicImportSettled()` without changing production lazy loading or unhandled-error enforcement.
- [x] Pass all seven protected checks on CI-COV-025 implementation SHA `33e17745` in PR #154 run `30199619669`, including Coverage Gate and the native Windows context.
- [x] Pass all seven checks on final PR #154 head `d9fb3e98` in run `30200048424`; merge as developer SHA `8c19f24a`; pass all seven again in merged-SHA run `30200469721`.
- [x] Record immutable `v2.0.4` run `30200946520`: Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64 passed; both Windows rows failed only at target-native Rust gates; four non-reusable internal partial artifacts exist and no draft/release/package exists.
- [x] Implement D20/REL-RUST-026 locally: use Windows `OwnedHandle`, cfg-gate the unused `File` import, and make permanent Windows CI run exact release Rust gates after packaged runtime.
- [ ] Pass all seven protected checks on the `v2.0.5` recovery PR and merged `developer` SHA, including the strengthened Windows Rust gate.
- [ ] Push immutable annotated `v2.0.5` and complete the first successful target-native candidate run.
- [ ] Inspect/smoke-test the staged `v2.0.5` draft and record exact asset evidence.
- [ ] Run the fresh `v2.0.5` manual-dispatch candidate and publish through protected maintainer confirmation.
- [ ] Verify immutable publication, updater metadata, assets, checksums, attestations, and stable documentation.

### Current external configuration evidence — maintainer-authorized solo-policy update

- `developer` classic pull-request protection remains active: strict freshness, force-push/deletion prohibition, conversation resolution, and zero required approvals remain unchanged. After PR run `30192981126` emitted the exact context, branch protection was minimally updated to require `Windows Native Desktop Runtime Smoke` from GitHub Actions app `15368` alongside the six existing checks. Runtime-only protected runs later passed; v2.0.5 now strengthens the same required context with target-native Rust gates, whose recovery-PR and merged-SHA pass remain required.
- `release-signing` has no required human reviewer and admits only `branch:developer` and `tag:v*`. It remains the only Environment used by the fixed post-build updater-signing jobs.
- `release-staging` has no required human reviewer and admits only `branch:developer` and `tag:v*`. It automatically stages a verified mutable draft after upstream candidate gates.
- `production-release` requires only `g0dxn4`, has Prevent self-review false, and admits only `branch:developer`. Its pause is the intentional solo-maintainer final publication confirmation after the exact dispatch-run draft/artifact/manual evidence, not independent review. Its Environment variables remain `IMMUTABLE_RELEASES_ENABLED=true` and `RELEASE_ACCESS_REVIEWED=true`.
- Immutable releases remain enabled. Creation ruleset `19737250` and no-bypass update/deletion ruleset `19737251` remain unchanged. Actions full-SHA pinning and read-only defaults remain unchanged.
- Repository variables explicitly set `APPLE_SIGNING_ENABLED=false` and `WINDOWS_SIGNING_ENABLED=false`.
- Access review: `g0dxn4` is the sole organization owner, sole repository admin, and sole member of the maintain-level `admins` team. The historical baseline inventory records four read-only collaborators; organization base permission is read. There are zero repository deploy keys, webhooks, or organization Actions secrets. `k8s-magga` has read-only package authority. `chatgpt-codex-connector` has contents/workflow write and is accepted as release-maintainer automation controlled by the sole owner; neither App has a release-tag bypass.
- PR #149 passed all six checks and merged as `af17aacd` after external-review removal; the solo-maintainer policy remains the current authority.
- Updater key custody/rotation follow-up: https://github.com/Artificial-Source/Junban/issues/148.

## Surprises & Discoveries

- A minor release would contradict both the changelog's explicit breaking-contract labels and Junban's declared SemVer policy.
- GitHub reports immutable-release support with HTTP 200 and `{ "enabled": false }`; the guide's statement that disabled may appear only as 404 is stale.
- Updater-signing credentials exist only in GitHub's repository secret store; neither the maintainer nor this host has recoverable values. Removing them before a tested continuity/rotation path would strand the in-app updater.
- The historical baseline used existing read-only collaborators for independent Environment approval without granting repository write authority. That policy is superseded: no external human approval is configured for signing/staging, and production uses only the maintainer's deliberate confirmation.
- The `chatgpt-codex-connector` GitHub App has contents/workflow write authority and is therefore part of the reviewed release-maintainer automation boundary. It is controlled by the sole organization owner, has no release-tag ruleset bypass, and draft mutation remains covered by the workflow's exact remote-byte/ETag checks. The `k8s-magga` App has only metadata/package read authority.
- Windows ARM64 is a first-channel package, not an upgrade target from `v1.0.19`, which shipped no Windows ARM package.
- A fresh focused-test invocation initially found that the new worktree's frozen pnpm install had not produced the local `better-sqlite3` binding. Rebuilding that declared native dependency under Node 22 restored the expected ABI-127 binding; the targeted tests and complete `check:ci` then passed.
- Database review found that D12 covered promise-based desktop sync callers but left two synchronous numeric read-only ordinary-file opens: the staged Markdown-to-SQLite database and changed/restored Markdown transaction files. The complete 25-call-site production fsync audit found no third Windows read-only ordinary-file seam.

## Decision Log

### D1 — Release `v2.0.0`, not `v1.1.0`

Accepted. Public transport, authentication, task mutation, plugin, and downgrade contracts are incompatible. Alternatives were a SemVer-invalid minor release or rolling back hundreds of validated contract changes; both are rejected.

### D2 — Publish macOS and Windows as explicitly OS-unsigned

Accepted by the maintainer. Do not synthesize credentials or activate incomplete signing flags. Tauri updater signatures are separate and remain required.

### D3 — Historical independent approval used current read-only collaborators

Superseded by D6. The four read-only collaborators listed in the historical baseline access inventory were eligible required reviewers without gaining write authority. They are no longer requested or required by the current policy.

### D4 — Preserve updater continuity with a bounded secret-scope exception

Accepted provisionally. The ideal contract moves updater secrets into `release-signing`, but GitHub cannot reveal or directly move existing values and the maintainer has no backup. Keep the repository-scoped pair for this release, expose it only in the already-audited environment-gated signer step, verify every produced signature against the tagged public key, and file a post-release custody/rotation issue. Rejected: deleting the only operational key, logging it, copying it through an ad hoc privileged workflow, or silently publishing without updater signatures.

### D5 — Tagged docs remain true before and after publication

Accepted. The release-preparation PR names source version `v2.0.0` and links both the exact release page and `releases/latest` as live publication authority. It states conditionally that, until the exact page is public, `v1.0.19` remains the prior stable release; it never permanently labels the immutable v2 source as merely a candidate. Stable package filenames, signing, and target availability are not claimed before workflow evidence. Prepare a small post-publication default-branch simplification in advance and merge it only after publication.

### D6 / REL-SOLO-006 — Replace the artificial solo-project approval blocker with authorized maintainer confirmation

Accepted and fixed. The maintainer explicitly authorized a solo-maintainer model: `release-signing` and `release-staging` have no required human reviewer and run automatically under their exact branch/tag policies; `production-release` requires only `g0dxn4`, with Prevent self-review false, after the exact dispatch-run draft and manual evidence. This is final publication confirmation, not independent review. Preserve internal specialist documentation and test/CI review gates where useful, but do not describe them as GitHub Environment human approval. Add an independent co-maintainer as a required reviewer later when Junban has a confirmed active release maintainer.

### D7 — Preserve failed `v2.0.0`; publish fix-forward `v2.0.1`

Accepted. Run `30180314841` deterministically requires source/workflow corrections and produced no candidate artifacts or draft. Never rerun it as a publication attempt, move/delete `v2.0.0`, or attach a GitHub Release to that tag. Apply the bounded runner, timeout, fail-closed pipeline, version, and documentation corrections through protected PR CI. Only a new immutable `v2.0.1` tag may enter the native release sequence.

### D8 / PERF-BASELINE-012 — Calibrate the newly honest Markdown CI budget from recovered evidence

Accepted after protected PR evidence invalidated the initial keep-1000-ms hypothesis. Thirty-seven historical artifacts place the 15,000-file median transaction at 1199.1 ms, P95 1345.6 ms, and maximum 1354.1 ms; two fixed Ubuntu 24.04 runs measured 1028.5 and 1058.3 ms. Use a 1500 ms task/renewal median bound, five samples per size, and a 15,000/5,000 growth ratio below 4.0. Preserve the one-file parse/hash, journal count/payload/state, indexed-read, list-read, unchanged reminder history, and hard-cap gates. Print complete JSON before asserting. This is evidence calibration of a formerly masked, mostly failing gate—not acceptance of a source regression or permission to rerun until lucky.

Implemented locally on 2026-07-26: the policy is a directly unit-tested typed module; the measurement takes and reports five task and renewal samples, emits its complete diagnostic before assertion, and compares only the canonical 15,000/5,000 rows. The local pipefail-protected run passed with a 539.1 ms 15,000-task median, 541.2 ms renewal median, one parsed/hashed file, unchanged reminder history, and a 2.7x exact growth ratio. Protected Ubuntu 24.04 PR run `30183597345` then passed the exact policy with a 1,055.8 ms task median, 1,055.5 ms renewal median, 964.6 ms refresh median, 2.886x growth, one parsed/hashed file, and unchanged reminder history.

### D9 / PERF-BASELINE-013 — Fail closed when canonical growth rows are absent or ambiguous

Accepted after narrow review found that numeric custom-size runs could omit either canonical row, emit a nominal 15,000/5,000 budget, and exit successfully without evaluating it. The typed assertion now requires exactly one 5,000 row and exactly one 15,000 row before any row budget or ratio evaluation and reports both observed cardinalities on rejection. Missing and duplicate cases for either canonical size are directly tested. The measurement entry point still emits complete JSON before calling the assertion, so rejected custom runs remain diagnostic; callers needing custom subsets must include both canonical rows exactly once.

### D10 / REL-MATRIX-014 through REL-MATRIX-016 — Fix real target-native packaging contracts in `v2.0.2`

Accepted. The first `v2.0.1` matrix proved three independent setup/portability defects before any signing or staging: npm package-spec ambiguity, omitted Rust components, and meaningless Windows POSIX mode enforcement. Fix exactly those boundaries without weakening checksum/type/path authority, update the application version to `2.0.2`, and require a new protected PR plus immutable tag. Rejected: rerunning `v2.0.1`, deleting/moving either failed tag, skipping native gates, removing mode validation globally, or manually publishing partial artifacts.

### D11 / REL-MATRIX-017 — Use one staged-artifact verification authority in `v2.0.3`

Accepted. The `v2.0.2` Windows rows exposed a stale smoke-local copy of the mode verifier after the canonical builder verifier had already passed. Remove the duplicate and route smoke verification through exported `verifyManifestFiles`; this strengthens smoke checks by adding canonical role validation while preserving every inventory/type/size/hash boundary. Reject platform-specific bypasses in the smoke script, global removal of POSIX enforcement, reuse of partial Actions artifacts, or rerun/mutation of `v2.0.2`.

Implemented locally on 2026-07-26: `scripts/test-desktop-server.mjs` imports and awaits exactly `verifyManifestFiles(artifact, manifest)` from the builder and no longer owns an inventory/hash/mode implementation. A focused source regression requires that shared import/call and rejects the former local verifier, unconditional physical mode comparison, and direct physical-mode inspection; the existing direct Windows/POSIX semantic verifier tests remain. The focused scripts/config/version/Plugin API suite passed 9 files and 69 tests under Node 22.23.1, and the staged Linux smoke passed after a fresh artifact build.

### D12 / REL-MATRIX-018 through REL-MATRIX-020 — Repair Windows durability syscalls and make native smoke pre-tag evidence in `v2.0.4`

Accepted. The immutable `v2.0.3` run `30189054552` proved that both Windows architectures now pass artifact verification and reach packaged server startup, then both return protocol `STARTUP_FAILED` immediately after SQLite initialization. Reproduction under Windows Node confirms `fsync` on read-only directory/file handles returns `EPERM`; migration restore/live-lease directory syncs did not follow the Windows policy already used by newer desktop authority code, and two later recovery/authority file syncs would encounter the same handle rule. Fix only these platform seams: skip directory `fsync` on Windows while retaining it and fail-closed errors on POSIX; open ordinary files read/write only on Windows so `FlushFileBuffers` still enforces file durability; retain read-only opens on POSIX. Add bounded allowlist-only sidecar startup diagnostics on stderr, never stdout, paths, messages, stacks, tokens, environment values, or task content. Make protocol smoke errors name the validated protocol kind/code.

Add a permanent Windows x64 staged desktop runtime job to ordinary CI before another tag. It must mirror release preparation through exact Node/ABI artifact preparation and verification, `test:desktop-server`, unified-runtime, and packaged-runtime gates. Bind its exact GitHub Actions context to `developer` branch protection after the PR produces it, preserving all prior checks and protection fields. Update to `2.0.4`, require this native PR check plus merged-SHA check, then use a fresh immutable tag. Reject global `EPERM` swallowing, disabling file sync, weakening POSIX handling, using diagnostics with free-form errors, relying on Wine as final evidence, rerunning `v2.0.3`, or reusing any of its four internal partial artifacts.

Implemented locally on 2026-07-26: one pure Node policy module now omits only Windows directory sync and selects writable ordinary-file handles only on Windows; migration backup, explicit recovery, and storage authority all delegate to it. Direct policy/caller tests retain POSIX fail-closed sync and durability-failure behavior. Sidecar top-level failure now writes one allowlist-only JSON stderr diagnostic bounded to 1,024 UTF-8 bytes before preserving the exact stdout protocol line; smoke validates the error kind/code and never appends free-form child output. Ordinary CI adds the exact pinned `windows-2025` x64 context and release-ordered runtime gates, with mutation checks for context, runner, Node 22.22.2, architecture, frozen install, preparation, verification, and suite order. Application authorities were `2.0.4`, Plugin API remained `2.0.0`, and release truth recorded run `30189054552` and its four non-reusable partial artifacts. Local Linux validation passed. After the first PR run emitted the exact context, branch protection required it from app `15368` without changing the six prior checks or other protections; protected run `30198018901` later passed the complete native runtime context.

### D13 / WIN-FSYNC-001 — Extend the shared policy to synchronous numeric Markdown durability opens

Accepted after database review found two Windows-reachable synchronous ordinary-file fsync seams left outside D12: `fsyncPrivateDatabase` after Markdown-to-SQLite copy and `syncRegularFile` during Markdown transaction commit/rollback. Add `fileFsyncOpenFlags(platform?)`: Windows returns only `O_RDWR`; POSIX returns `O_RDONLY | O_NOFOLLOW`; neither branch requests create or truncate. Route both callers through it and retain their existing fsync, close, regular-file, privacy-repair, and error behavior.

The repository audit covered all 25 production fsync calls: eight are directory syncs already omitted only on Windows; four sync-only ordinary-file reopens now use the shared promise/numeric policies; two read-only metadata-repair fsyncs are guarded by `IS_POSIX` and intentionally retain descriptors needed for `fchown`/`fchmod`/`futimes`; and eleven already use write-capable descriptors because they create/write the bytes being synced. No other Windows-reachable read-only ordinary-file fsync remains. Rejected: `EPERM` swallowing, global `O_RDWR`, weakening POSIX no-follow, or altering write/publication semantics.

Direct policy/caller regressions and real commit/rollback/migration operations are in the exact focused `test:windows-storage-durability` command. The permanent Windows job runs that command in a named five-minute step before packaged preparation/runtime; workflow invariants pin the command, bound, and order. Protected run `30198018901` passed this exact native gate, so the finding is **native-proven**.

### D14 / REL-NATIVE-021 — Preserve safe early-EOF evidence before investigating Windows behavior

PR run `30192981126` passed all six existing required checks. Its permanent Windows context passed healthy startup and WIN-FSYNC-001, then failed only at the early-EOF smoke assertion. The prior generic early-EOF failure collapses exit, signal, stdout protocol state, pre-admission database state, and listener state into one message, so it cannot establish a root cause. Add only bounded, redacted diagnostic classification and continue database/listener absence checks before reporting failure. The admission-race hypothesis is not confirmed; this is not a behavioral control-channel or admission fix.

Diagnostic run `30193916386` then proved the race exactly: Windows reported exit code `0`, no signal, one strict `ready` protocol message, `databaseAbsent: false`, and `listenerClosed: true`. The single `setImmediate` allowed owner/storage/bootstrap/listener side effects before the delayed closed-pipe EOF arrived; ordinary EOF parsing and graceful shutdown then worked. This is not a timeout or flaky assertion.

### D15 / REL-NATIVE-021 — Replace timing admission with an explicit contained-parent frame

Accepted after D15-DATA-001 correction and clarified by D15-ARCH-001. Increment only the bundled desktop-server **wire** protocol to `2` because the control grammar and storage-admission semantics are incompatible. Add exact bounded frame `{"kind":"admit","protocol":2}`. Node installs its stateful control parser but awaits the first complete exact admit line or a terminal pre-admission event before owner-lock acquisition, recovery, storage authority, environment load, services, or listener. Consuming that line immediately and irrevocably settles startup authority, independent of the current chunk boundary, trailing partial bytes, or later complete frames. EOF or valid shutdown before that line exits `0` with empty stdout and zero storage/listener side effects; malformed, oversized, unknown, or mismatched first frames emit only the existing bounded protocol error, exit nonzero, and retain the same zero-effect guarantee. All later control is post-admission even in the same OS chunk: valid shutdown is terminal and graceful and may race already-authorized startup, while duplicate admission or malformed control fails closed without revoking admission or claiming zero prior effects. Bytes after terminal shutdown may be ignored.

Rust must establish child ownership before admission: spawn with piped stdio; successfully assign Windows Job containment (retaining Linux parent-death setup and macOS liveness pipe); take stdin/stdout/stderr; start bounded/redacted output readers; then write and flush the exact admit frame. Write/flush failure kills and waits for the child. Use the same sequence for one-shot recovery, which may acquire the guard and mutate only after admission and must remain abortable on later shutdown/EOF. Source/served processes without the packaged sidecar contract remain ungated.

Update every real controller—Rust normal/recovery, staged smoke healthy/recovery, unified controller and abrupt-parent harness—and all protocol/control/recovery tests. The early-EOF smoke intentionally sends no admit and must repeat on native Windows, proving exit `0`, empty stdout, absent database/owner state, and closed listener. Partition unit tests must cover every byte split of admit-plus-shutdown and admit-plus-duplicate, including the exact admit newline and a partial second frame, and prove admission resolves true once the first line completes. Staged smoke keeps zero-effect assertions only for invalid-before-admit cases; coalesced and split post-admit shutdown/duplicate cases assert their appropriate exit, bounded error, and closed-listener outcomes without asserting database absence. Preserve pre/post-admit EOF/shutdown, wrong/unknown/oversized frame, wire-protocol mismatch, write failure, cleanup, retry, 1,024-byte control/protocol lines, exact application-version compatibility, redacted logs, restart budgets, and no-token/path protocol output.

D15-DATA-001 requires wire/durable decoupling. Existing `storage-authority.json` and pending explicit-recovery transition markers persist protocol `1`; they are durable schema authority, not the control-channel wire version. Introduce a separately named/pinned durable marker protocol constant that remains `1`; readers and writers for both marker types use it while artifact manifests, sidecar environment, Node/Rust messages, and control frames use wire protocol `2`. Add literal protocol-1 fixtures—not current-constant-derived fixtures—proving existing packaged and shared-served databases remain admitted and pending protocol-1 recovery transitions resume/rollback safely without marker rewrite or data loss. Reject changing or auto-rewriting the durable marker schema, treating old marker `1` as wire incompatibility, sleeps/repeated yields, weakened early-EOF expectations, implicit admission on open stdin, wire-protocol-v1 control compatibility shims, or tag creation before protected PR and merged-SHA evidence.

Implemented locally on 2026-07-26 from committed `e5e667ea`: Node now awaits the exact admission frame through a stateful bounded parser before every packaged normal/recovery side effect, with no timing yield. D15-ARCH-001 then corrected parser authority: line consumption resolves admission immediately at the first complete exact admit, never at the end of a data chunk, and later shutdown/error handling cannot change that settled result. Rust normal/recovery launch establishes containment and redacted readers before exact write/flush and kills plus waits on admission failure. Staged, unified, abrupt-parent, direct recovery, protocol, marker, runtime-config, and artifact controllers/tests use wire `2`; literal marker-`1` packaged/shared and interrupted completion/rollback fixtures pass without rewrite. Diagnostic run `30193916386` remains the exact pre-fix Windows evidence. Protected run `30198018901` later passed native early-EOF, staged, unified, and packaged-runtime evidence, so the finding is **native-proven**.

D15-ARCH-001 correction evidence under Node 22.22.0: the focused control/protocol/script suite passed 4 files / 27 tests; the frontend and target-native Linux desktop-server builds passed; staged desktop-server smoke passed with coalesced and deliberately partial post-admission shutdown/duplicate cases; ESLint, TypeScript, repository format, documentation, and diff checks passed. Protected run `30198018901` supplied the native Windows evidence.

### D16 / REL-NATIVE-022 — Prove abrupt-parent release through the authoritative guard

Protected PR run `30196715842` passed WIN-FSYNC-001, target artifact verification, and the full staged desktop-server smoke, including explicit early-EOF and admission cases. Its permanent Windows job then failed only in unified runtime's `exerciseAbruptParent`: after `assertClosed(port)` passed, the harness timed out waiting for `owner.lock` to disappear.

The finding is an acceptance-harness mismatch, not an owner-lock production failure. `owner.lock.sqlite` held with `BEGIN EXCLUSIVE` is the source ownership authority; plain `owner.lock` is a bounded diagnostic marker. Its cleanup is best effort when abrupt process teardown runs, and a stale marker is intentionally reclaimed only by a later successful guard acquisition. The harness already performs that fresh relaunch immediately after the obsolete poll, so relaunch plus a clean stop is the direct proof that the OS released the authoritative SQLite guard and that stale diagnostics are safely reclaimed.

Implemented locally on 2026-07-26: remove only the abrupt-parent plain-marker absence poll. Retain listener-closed acceptance, then require a fresh sidecar relaunch and clean stop. Do not delete or ignore `.sqlite`, extend a timeout, add a sleep, weaken relaunch, or change owner-lock production semantics. A focused harness source invariant locks this order and rejects reintroduction of the diagnostic-marker poll. Under Node 22.22.0, the focused harness suite passed 1 file / 6 tests; the production build, target-native Linux artifact preparation/verification, and unified desktop runtime acceptance passed; documentation, formatting, and diff checks passed. Protected runs `30197688820` and `30198018901` later passed native unified acceptance, so the finding is **native-proven**.

### D17 / REL-NATIVE-023 — Convert Node fixture URLs to native paths

Protected PR run `30197052995` passed WIN-FSYNC-001, target artifact verification, and the full staged sidecar admission/early-EOF smoke. That first Windows native staged smoke pass remains valid. The full Windows job did not pass: unified runtime then failed only while `runFixture` created its historical sql.js image, and its generic fixture wrapper reported only a nonzero child exit.

`unified-runtime-fixture.ts` executes in Node, not a browser. Its sql.js `locateFile` callback used `new URL(..., import.meta.url).pathname`; under Node 22 on Windows that URL pathname is `/C:/...`, not a native `C:\...` path. Convert the file URL with `fileURLToPath(new URL(...))` so sql.js receives the native path. The focused source invariant requires `fileURLToPath`, rejects `.pathname`, and verifies Node's option-based Windows conversion on Linux. Under Node 22.22.0, the focused harness suite passed 1 file / 7 tests; the production build, target-native Linux preparation/verification, unified desktop runtime acceptance, documentation, formatting, and diff checks passed. Do not add pathname string rewriting, a platform branch, a cwd assumption, sleeps, or product behavior changes. Protected run `30197688820` subsequently passed native unified acceptance, so this finding is **native-proven through unified acceptance**; the full Windows job still requires a green packaged-runtime suite.

### D18 / REL-NATIVE-024 — Make packaged-runtime assertions platform-neutral without weakening authority checks

Protected run `30197688820` passed WIN-FSYNC-001, exact target artifact verification, full staged sidecar smoke, and `Unified desktop runtime acceptance passed for x86_64-pc-windows-msvc`. Its packaged-runtime suite then passed 70 of 72 tests. The only failures were test portability seams: `renderer-cutover` sliced Rust source by a literal `\n}\n` terminator even though the Windows checkout uses CRLF, and `shared-served-authority` required code `0` after `child.kill("SIGTERM")` even though Windows Node force-terminates the child and reports `{ code: null, signal: "SIGTERM" }`.

Normalize source newlines before structural slicing; retain every main-window authority assertion unchanged. Keep the POSIX assertion exact—graceful `{ code: 0, signal: null }` plus best-effort diagnostic-marker removal. On Windows assert the exact forced-termination result and listener closure, then require a fresh sidecar restart with clean authenticated API/data access; that proves OS release of the authoritative SQLite guard and guarded stale-diagnostic reclamation without treating plain `owner.lock` as ownership authority. Return both code and signal from the exit helper and apply the same platform-specific exact expectation to final restart termination. Do not add sleeps, timeouts, product changes, or diagnostic-marker ownership semantics.

Implemented locally on 2026-07-26. Under Node 22.22.0, the focused renderer/shared-authority suite passed 5/5 and `pnpm test:packaged-runtime` passed 8 files / 72 tests; documentation, formatting, and diff checks passed. Protected PR run `30198018901` then passed all seven checks on exact implementation SHA `1df18455`, including the first complete green native Windows x64 job: WIN-FSYNC-001, exact artifact verification, staged admission/early-EOF smoke, unified runtime, and all 72 packaged-runtime tests passed. Final PR-head run `30198432920` passed all seven checks, and PR #153 merged as `fbafe68d`.

### D20 / REL-RUST-026 — Make Windows Job containment sound and continuously compile it

Immutable `v2.0.4` run `30200946520` isolated the release-blocking Windows defect after Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64 passed. Both Windows rows failed at `Run target-native Rust gates` with E0277 because `PlatformContainment` retained raw `windows_sys::Win32::Foundation::HANDLE` (`*mut c_void`). That raw pointer made `ManagerInner`, `DesktopRuntimeState`, and Tauri `State` non-`Send`/`Sync` and also invalidated the monitor thread; later command/method diagnostics cascade. `durable_persistence.rs` also imports `File` on Windows even though only non-Windows `sync_directory` implementations use it, which would fail release Clippy's `-D warnings`.

Use standard-library `OwnedHandle`, not an unsafe trait implementation, integer cast, duplication, or leak. After `CreateJobObjectW`, limit setup, and `AssignProcessToJobObject` succeed, `OwnedHandle::from_raw_handle(job)` takes the unique non-null CloseHandle-owned Job exactly once; the error path still calls `CloseHandle(job)` before any transfer. Its `_job` field exists only to retain Drop ownership. Gate `File` under `cfg(not(windows))` without altering any persistence path. Extend the permanent Windows x64 job with the same pinned 1.93.0 target/tool components as release and exact post-packaged-runtime Rust format/check/Clippy-with-warning-denial/test commands. Its checker owns an exact ordered step authority and mutations fail closed for removal/reordering/weakened toolchain, target, components, check, warning denial, or test. Native Windows cannot be proven locally; the protected job is mandatory PR and merged-SHA evidence.

### D19 / CI-COV-025 — Settle intentional project preloads before jsdom teardown

Merged-SHA run `30198820591` passed Windows Native Desktop Runtime Smoke, Rust, lint/unit, Playwright, and performance. Coverage executed all 387 files and all 4,789 tests successfully, but Coverage Gate failed because Vitest reported exactly two `EnvironmentTeardownError` unhandled rejections after test completion; Build Web App was skipped. Both rejections originated in `tests/ui/app/ViewRenderer.recovery.test.tsx`: its two `currentView: "project"` recovery/missing-project tests synchronously render without mounting `Project`, while `ViewRenderer`'s intended effect fire-and-forgets `loadProject()`, leaving the `Project.tsx` → `ProjectHeader.tsx` → `ProjectIcon.tsx` dynamic import unsettled when jsdom closes. The inbox recovery test does not start that preload.

Make only those two tests async and await `vi.dynamicImportSettled()` immediately after `renderView(...)`. Vitest's settlement helper waits for outstanding dynamic imports and the next timeout tick, preserving the production lazy-loading behavior and unhandled-error enforcement rather than masking imports or sleeping. This focused test change is the regression coverage. Full local coverage passed; PR #154 run `30199619669` passed all seven protected checks on implementation SHA `33e17745`; final head `d9fb3e98` passed run `30200048424`; and merged developer SHA `8c19f24a` passed run `30200469721`. Status is **merged-proven**. Publication remains pending.

## Context and Orientation

Primary source authorities:

- `package.json`, `pnpm-lock.yaml`
- `src/config/defaults.ts`
- `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`
- `install.sh`, `src/mcp/server.ts`, `sources.json`
- `CHANGELOG.md`, `README.md`, `docs/guides/SETUP.md`
- `docs/guides/RELEASES.md`, `docs/frontend/API_LAYER.md`
- `.github/workflows/release.yml`
- `scripts/prepare-release.ts`, `scripts/release-assets.mjs`
- version-sensitive tests under `tests/config/`, `tests/scripts/`, `tests/ui/`, and `tests/desktop-server/`

The host must use Node 22/pnpm 10.29.1 and keep `/usr/bin` before `~/.local/bin` because the latter contains a nonstandard `env` script.

## Full Plan of Work

### Phase 1 — Plan and external protection

1. Gate this plan with the planning reviewer required by `PLANS.md`.
2. Create all three Environments through the GitHub API. Configure no required human reviewers for signing/staging, allow only `branch:developer` and `tag:v*` there, and configure only `g0dxn4` as `production-release` reviewer with Prevent self-review false and only `branch:developer`. Select the exact custom deployment policies and disable administrator bypass where available.
3. Enable immutable releases and verify `enabled: true` with the 2026-03-10 API.
4. Create two active tag rulesets matching `refs/tags/v*`: (a) a creation-only restriction whose sole bypass actor is `OrganizationAdmin`, currently only `g0dxn4`; and (b) update/deletion restrictions with no bypass actor. Re-run the access review whenever organization ownership changes. Synchronize `docs/guides/RELEASES.md` so it does not demand the impossible combination of restricted creation and zero creation bypass in one ruleset.
5. Verify repository access, outside collaborators, team/base permissions, deploy keys, installed apps/webhooks, workflow permissions, and Environment configuration. Set production activation variables only after evidence is complete.
6. Keep Apple/Windows signing variables absent. Record the updater secret-scope exception and open a post-release key-custody/rotation issue before publication.
7. Set an accurate repository description/topics. Leave homepage blank without a canonical project site. Social preview and Code of Conduct remain explicit non-blocking maintainer/community follow-ups; do not invent a conduct owner or private route.

### Phase 2 — Reversible `v2.0.0` preparation

1. Run `pnpm release:prepare 2.0.0` in an isolated coder worktree.
2. Update release-sensitive tests to derive current application versions where practical; preserve historical `1.0.19` fixtures whose purpose is old-version or filename parsing.
3. Convert the accumulated changelog into `[2.0.0] — 2026-07-25`, restore an empty `[Unreleased]`, add the `v2.0.0` comparison link, and lead with concise breaking-change/migration notes before detailed history.
4. Replace contradictory `next 1.x` language with `v2.0.0` in canonical API/release docs.
5. Keep README/Setup truthful with publication-state-safe wording that survives in the immutable tag: this source is `v2.0.0`; the exact release page and `releases/latest` are live authority; until the exact page is public, `v1.0.19` remains the prior stable release. Document intended unsigned trust state without claiming unbuilt assets.
6. Update `docs/guides/RELEASES.md` for immutable API semantics, the bounded updater-key exception, and Windows ARM64 fresh-install evidence.
7. Validate, review, commit, push, open a protected PR, obtain CI plus internal specialist review, and merge without bypassing failing checks. GitHub required approving review count is zero.

### Phase 3 — Immutable tag and draft candidate

1. Reconfirm merged `developer` SHA, version consistency, clean audits, all six CI jobs, Environment protections, immutable-release API, tag ruleset, and access review.
2. Create/push the annotated tag with `pnpm release:tag`. Record tag object and peeled commit.
3. Let the tag workflow complete every secretless native matrix job, then let signing and staging proceed automatically under their exact Environment policies.
4. Inspect updater signature verification and unsigned labels after signing completes.
5. Verify the tag run automatically stages a mutable draft and cannot publish.
6. Download and inspect all tag-run draft assets as an early candidate check. Exercise clean install/launch/relaunch, retained data, complete backup, hosted access, updater metadata/target selection, trust-state labels, and uninstall data preservation on every available platform. Windows ARM64 requires fresh-install evidence only. This evidence does not authorize publication because the dispatch run rebuilds and replaces these bytes.

### Phase 4 — Fresh rebuild and immutable publication

1. Dispatch `release.yml` from protected `developer` with `tag=v2.0.5`.
2. Confirm signing and staging automatically repeat and that this same run rebuilds and replaces the draft from its own immutable candidate.
3. Re-download exact dispatch-run remote bytes; verify `SHA256SUMS`, updater signatures, SBOM, signing labels, and `gh attestation verify` for every asset.
4. Repeat the required manual platform install/runtime matrix against the dispatch run's exact staged asset IDs and SHA-256 values. The earlier tag-run draft is not publication evidence because its bytes were replaced. Record clean install/launch/relaunch, retained data, complete backup, hosted access, updater target selection, trust state, and uninstall preservation for these exact bytes.
5. Have `g0dxn4` confirm `production-release` only after all dispatch-run automated and manual evidence is recorded. Confirm logs show candidate digest binding, exact remote byte/provenance matches, ETag snapshots, final 304 checks, and immutable publication.
6. Verify the release response reports immutable, `releases/latest` is `v2.0.5`, `latest.json` resolves, every advertised asset downloads, and attempts to edit published assets/tag are rejected without destructively testing the production tag.
7. Merge the prepared post-publication README/Setup update and rerun protected CI.

## Concrete Commands

```bash
export PATH="/usr/bin:$HOME/.nvm/versions/node/v22.22.0/bin:$PATH"
pnpm install --frozen-lockfile
pnpm release:prepare 2.0.5
pnpm check:ci
pnpm build
pnpm test:desktop-server
pnpm test:unified-desktop-runtime
pnpm test:packaged-runtime
pnpm rust:audit
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

Pre-tag GitHub checks:

```bash
gh api repos/Artificial-Source/Junban/environments
gh api repos/Artificial-Source/Junban/rulesets
gh api -H "X-GitHub-Api-Version: 2026-03-10" \
  repos/Artificial-Source/Junban/immutable-releases
gh secret list --repo Artificial-Source/Junban
gh pr checks <release-preparation-pr> --watch
```

Publication:

```bash
pnpm release:tag
gh workflow run release.yml --repo Artificial-Source/Junban \
  --ref developer -f tag=v2.0.5
```

## Validation and Acceptance

Preparation-worktree evidence on 2026-07-25 (Node v22.23.1, pnpm 10.29.1, `/usr/bin` before `~/.local/bin`):

- `pnpm release:prepare 2.0.0` completed; the generated version-authority diff was inspected, and a direct assertion confirmed package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, MCP, and registry metadata agreement.
- Focused version/release/source-installer/config validation passed: 6 files and 65 tests.
- `git diff --check`, `pnpm format:check`, `pnpm docs:check` (46 Markdown files), and `pnpm typecheck` passed.
- The first integrated `pnpm check:ci` exposed two AppImage-finalization fixtures whose current compatibility manifest still used `1.0.19`; `TEST-VERSION-001` was fixed by deriving the current app version from `package.json`. The focused regression and complete rerun then passed: 4,734 tests with 5 skipped, coverage, 36/36 Playwright smoke/accessibility scenarios, production/development audits with no known vulnerabilities, and production build.
- Packaged-runtime checks passed: staged desktop-server smoke, 70/70 packaged-runtime tests, unified desktop runtime acceptance, `cargo fmt --check`, `cargo check`, warning-denying Clippy, 30/30 Rust tests, and Rust audit with zero vulnerabilities under the reviewed warning policy.
- A real local Linux x86_64 v2.0.0 Tauri build produced DEB, RPM, and AppImage packages. Exact AppImage finalization/verification and final DEB manifest-resource verification passed; a first verifier attempt was correctly rejected because the long-lived local target directory also contained old 1.0.18/1.0.19 bundles, then passed after those ignored stale outputs were removed. CI uses clean target-native runners.

Fix-forward implementation evidence on 2026-07-26 (Node v22.23.1, pnpm 10.29.1, `/usr/bin` before `~/.local/bin`):

- `pnpm release:prepare 2.0.1` completed. Inspection and a direct assertion confirmed seven application authorities (package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, and MCP) at `2.0.1`; the frozen pnpm lock remained synchronized, `sources.json` advanced under the release script, and Plugin API authority remained `2.0.0`.
- Focused regressions passed: both SQLite and Markdown variants of the concurrent batch retry test (2 tests), the Linux case-distinct Markdown migration test (1), bundle-resource verifier coverage (12), workflow invariant/mutation coverage (12), and relevant release/version/config coverage (71).
- `pnpm workflow:check`, `pnpm docs:check` (46 Markdown files), `pnpm typecheck`, `pnpm format:check`, and `git diff --check` passed.
- D8/PERF-BASELINE-012 budget policy tests passed all 6 original cases, covering a valid baseline, inclusive 1,500 ms task/renewal boundaries, failures above either absolute threshold, the exclusive 4.0 exact-ratio boundary, canonical-row selection, and the retained parse/hash gate. PERF-BASELINE-013 adds four passing parameterized missing/duplicate canonical-row cases for 10 total policy tests. Related Markdown backend/capacity/reminder tests passed 228 with 2 skipped; Playwright performance passed 3/3.
- PERF-BASELINE-013's fresh numeric 5,000/15,000 measurement emitted complete JSON and passed at 199.0/528.3 ms task medians (2.7x) and 206.1/532.5 ms renewal medians. A one-task custom run emitted parseable complete JSON before exiting 1 with the exact `5,000=0, 15,000=0` diagnostic.
- The local pipefail-protected five-sample Markdown measurement passed the calibrated budgets. At 15,000 tasks, median task transaction was 539.1 ms, max was 560.5 ms, median renewal was 541.2 ms, refresh was 452.0 ms, each warmed refresh parsed/hashed at most one changed file, reminder history rewrites remained zero, and the exact 15,000/5,000 task ratio was 2.7x. This host does not prove the protected GitHub Ubuntu 24.04 budget.
- `pnpm check:ci` passed: 383 unit/integration test files with 4,737 passing and 5 skipped in both ordinary and coverage runs; coverage gates; 36/36 Playwright smoke/accessibility scenarios; production and full audits with no known vulnerabilities; and the production build. After adding the false-positive workflow regression, `pnpm check` passed all 383 files with 4,738 passing and 5 skipped. After D8, the current `pnpm check` passed all 384 files with 4,748 passing and 5 skipped, including lint, format, documentation, workflow, migration, type, and unit/integration gates. `pnpm rust:audit` passed with zero vulnerabilities and 17 individually reviewed warnings under policy through 2026-10-12.
- CI-PIPE-011 narrow-recheck closure passed all 16 focused workflow invariant mutations, `pnpm workflow:check`, `pnpm format:check`, `pnpm docs:check`, targeted workflow-test lint, and `git diff --check`. The generic ordered pipefail/heredoc scan remains for future pipelines, while the named performance step now fails closed unless its run body is exactly the consecutive enable, directory creation, and producer pipeline commands; the exact `if set +o pipefail; then :; fi` bypass mutation is rejected by this authority.
- Protected PR run `30183597345` passed all six required checks on exact head `044129d5`, including the now-honest Ubuntu 24.04 performance artifact: 5,000/15,000 task medians 365.8/1,055.8 ms (2.886x), 1,055.5 ms renewal median, 964.6 ms refresh median, one parsed/hashed file, and unchanged reminder history.
- At the `v2.0.1` preparation checkpoint, merge, all five target-native rows, signing/staging, draft/manual package evidence, and publication remained open. `v2.0.2` established the manifest-policy failures; `v2.0.3` then passed those boundaries and established the Windows durability failure. Both produced four non-reusable internal partial artifacts and no release. `v2.0.4` later passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64, but both Windows rows failed at Rust gates; its four partial artifacts remain non-reusable and `v2.0.5` is now the only candidate.

Native-matrix recovery implementation evidence on 2026-07-26:

- `pnpm release:prepare 2.0.2` completed; a direct assertion confirmed package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, and MCP authorities at `2.0.2`; Plugin API authority remains `2.0.0`. Release-facing documentation named `v2.0.2` as the first public v2 candidate without claiming native success.
- Focused artifact, workflow-mutation, package-resource, release-asset, source-installer, version/config, and Plugin API validation passed 9 files and 90 tests. Direct platform-seam coverage accepts Windows-emulated `0666` actual bits only with canonical `0644`/`0755` manifest roles, rejects invalid manifest modes on Windows and POSIX, and retains POSIX world-write/mismatch rejection. Workflow mutations reject removal of the CLI `./` prefix and omission of either Rust component.
- The exact local CLI flow built and packed `asf-junban@2.0.2`, installed `./release-output/junban-cli.tgz` under Node 22.22.0/ABI 127 with lifecycle scripts enabled, ran `junban --help`, initialized a disposable SQLite database, and returned `[]` from `junban list --json`.
- `pnpm check` passed lint, format, 46-document checks, workflow/migration/type gates, and 384 test files with 4,756 passing and 5 skipped. `pnpm build` passed. `cargo fmt --check`, locked Cargo check, warning-denying Clippy, and 30 Rust tests passed; `pnpm rust:audit` reported zero vulnerabilities and 17 individually reviewed warnings through 2026-10-12. Final workflow/format/docs/diff checks passed. Main-agent reinspection independently passed the 55 nearest artifact/workflow/installer/package tests plus workflow, docs, format, diff, and app/Plugin-API authority checks.
- Integrated release supply-chain/security review approved `197e65e4..63a479a6` with no material findings after inspecting npm-spec, Rust-component, workflow-mutation, canonical-mode, Windows/POSIX integrity, platform-seam, and documentation boundaries.
- Protected PR CI and all five target-native rows remain future gates; local controlled-platform tests do not claim native Windows matrix success.

Windows-smoke recovery implementation evidence on 2026-07-26 (Node v22.23.1, pnpm 10.29.1, `/usr/bin` before `~/.local/bin`):

- `pnpm release:prepare 2.0.3` completed. A direct assertion confirmed package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, and MCP authorities at `2.0.3`; Plugin API remains `2.0.0`.
- Focused shared-verifier/source, release/version/config, source-installer, release-asset, and Plugin API coverage passed 9 files and 69 tests. `pnpm build` and a fresh `pnpm build:desktop-server` completed, and `pnpm test:desktop-server` passed the staged Linux x86_64 smoke through the shared verifier.
- `pnpm check` passed lint, format, documentation, workflow, migration, type, and 384 test files with 4,757 passing and 5 skipped. `cargo fmt --check`, locked Cargo check, and `pnpm rust:audit` passed; the audit reported zero vulnerabilities and 17 individually reviewed warnings. Final `pnpm docs:check`, `pnpm workflow:check`, `pnpm format:check`, and `git diff --check` passed. Main-agent reinspection passed the 25 nearest shared-verifier/installer tests, staged desktop-server smoke, and workflow/docs/format/diff gates.
- Integrated review found no material issue in the shared verifier delegation, import behavior, direct/static coverage, version authorities, documentation truth, or partial-artifact prohibition.
- Exact CLI flow was intentionally not repeated; this recovery does not alter CLI packaging. Native Windows smoke recovery and all five target-native release rows remain external release gates.

`v2.0.4` Windows durability-recovery implementation evidence on 2026-07-26 (Node v22.22.0, pnpm 10.29.1, `/usr/bin` before `~/.local/bin`):

- `pnpm release:prepare 2.0.4` completed. A direct assertion confirmed package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, and MCP authorities at `2.0.4`; Plugin API remains `2.0.0`.
- The focused fsync policy/caller, injected migration durability failure, sidecar diagnostic/protocol, smoke-source, workflow-mutation, version/config, installer, packaged recovery/authority, and Plugin API suite passed 12 files and 155 tests. It covers both platform-policy branches directly, POSIX error propagation, malformed/circular/redacted bounded diagnostics, unchanged stdout protocol, code-only smoke failure reporting, and exact Windows job ordering.
- WIN-FSYNC-001's exact focused command passed 3 files and 6 selected tests under Node 22.22.0/ABI 127: numeric flags and both caller sources, real Markdown commit plus changed-file rollback, and real Markdown-to-SQLite publication. All 25 workflow invariant/mutation tests passed, including focused-command, five-minute bound, and pre-packaged order mutations. Protected run `30198018901` later passed native Windows execution.
- The post-fix `pnpm check` passed lint, formatting, 46-document checks, workflow/migration/type gates, 386 test files, 4,773 passing tests, and 5 skipped tests. `pnpm build` passed. Exact Linux x86_64 desktop-server preparation/verification, staged smoke, unified runtime acceptance, and all 70 packaged-runtime tests passed; this local run does not substitute for native Windows evidence.
- `pnpm check:ci` passed lint, formatting, 46-document checks, workflow/migration/type gates, two 386-file unit/integration runs with 4,769 passing and 5 skipped each, coverage gates, both npm audits with no known vulnerabilities, and the production build. Browser smoke passed 35 scenarios plus one scenario on its configured retry; an immediate focused rerun of that scenario passed first attempt.
- Exact Linux x86_64 release preparation/verification passed, followed by staged desktop-server smoke, unified desktop runtime acceptance, and all 70 packaged-runtime tests. This controlled-host result does not claim Windows success.
- Rust 1.93.0 formatting and locked check passed. `pnpm rust:audit` reported zero vulnerabilities and 17 individually reviewed warnings under policy through 2026-10-12. Final workflow, documentation, format, version-authority, and diff checks passed.
- PR run `30192981126` passed all six existing checks. The permanent Windows x64 job passed healthy startup and WIN-FSYNC-001, then failed only early EOF. Its prior generic failure collapsed diagnostic evidence; the admission race was confirmed by run `30193916386` and fixed by explicit admission. Run `30198018901` passed the required native runtime context; final PR and merged-SHA runs `30200048424` and `30200469721` passed all seven checks before v2.0.4 tagging. The new v2.0.5 target-native Rust extension and complete five-row matrix remain pending.

`v2.0.5` Windows Rust-gate recovery implementation evidence on 2026-07-26 (Linux host; Windows compilation is intentionally not claimed):

- `pnpm release:prepare 2.0.5` completed. A direct assertion verified package, Tauri, `APP_VERSION`, Cargo manifest/lock, installer, and MCP authorities at `2.0.5`, while `sources.json` remained an empty, date-shaped plugin registry. Plugin API remains `2.0.0`, desktop wire remains `2`, and durable marker protocol remains `1`.
- Local Rust 1.93.0 `cargo fmt --check`, locked `cargo check`, warning-denying `cargo clippy --all-targets`, and `cargo test` passed on Linux (31 Rust tests). This does not compile the Windows target.
- `pnpm workflow:check` and the 26-test workflow mutation suite passed after exact Windows Rust toolchain/order authority was added. Focused current-version diagnostic fixtures derive `package.json` rather than a stale release literal.
- Full `pnpm check` passed under Node 22.23.1: lint, format, 46-document checks, workflow/migration/type checks, and 387 test files (4,790 passed, 5 skipped). `pnpm build`, `pnpm docs:check`, `pnpm format:check`, and `git diff --check` also passed.
- Required protected evidence remains: the permanent `Windows Native Desktop Runtime Smoke` must pass its new target-native Rust gate on the recovery PR and merged SHA before a `v2.0.5` tag; all five native release rows and tag/draft/publication gates remain pending.

Required before the tag:

- version authorities and tests agree on `2.0.5`;
- changelog and migration docs are SemVer-honest;
- docs, formatting, lint, typecheck, unit/integration, build, desktop-server, unified-runtime, packaged-runtime, Rust, audit, and browser smoke checks pass;
- all six existing protected GitHub CI jobs plus exact context `Windows Native Desktop Runtime Smoke` pass on the recovery PR and exact merged SHA, and branch protection requires all seven from GitHub Actions app `15368`;
- no open high/critical dependency vulnerability exists;
- GitHub release settings satisfy Phase 1.

Required before publication:

- all five target-native rows pass in the exact manual-dispatch run;
- each asset is regular, bounded, inventoried, checksum-covered, updater-signed, attested, and byte-identical to the same-run candidate;
- the exact dispatch-run staged asset IDs/hashes—not superseded tag-run bytes—pass the manual platform install/runtime matrix;
- unsigned Apple/Windows status is explicit;
- signing/staging ran automatically under their exact Environment policies, and only `g0dxn4` confirms `production-release` after all evidence;
- manual package evidence is retained or any unavailable hardware gap remains a publication blocker rather than an assumed pass.

## Idempotence and Recovery

- Preparation commits are reversible until the tag is pushed.
- Environment/ruleset/metadata settings are audited before and after mutation and can be corrected before any tag.
- Never rerun `v2.0.0` as a publication attempt or move/delete/reuse it. For a future failed tag, rerun only when no tagged-source correction is required; otherwise fix forward with a new version.
- Draft release assets are replaceable only by the guarded fresh-dispatch staging job before publication.
- Ambiguous publication is resolved by querying the release first; never retry blindly.
- Immutable publication has no rollback. Correct defects with a new release and preserve the old evidence.

## Reviewers and Checkpoints

- Planning gate: initial review BLOCKED on REL-TAG-001, REL-ARTIFACT-002, REL-DOC-003, and REL-REVIEW-004; narrowed recheck marked all four fixed-in-plan and returned APPROVE.
- Pre-tag documentation gate: initial review found DOC-V2-001 through DOC-V2-003. The security support table, actual v2 roadmap/current status, changelog package wording, and one residual obsolete `v1.2` label were corrected. Narrow recheck verified DOC-V2-001 and DOC-V2-003 fixed and identified only that final residual label; direct inspection after its removal plus passing `pnpm docs:check` closes DOC-V2-002.
- Final recovery review found CI-PIPE-011: the workflow checker treated pipefail as monotonic and parsed heredoc prose as shell commands. Its narrow recheck then proved that `if set +o pipefail; then :; fi` before the producer bypassed the generic event regex. The closure keeps the generic scan but makes the named performance step's exact three-command body authoritative, with an adversarial mutation for the recheck bypass; protected CI and native evidence remain open.
- Narrow D8 review found PERF-BASELINE-013: custom numeric subsets could silently skip the exact growth gate. The closure requires and cardinality-checks both canonical rows before budget evaluation, preserves pre-assertion JSON, and directly covers missing and duplicate rows.
- Database review found WIN-FSYNC-001: the synchronous Markdown migration and transaction fsync callers still opened ordinary files read-only on Windows. The numeric policy/callers, direct and real-operation regressions, complete fsync inventory, and bounded pre-packaged native CI step close it. Narrow recheck confirmed both seams use Windows `O_RDWR` and POSIX `O_RDONLY | O_NOFOLLOW` without create/truncate, all 25 production fsync sites remain accounted for, focused tests passed 3 files/6 tests, workflow invariants passed 25 tests, and no material database issue remains. PR run `30192981126` also passed this step before its distinct early-EOF failure. The protected native Windows run remains a release evidence gate.
- Pre-publication test/CI gate: one integrated internal `reviewer` evaluates the first native tag run, the fresh dispatch run, exact staged bytes, manual platform matrix, and publication evidence before `production-release` confirmation. This is a later specialist evidence checkpoint, not GitHub Environment human approval or a stacked review of the same unfinished delta.
- Final authority gate: after the named documentation and test/CI findings are closed, only `g0dxn4` confirms the protected `production-release` Environment. This intentional solo-maintainer confirmation is not independent review.

Finding ledger:

| ID                | Status                | Finding                                                                                                                                                                    | Resolution                                                                                                                                                                                                                                                                                                                              |
| ----------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REL-SEMVER-001    | fixed-in-plan         | Proposed `v1.1.0` conflicts with explicit breaking contracts                                                                                                               | Release as `v2.0.0` and lead with migration guidance                                                                                                                                                                                                                                                                                    |
| REL-AUTH-002      | fixed                 | Required Environments, tag rules, immutable releases, and activation variables were absent                                                                                 | Created three Environment policies; enabled immutable releases; created split rulesets 19737250/19737251; set reviewed production variables                                                                                                                                                                                             |
| REL-KEY-003       | accepted-bounded-risk | Updater key exists only as unrecoverable repository secrets                                                                                                                | Preserve continuity for v2 in the fixed post-build signer job under its Environment/ref and dependency isolation; verify signatures; create custody/rotation follow-up                                                                                                                                                                  |
| REL-NATIVE-004    | open                  | The complete five-row target-native matrix has not passed                                                                                                                  | Runs through `v2.0.4` establish Linux/macOS and progressively deeper Windows evidence; a fresh complete `v2.0.5` matrix remains a publication gate                                                                                                                                                                                      |
| REL-SIGN-005      | accepted-policy       | Apple/Windows OS signing credentials are unavailable                                                                                                                       | Publish explicit UNSIGNED channels; retain updater signatures/checksums/attestations                                                                                                                                                                                                                                                    |
| REL-TAG-001       | fixed                 | One ruleset cannot both restrict creation without bypass and permit the maintainer to create the tag                                                                       | Ruleset 19737250 allows the sole `OrganizationAdmin` to create; 19737251 blocks update/deletion with no bypass                                                                                                                                                                                                                          |
| REL-ARTIFACT-002  | fixed-in-plan         | Dispatch replaces the manually tested tag-run draft                                                                                                                        | Repeat manual platform tests on exact dispatch-run staged asset IDs/hashes                                                                                                                                                                                                                                                              |
| REL-DOC-003       | fixed-in-plan         | Immutable tag docs would permanently call v2 a candidate                                                                                                                   | Use live-authority conditional wording truthful before and after publication                                                                                                                                                                                                                                                            |
| REL-REVIEW-004    | fixed-in-plan         | Required docs and test/CI specialist gates were unspecified                                                                                                                | Add a pre-tag docs audit and later dispatch/native evidence review; these remain internal specialist gates, not GitHub Environment approval                                                                                                                                                                                             |
| REL-SOLO-006      | fixed                 | An artificial independent-approval blocker did not match the maintainer-authorized solo project                                                                            | Signing/staging have no required human reviewer; only `g0dxn4` confirms production after dispatch-run evidence; add an independent co-maintainer later when confirmed active                                                                                                                                                            |
| DOC-V2-001        | fixed                 | Security policy supported only 1.x while source authorities were 2.0.0                                                                                                     | Support 2.x and define the bounded v1 critical-security migration window through 2026-10-25                                                                                                                                                                                                                                             |
| DOC-V2-002        | fixed                 | Roadmap presented obsolete v1.2/v1.5 and future-mobile v2 labels                                                                                                           | Record actual v2 scope, make future milestones unversioned, update current status, and remove the residual plugin-idea v1.2 label                                                                                                                                                                                                       |
| DOC-V2-003        | fixed                 | v2 changelog claimed Setup currently listed v1 packages                                                                                                                    | Describe the publication-safe v2 workflow matrix and v1.0.19 upgrade baseline                                                                                                                                                                                                                                                           |
| TEST-VERSION-001  | fixed                 | AppImage finalization fixtures failed current manifest compatibility before reaching their intended assertions                                                             | Derive the fixture app version from package metadata; focused and complete reruns pass                                                                                                                                                                                                                                                  |
| REL-RUNNER-007    | fixed-locally         | Ubuntu 22.04/p7zip 16.02 deterministically rejects the bounded synthetic `.exe` verifier fixture                                                                           | Release verification is pinned to Ubuntu 24.04/modern 7-Zip and the exact runner is mutation-tested; actual release-workflow evidence remains pending                                                                                                                                                                                   |
| CI-PIPE-008       | fixed                 | Markdown performance producer failure was masked by `tee` and the slow runner exceeded the declared budget                                                                 | Canonical performance is pinned to Ubuntu 24.04, pipefail precedes the measurement pipeline, both invariants are mutation-tested, and protected run `30183597345` passed the honest producer                                                                                                                                            |
| TEST-TIMEOUT-009  | fixed-locally         | Two fsync-heavy durability tests exceeded implicit 5-second bounds on the slow release runner without domain assertion failure                                             | Only those two tests have explicit 30-second bounds; focused and complete local suites pass with the global timeout unchanged                                                                                                                                                                                                           |
| REL-VERSION-010   | fixed                 | Immutable failed tags cannot receive required source fixes or releasable artifacts                                                                                         | Preserve `v2.0.0` through `v2.0.4` as tagged/not-published historical evidence without releases; prepare only a fresh `v2.0.5` fix-forward                                                                                                                                                                                              |
| CI-PIPE-011       | fixed                 | Pipefail state/heredoc parsing was unsound, and narrow recheck bypassed the generic event regex with `if set +o pipefail; then :; fi` before the producer                  | Retain ordered generic scanning for future pipelines, but fail closed unless the privileged named performance step has exactly the reviewed consecutive enable, directory creation, and producer pipeline commands; adversarial exact-structure and generic heredoc/opening-line mutations pass, and protected run `30183597345` passed |
| PERF-BASELINE-012 | fixed                 | The inherited 1000 ms claim was not a real CI baseline: fail-closed Ubuntu 24.04 failed twice and 37 historical artifacts had median 1199.1/P95 1345.6/max 1354.1 ms       | Typed policy and boundary tests enforce 1500 ms with five samples and a <4.0 exact 15k/5k growth bound; complete JSON precedes assertions, all structural/read/journal/history gates remain, and protected run `30183597345` passed the exact policy                                                                                    |
| PERF-BASELINE-013 | fixed                 | Numeric custom-size measurement runs could omit or duplicate a canonical row and exit successfully while reporting the exact-growth budget                                 | Require exactly one 5,000 row and one 15,000 row before budget evaluation, report observed cardinalities precisely, preserve complete pre-assertion JSON, and test missing/duplicate rows for each canonical size                                                                                                                       |
| REL-MATRIX-014    | fixed                 | The CLI smoke passed a bare slash-containing tarball spec that npm interpreted as a GitHub shorthand                                                                       | `v2.0.2` and `v2.0.3` native runs passed exact local CLI packaging/install smoke; retain mutation coverage for `./release-output/junban-cli.tgz`                                                                                                                                                                                        |
| REL-MATRIX-015    | fixed                 | Target-native Rust 1.93.0 setup omitted `rustfmt` and `clippy`, so native Cargo gates could not run                                                                        | Install and machine-check exactly `rustfmt, clippy`; subsequent Linux/macOS rows passed the full build and Windows setup passed before the earlier staged-runtime boundary                                                                                                                                                              |
| REL-MATRIX-016    | fixed                 | Windows-emulated `0666` mode bits caused otherwise valid desktop-server artifacts to reject                                                                                | Both `v2.0.3` Windows rows passed canonical artifact preparation/verification; retain POSIX actual-mode/world-write enforcement and cross-platform file/type/hash/native compatibility checks                                                                                                                                           |
| REL-MATRIX-017    | fixed                 | `v2.0.2` Windows smoke retained a stale local verifier with an unconditional physical mode comparison after builder policy became platform-aware                           | Both `v2.0.3` Windows rows passed the shared verifier and reached server startup; retain direct platform semantic tests and the source regression against a duplicate verifier                                                                                                                                                          |
| REL-MATRIX-018    | PR-proven             | Windows Node returns `EPERM` for read-only directory `fsync`, blocking migration restore and live-lease startup                                                            | Shared pure policy skips only Windows directory sync; protected run `30198018901` passed native startup, unified runtime, and packaged-runtime evidence                                                                                                                                                                                 |
| REL-MATRIX-019    | PR-proven             | Windows `FlushFileBuffers` rejects read-only ordinary file handles used by later desktop recovery/authority syncs                                                          | Shared policy selects `r+` only on Windows and `r` on POSIX while retaining file sync; protected run `30198018901` passed native staged, unified, recovery, and all 72 packaged-runtime tests                                                                                                                                           |
| REL-MATRIX-020    | PR-proven             | Startup protocol errors hid safe errno/syscall evidence, and ordinary CI did not exercise a packaged Windows server before immutable tags                                  | Bounded diagnostic/protocol regressions and the app-`15368` protected context are bound; run `30198018901` passed that context on implementation SHA `1df18455`                                                                                                                                                                         |
| REL-NATIVE-021    | merged-proven         | Windows pre-admission EOF raced the one-turn yield: run `30193916386` exited `0` after strict `ready`, database creation, and listener closure                             | Explicit wire-v2 admission precedes every owner/storage/recovery/bootstrap/listener effect; run `30198018901` passed native early-EOF, staged, unified, and packaged-runtime evidence; final head run `30200048424` and merged-SHA run `30200469721` passed all seven checks                                                              |
| D15-ARCH-001      | fixed                 | Admission settlement depended on whether the current data chunk ended exactly at the admit newline, so later bytes could retroactively deny startup authority              | The first complete exact admit line resolves true inside line consumption across every byte partition; all later controls are post-admission, and staged smoke no longer makes zero-effect claims for admit-plus-shutdown or duplicate admission                                                                                        |
| D15-DATA-001      | fixed                 | Reusing the wire-version bump for durable storage/recovery marker validation would reject existing AppData and interrupted recovery                                        | Wire protocol `2` is decoupled from separately named durable marker protocol `1`; literal protocol-1 packaged/shared authority and pending completion/rollback fixtures pass without marker rewrite or wire-v1 control shim                                                                                                             |
| REL-NATIVE-022    | PR-proven             | Windows run `30196715842` passed listener closure after abrupt parent exit but unified acceptance incorrectly waited for best-effort `owner.lock` diagnostic removal       | Run `30198018901` passed authoritative-guard relaunch/clean-stop, native unified, and packaged-runtime acceptance; stale plain diagnostics remain reclaimed only on guarded acquisition                                                                                                                                                 |
| REL-NATIVE-023    | PR-proven             | Run `30197052995` retained its first Windows native staged-smoke pass but the full job failed when Node's historical sql.js fixture passed URL `.pathname` to `locateFile` | Run `30198018901` passed native unified and packaged-runtime acceptance with `fileURLToPath(new URL(...))` and its source/Windows-conversion regression                                                                                                                                                                                 |
| REL-NATIVE-024    | PR-proven             | Run `30197688820` passed native unified acceptance but packaged-runtime stopped at CRLF-sensitive renderer slicing and a POSIX-only `SIGTERM` assertion                    | Source newlines and platform-exact exit authority are covered; run `30198018901` passed all 72 native Windows packaged-runtime tests                                                                                                                                                                                                    |
| CI-COV-025        | merged-proven         | Merged run `30198820591` passed all 4,789 coverage tests but failed on two late project-view dynamic imports after jsdom teardown                                          | Exactly the two project-route recovery tests await `vi.dynamicImportSettled()`; production lazy loading and unhandled-error enforcement remain unchanged; implementation run `30199619669`, final PR-head run `30200048424`, and merged-SHA run `30200469721` passed all seven checks                                                      |
| WIN-FSYNC-001     | PR-proven             | Markdown transaction commit/rollback and Markdown-to-SQLite migration retained Windows read-only ordinary-file fsync opens                                                 | Shared numeric policy uses Windows `O_RDWR` without create/truncate and POSIX `O_RDONLY` plus `O_NOFOLLOW`; run `30198018901` passed the named native WIN-FSYNC-001 gate and all downstream runtime suites                                                                                                                              |
| REL-RUST-026      | fixed-locally         | `v2.0.4` Windows Rust gates failed E0277 because raw Job `HANDLE` ownership made Tauri manager state non-`Send`/`Sync`; Windows also had an unused `File` warning          | Transfer the unique successful Job into `OwnedHandle`, cfg-gate `File`, and bind exact release Rust 1.93.0/tool/component/post-runtime format/check/Clippy `-D warnings`/test gates in permanent Windows CI; local Linux validation passes and protected Windows PR/merged-SHA evidence remains mandatory |
| PLAN-VERSION-021  | fixed-in-plan         | Current execution authority initially retained stale v2.0.3 commands and omitted the new Windows context from pre-tag acceptance                                           | Current title/purpose/progress/Phase 4/commands/acceptance target only v2.0.5; historical v2.0.4 evidence prohibits reuse; require all seven exact protected contexts, including the strengthened Windows Rust gate, on PR and merged SHA                                                                                                 |

## Outcomes & Retrospective

Pending. Record final preparation PR/SHA, tag object and peeled commit, tag-run and dispatch-run URLs, reviewers, candidate artifact ID/digest, asset inventory/checksums, platform evidence, publication response, immutable-state verification, stable-doc PR, and any follow-up issue IDs.
