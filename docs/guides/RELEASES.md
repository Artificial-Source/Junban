# Releases & Updates

This guide is the operator and user verification contract for Junban desktop and CLI releases.

## What Ships

A release advertises all of the following as one verified set:

- Linux AppImage, Debian, and RPM packages
- macOS Apple Silicon and Intel DMGs
- Windows x64 and ARM64 MSI and NSIS installers
- Tauri v2 updater payloads, detached Tauri updater signatures, and `latest.json`
- `junban-cli.tgz` (terminal client; bundles only first-party built-ins whose manifest declares exact `ai:tools`, currently timeblocking; plugin tools remain dynamic exact-call via `junban tool call`; MCP is not included—source checkout `pnpm mcp` only)
- `junban.spdx.json`, an SPDX dependency inventory generated from the pnpm and Cargo lockfiles
- `SHA256SUMS`, covering every other uploaded asset exactly once
- GitHub artifact attestations when the repository/plan is eligible

The packaged desktop app display name is `Junban`. With Tauri v2 `createUpdaterArtifacts: true`, Linux AppImage/DEB/RPM and Windows MSI/NSIS updater payloads are the installers themselves with adjacent `.sig` files. Only macOS creates `Junban.app.tar.gz` plus `.sig`; collection architecture-labels those two otherwise-colliding archives. The legacy `.AppImage.tar.gz`, `.deb.tar.gz`, `.rpm.tar.gz`, `.msi.zip`, and `.nsis.zip` forms are not accepted.

Tauri 2.11.5 detects the installed bundle and searches `{os}-{arch}-{bundle_type}` before `{os}-{arch}`. Therefore static `latest.json` binds `linux-x86_64-appimage`, `linux-x86_64-deb`, `linux-x86_64-rpm`, `windows-x86_64-msi`, `windows-x86_64-nsis`, `windows-aarch64-msi`, and `windows-aarch64-nsis` to their matching signed installers. macOS reports bundle type `app`, so `darwin-aarch64-app` and `darwin-x86_64-app` bind to their architecture-specific `.app.tar.gz` payloads. The corresponding macOS base keys are the only safe base fallbacks because they resolve to that same payload; ambiguous Linux and Windows base keys are deliberately absent.

Tauri update metadata remains at `releases/latest/download/latest.json`; updater signatures and the public key in `src-tauri/tauri.conf.json` remain mandatory regardless of OS code-signing status.

## Publication Is Not Triggered by a Tag Alone

The immutable annotated `v2.0.0` tag failed in run `30180314841` before any build, signing, assembly, staging, or publication job ran. The immutable annotated `v2.0.1` tag then passed release verification in run `30184760081` but failed CLI packaging and all five target-native desktop builds before signing, assembly, staging, or publication. Both produced zero Actions artifacts and no draft, GitHub Release, or packages. The immutable `v2.0.2` tag run `30186830760` passed release verification, CLI packaging, Linux x64, macOS Intel, and macOS ARM64, but both Windows rows failed before Rust/package gates. It produced four internal partial Actions artifacts only—`cli-package`, `unsigned-desktop-linux-x86_64`, `unsigned-desktop-macos-x86_64`, and `unsigned-desktop-macos-aarch64`—and no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata. The immutable `v2.0.3` tag run `30189054552` again retained exactly those four internal artifacts after both Windows rows passed artifact verification but returned protocol `STARTUP_FAILED` during SQLite startup; unified/packaged runtime, Rust, Tauri package, signing, assembly, staging, and publication did not run for those rows. It likewise produced no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata.

The immutable annotated `v2.0.4` tag object `d171d9c147e431a0a70d1d7e0d8ea914521665f0` peels to developer commit `8c19f24a88814188bb4f5fd5f3c8edfa645e10cb`. Run `30200946520` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows failed at `Run target-native Rust gates`: `cargo check` E0277 traced `PlatformContainment`'s raw `windows_sys` `HANDLE` through Tauri state to non-`Send`/`Sync` manager state and the monitor thread; the Windows-only unused `std::fs::File` import would also fail warning-denying Clippy. Signing, assembly, staging, and publication were skipped. The only retained internal partial Actions artifacts are IDs `8631754130`, `8631932003`, `8631876018`, and `8631821389` (CLI and unsigned Linux/macOS inputs); they are non-reusable. There is no GitHub Release, draft, public package, signed asset, checksum, SBOM, attestation, or updater metadata.

The immutable annotated `v2.0.5` tag object `ec97d267fe34b83dc29ea3578fb3cd10626555be` peels to developer commit `7e52091eee6d170a842b4304f1bf75294f0ce618`. Run `30207536438` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows passed target-native artifact preparation and verification, staged/unified/packaged runtime, and Rust format/debug-check/Clippy/test gates, then failed in release bundling before the first artifact checksum when the release-profile build script exited `0xc00000fd` (`STATUS_STACK_OVERFLOW`). Signing, assembly, staging, and publication were skipped. The only retained artifacts are IDs `8633666416` (CLI), `8633887257` (Linux x64), `8633812783` (macOS x64), and `8633746094` (macOS ARM64); they are internal, partial, and non-reusable. There is no GitHub Release, draft, public package, updater signature, checksum, SBOM, attestation, or updater metadata. Never rerun, move, delete, reuse, attach a release to, or publish artifacts from any failed tag.

`v2.0.6` is immutable tagged/not-published history, not a candidate. Its annotated tag object `e89842383155394ef1423251013fd5cf79a4102c` peels to `82ca00a581f7f14a525945a3eaba258b5e96fb30`. Run `30211621310` passed Verify Release Candidate, CLI Package, and all five unsigned native build rows. Linux signed its three updater payloads, then Minisign rejected the repository secret's `4BCBFC45BE98E7FE` key because tagged source embedded `A7747AF2BFB68D56`; both macOS rows signed then failed because Bash 3.2 lacks `mapfile`; both Windows rows failed before signing because GNU tar treated the Minisign ZIP drive-letter path as remote. Signing outputs were ephemeral, assembly/staging/publication were skipped, and no signed artifact upload, draft, release, package, updater signature, checksum, SBOM, attestation, or updater metadata exists. The six internal artifacts `8634789277`, `8634995565`, `8634986927`, `8634855938`, `8634968094`, and `8634984513` are non-reusable and must never be published.

`v2.0.7` is immutable tagged/not-published history, not a candidate. Its annotated tag object `bd2577f267997957783e62e8f6c6eef431822785` peels to developer SHA `6920ac83e9472768d45a9c02fd77a1da3fa02c4e`. Tag run `30230788946` passed release verification, CLI packaging, and all five complete target-native unsigned desktop rows. Linux x64 and macOS ARM64 generated and cryptographically verified every expected updater signature against the restored tagged `4BCB` public authority. macOS Intel generated its updater signature, then failed independent verification because the official `minisign-0.12-macos.zip` contains only a Mach-O ARM64 executable (`Bad CPU type in executable`). Both Windows rows failed earlier while extracting the pinned Tauri CLI/native `.tgz` packages because GNU tar treated drive-letter archive paths as remote hosts; the v2.0.7 literal-path PowerShell Minisign ZIP correction was never reached. Assembly, staging, and publication were skipped. No draft or GitHub Release exists. The eight internal artifacts `8640243900`, `8640347455`, `8640446806`, `8640467169`, `8640480938`, `8640509246`, `8640515696`, and `8640516100` are non-reusable and must never be published.

`v2.0.8` is the immutable public v2 release and remains current package authority. It retains the restored exact historical `4BCBFC45BE98E7FE` Tauri updater public authority and the existing private secret without exposing or rotating it. Signer verification uses one official checksum-pinned Minisign 0.12 WASM asset under the already-pinned Node runtime with WASI, one disposable public-input staging preopen, and exact exit propagation on every host. A nonempty Bash-3.2-compatible tar command array starts as `(tar)` on every signer row and becomes `(tar --force-local)` only on Windows for both checksum-pinned Tauri signer `.tgz` extractions. This avoids Windows drive-letter remote parsing and old-Bash empty-array `nounset` failures while keeping the unsupported GNU-only option away from macOS `bsdtar`. Exact workflow/source mutation checks retain final-byte cryptographic verification against the tagged public key, wrong-key rejection, expected signature counts, path confinement, and signer no-checkout/no-install/no-build boundaries. Plugin API remains `2.0.0`, desktop wire remains protocol `2`, and durable storage/recovery markers remain protocol `1`. Fresh release run `30257681092` produced stage output release ID `360367378` with the verified 24-asset candidate set and completed immutable publication through the protected exact-byte/provenance gate.

`v2.1.0` is immutable tagged/not-published history, not a package baseline and not a candidate for reuse. Its annotated tag object `9cd5fb002b5ca96a6e6a59c517ca38162382d2ef` peels to developer SHA `c2582235a0032bbf4e4c2f851a3006c290b9d585`. Tag run `30319396571` passed Verify, CLI, all five unsigned native rows, all five signer jobs, and Assemble/Inventory/Checksum/Attest. `Stage Verified Draft Release` called `createRelease`, received numeric draft ID `360793559`, then immediately paginated exact-tag `listReleases` and observed zero matches. The same zero-asset private draft became list-visible afterward (`draft: true`, `published_at: null`) and was deleted by exact ID after evidence capture so it could not be published accidentally. The twelve retained Actions artifacts are non-reusable. Do not move, delete, recreate, reuse, attach a release to, or publish from tag `v2.1.0`. `releases/latest` still resolves to immutable v2.0.8. Root recovery lives in `goals/release-pipeline-root/execplan.md`.

`v2.1.1` is immutable tagged/not-published failed history, not a package baseline and not a candidate for reuse. Tag run `30331167326` passed controller preflight, source verification, CLI packaging, Windows x64, Windows ARM64, and macOS ARM64. Linux x64 job `90189234731` then failed because the abrupt-parent relaunch observed `OWNER_ACTIVE`: listener closure had completed while the exact sidecar process was still disposing its runtime and holding the SQLite owner guard. macOS Intel job `90189234729` built `Junban.app`, then Tauri CLI 2.11.2's opaque generated `bundle_dmg.sh` failed after about 32 seconds and left `diskimages-help` during its hidden attach/resize/detach choreography. Signing, assembly, staging, and publication were skipped. The retained CLI (`8677750923`), macOS ARM64 (`8677953210`), Windows x64 (`8678055540`), and Windows ARM64 (`8678085440`) Actions artifacts are partial, internal, and non-reusable. No `v2.1.1` GitHub Release or draft exists. Immutable v2.0.8 remains the current public package and updater authority.

**v1.0.19-to-v2 requires manual replacement installation.** Public v1.0.19 signatures verify with the historical `4BCB` public key, but tags v1.0.11 through v1.0.19 embed unavailable `A774` updater authority. Do not claim an in-app updater bridge. Users must download the appropriate v2 package, replace the existing install manually, and verify a [Complete backup](../backend/COMPLETE_BACKUP.md) and retained data before and after replacement. Tauri updater signing is mandatory for v2/future updates and is separate from intentionally unavailable Apple Developer ID/notarization and Windows Authenticode signing.

Before a `v2.0.8` tag, ordinary CI includes the permanent exact context `Windows Native Desktop Runtime Smoke` on `windows-2025` x64. It installs the release-pinned Rust 1.93.0 `x86_64-pc-windows-msvc` target with `rustfmt` and `clippy`, plus Node 22.22.2 and frozen pnpm dependencies. It runs the frontend build, then a named five-minute `Windows Markdown Storage Durability (WIN-FSYNC-001)` step. That step executes the exact focused policy/caller suite plus real Markdown commit/rollback and Markdown-to-SQLite migration operations before target-specific desktop-server preparation and manifest verification, staged desktop-server smoke, unified-runtime, and packaged-runtime gates; then it runs exact Rust format, locked debug check, locked release-profile check, Clippy with `-D warnings`, and test commands. Workflow invariants and mutations pin the setup and full order. During v2.0.8 recovery, branch protection required this seventh GitHub Actions context alongside the six existing contexts, and all seven passed before publication. As of the post-release maintainer-policy change on 2026-07-27, `developer` has no required status checks: the workflows still run and report on pull requests and pushes, but the owner decides merge readiness. Pull-request-only changes, conversation resolution, and force-push/deletion prohibitions remain enabled.

After the v2.1.1 Linux failure, ordinary CI also includes a secretless `Linux Native Desktop Runtime Smoke` on `ubuntu-24.04`. It builds and prepares the exact `x86_64-unknown-linux-gnu` desktop-server artifact, verifies its target-native manifest, and runs the staged desktop-server, unified-runtime, and packaged-runtime gates. The abrupt-parent scenario separately proves listener closure, then joins the exact controller-reported sidecar PID before relaunching against the same private data root; it never treats owner-marker disappearance as lock authority.

The separate ordinary, secretless `macOS Intel DMG Smoke` workflow runs on developer pushes, pull requests, and manual dispatches on `macos-15-intel`. Without installing pnpm dependencies, it creates a minimal valid `Junban.app`, invokes the real Node 22 DMG assembler and `/usr/bin/hdiutil`, verifies the image, mounts it read-only and non-browsing at a workflow-owned mountpoint, requires exactly the app plus `Applications -> /Applications`, detaches it, and removes its private work root. This proves the explicit Intel DMG path before any tag-based release run.

The release workflow deliberately separates authority:

1. `Controller Preflight Gate` runs first. The release workflow calls reusable `.github/workflows/release-controller-preflight.yml` with caller permissions exactly `contents: write`. The called job also grants exactly `contents: write`, uses protected `release-staging`, and has no checkout. It creates one private zero-asset draft under a run-unique non-SemVer identity (`junban-controller-preflight-<repositoryId>-<runId>-<runAttempt>`), retains only the positive numeric `createRelease` response ID as cleanup authority, validates that object with `getRelease(release_id)`, waits through the same fixed bounded zero-only exact-tag list visibility window used by staging (15 attempts × 2 seconds; contradictions fail immediately), then deletes only that validated draft and proves exact-tag absence plus synthetic git-ref absence. It never publishes and never creates/moves/deletes a git ref. If create-response authority is lost, marker/tag match is diagnostic only: delete nothing and fail closed for owner containment. `verify-release` needs this job, so no verify/CLI/native/sign/assembly/stage/publish work starts when preflight fails.
2. A `vX.Y.Z` tag on `developer` first runs lightweight `verify-release` metadata, exact-tag, branding, and immutable-commit validation. After that gate, full secretless `verify-source`, CLI packaging, and all target-native unsigned desktop jobs run in parallel. `verify-source` owns the frozen dependency install, Playwright browser install, complete `pnpm check:ci`, and Rust audit. Each target-native desktop job independently checks out the immutable commit and completes `pnpm install`, the explicit frontend build, target-native Node 22/`better-sqlite3` desktop-server preparation and manifest verification, staged desktop-server smoke, the unified desktop-runtime and packaged-runtime harnesses, target-native Rust format/debug-check/release-check/clippy/test gates, and Tauri unsigned bundling with `--no-sign`. The native matrix is Linux x64 (`ubuntu-24.04`, `x86_64-unknown-linux-gnu`), macOS Intel (`macos-15-intel`, `x86_64-apple-darwin`), macOS ARM64 (`macos-15`, `aarch64-apple-darwin`), Windows x64 (`windows-2025`, `x86_64-pc-windows-msvc`), and Windows ARM64 preview (`windows-11-arm`, `aarch64-pc-windows-msvc`). Release Tauri hooks stay disabled; the reviewed workflow runs preparation and verification explicitly before invoking Tauri. macOS rows ask Tauri only for `--bundles app`; `createUpdaterArtifacts: true` still creates the updater app archive. The workflow then copies the exact real `Junban.app` with `/usr/bin/ditto`, adds `Applications -> /Applications`, and invokes one visible `/usr/bin/hdiutil create -volname Junban -srcfolder ... -ov -format UDZO` command to produce the existing architecture-specific DMG path before final package-resource verification and collection. On Linux, linuxdeploy may rewrite ELF resources while assembling the AppDir, so the workflow restores the already verified desktop-server artifact into the completed AppDir, repacks it with the original AppImage runtime, and exact-verifies the final AppImage before collection. These jobs collect only exact bundle outputs, extract the non-secret updater public key directly from that tagged commit's `src-tauri/tauri.conf.json`, and include it in `UNSIGNED_SHA256SUMS` before uploading immutable same-run Actions artifacts. The CLI build also remains secretless.
3. Only after both full `verify-source` and every unsigned build complete do desktop signing jobs enter `release-signing`; this Environment has no required human reviewer. They do not check out repository code, install dependencies, invoke package lifecycle scripts, run Vite/Cargo, or invoke Tauri build/bundle. Its custom deployment policy admits only `branch:developer` and `tag:v*`; the fixed post-build signer jobs download the platform's immutable artifact with digest mismatch configured to fail, verify every file and the carried public key against `UNSIGNED_SHA256SUMS`, independently fetch the Tauri 2.11.2 signer and Minisign 0.12 verifier with reviewed SHA-512 integrity pins, and expose signing values only to fixed platform signer commands. Windows Authenticode and Apple signing/notarization finish before the pinned Tauri signer generates detached updater signatures over the final payload bytes. In a subsequent secret-free step, the pinned verifier confirms every signature against the exact carried tagged public key and confirms the same signature fails with a fixed wrong key. A mismatch therefore fails before upload. The non-secret key carrier and verifier are then removed. These jobs have only `contents: read` and cannot publish.
4. `Assemble, Inventory, Checksum & Attest` merges the signed artifacts, generates the SPDX SBOM and updater metadata, validates signatures/presence, writes deterministic `SHA256SUMS`, requests GitHub provenance attestations, and uploads one immutable Actions artifact. Its numeric artifact ID and digest are passed to later jobs.
5. `Stage Verified Draft Release` enters the secretless `release-staging` Environment automatically after the upstream candidate gates; it has no required human reviewer. Its custom deployment policy admits only `branch:developer` and `tag:v*`, and it is a write-token job with `contents: write` (plus `actions: read` for artifact binding). It has no source checkout. Fixed workflow-inline tooling queries the Actions API to bind the exact artifact ID, digest, name, and workflow run; validates the complete flat candidate and checksum coverage; enumerates releases and rejects duplicate exact-tag drafts before mutation; creates or updates exactly one draft; retains a safe positive numeric release ID; confirms that exact object with `getRelease(release_id)`; then uses bounded exact-tag list visibility that retries only while the count is zero (15 attempts × 2 seconds) and fails immediately on duplicates, wrong ID/tag, published/non-draft state, or malformed authority; only after that confirmation deletes existing assets and uploads, re-lists, re-downloads, and byte-compares every asset only through that numeric release ID; and returns the ID for protected publication without tag-resolved upload/download, `getReleaseByTag`, generic Octokit retry, or executing tagged repository code.
6. A tag-triggered run stops there. It cannot publish. Signing and staging automatically construct and verify a mutable draft; neither can authorize publication.
7. A maintainer reviews the tag-run draft, manually starts `Release` with `workflow_dispatch` and the existing tag, and preflight/signing/staging repeat automatically for that fresh run. Only after the exact dispatch-run artifact and manual evidence are available does `production-release` pause for maintainer `g0dxn4` to confirm publication. This is an intentional solo-maintainer confirmation, not independent review. The draft job re-resolves and peels the GitHub tag immediately before any draft mutation. The protected publication job has no checkout and exactly one step. That step checks both activation variables, binds and downloads the same-run candidate by artifact ID/digest, downloads each remote draft asset by numeric asset ID, compares every byte, verifies provenance against those downloaded remote bytes, and snapshots every remote asset ID, name, size, and `updated_at` value with its API ETag. Its final operations conditionally re-fetch every asset, the complete asset list, and the draft with `If-None-Match`, re-resolve the protected tag, and then change `draft` to `false`. Any missing ETag or post-verification metadata/ETag change fails closed.

A collaborator who can edit a draft can replace a binary and `SHA256SUMS` together, so mutable checksum self-consistency is not the publication trust boundary. The immutable same-run Actions artifact, exact byte comparison, provenance verification, manual dispatch, protected `g0dxn4` publication confirmation, and external access restrictions are all required.

Do not use `pnpm release:tag` as an assumption of publication. It only creates/pushes the tag; publication requires the separate dispatch and `g0dxn4` confirmation.

## Controller Preflight Rehearsal

Before preparing another immutable SemVer tag, rehearse the write-controller on exact merged `developer` without publishing packages or creating a release version:

```bash
GH_PAGER=cat gh workflow run release-controller-preflight.yml --ref developer
```

Capture the run immediately and require its `head_sha` to equal the intended merged developer commit; do not infer identity from "latest run" alone. A successful rehearsal:

- enters protected `release-staging` with job-local exactly `contents: write` and no checkout;
- refuses any pre-existing exact-tag release for its run-unique non-SemVer identity;
- creates exactly one private zero-asset draft with an explicit run marker;
- retains only the positive numeric create-response ID, validates it with `getRelease`, and applies the same bounded zero-only list visibility window as staging;
- deletes only that validated draft, proves exact-tag absence, and proves the synthetic git ref remained absent before and after;
- never sets `draft: false` and never creates/moves/deletes a git ref.

If cleanup cannot prove retained create-response ownership, the job fails closed and leaves residue for owner containment rather than deleting by marker/tag guesswork. The same workflow is the reusable preflight gate called at the start of every `release.yml` run, so rehearsal and live release authority cannot drift. Static checks in `scripts/check-workflow-pins.mjs` and adversarial tests in `tests/scripts/workflow-invariants.test.ts` freeze caller/callee permissions, dependency order, bounded constants, ID-only cleanup, and no-publish/no-ref-mutation contracts.

Never dispatch `release.yml` or create a SemVer tag solely to test controller visibility. Never rerun or publish abandoned tags such as `v2.1.0`.

## Required GitHub Environment Protection

Workflow YAML can silently create an unprotected Environment. Before adding signing secrets or enabling public releases, an administrator must create and protect **all three** Environments under **Settings -> Environments**.

### `release-signing`

1. Create an Environment named exactly `release-signing`.
2. Configure no required human reviewer. The signer runs automatically only after its upstream immutable-artifact gates complete.
3. Disable administrator bypass where the repository plan exposes that control.
4. Use **Selected branches and tags** and allow only `branch:developer` plus `tag:v*`. Tag-push runs deploy from `v*`; manual dispatch runs deploy from the protected workflow ref (`developer`) while the workflow separately resolves and validates the immutable tag input.
5. The general policy for future release-signing keys is **Environment custody**: place `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and every enabled `APPLE_*` / `WINDOWS_*` signing value listed below in `release-signing` Environment secrets, not repository or organization secrets, and remove superseded broader-scope copies.
6. **Narrow v2.0.8 continuity exception:** the existing repository-scoped Tauri updater key pair may remain for v2.0.8 because GitHub cannot reveal or move secret values and no recoverable copy exists. It is referenced only by the fixed post-build signer step; every resulting signature must verify against the exact public key checksum-carried from the immutable tagged source. Do not print, copy through ad hoc automation, or expose the values to any other step. Track custody and continuity-safe rotation in [issue #148](https://github.com/Artificial-Source/Junban/issues/148). This exception does not weaken Environment custody for future keys.
7. Keep the non-secret channel flags `APPLE_SIGNING_ENABLED` and `WINDOWS_SIGNING_ENABLED` as repository variables. For v2.0.8 both remain exactly `false`; do not enable either until its complete Environment secret set and verification path have been tested.

All five **signing** matrix jobs reference this Environment, including Linux because updater signing is mandatory there. The preceding unsigned build matrix does not reference the Environment or any signing value. The isolation comes from the fixed post-build signer job, its Environment/ref policy, and the no-checkout/no-dependency-build design—not from a human approval or from withholding the documented repository-scoped continuity exception. Missing or weakened signer-job, Environment/ref, or dependency isolation is a release blocker.

### `release-staging`

1. Create an Environment named exactly `release-staging` with no secrets.
2. Configure no required human reviewer; controller preflight and staging begin automatically after their upstream gates. Disable administrator bypass where available.
3. Use **Selected branches and tags** and allow only `branch:developer` plus `tag:v*`, for the same tag-push/manual-dispatch ref behavior described above.
4. The short-lived `contents: write` token is used only by the fixed no-checkout controller preflight job and the fixed no-checkout draft staging job. Staging still binds and verifies the candidate artifact ID/digest, attestations, and signing status before any release-asset mutation.

### `production-release`

1. Create an Environment named exactly `production-release`.
2. Require only maintainer `g0dxn4`; set **Prevent self-review** to false and disable administrator bypass where available. This is the deliberate solo-maintainer final publication confirmation after inspection/testing of the dispatch-run draft, not independent review.
3. Use **Selected branches and tags** and allow only `branch:developer`, the ref from which the maintainer manually dispatches this workflow. The input tag is independently constrained to `vX.Y.Z`, checked to be in `origin/developer`, and resolved to a commit SHA.
4. Do not store signing credentials in this Environment. The publication job receives only short-lived `contents: write` and `attestations: read` permissions.
5. Add Environment configuration variables `IMMUTABLE_RELEASES_ENABLED=true` and `RELEASE_ACCESS_REVIEWED=true` only after completing and recording the activation checks below. The workflow reads GitHub's merged repository/Environment `vars` context, so repository variables of the same names also satisfy the technical guard, but Environment-level variables are preferred because their approval/configuration is owned with `production-release`.

Treat a missing or weakened configured policy as a release blocker: `release-signing` and `release-staging` must have their exact branch/tag policies and no required reviewers, while `production-release` must require only `g0dxn4` with self-review allowed and its exact branch policy. No independent co-maintainer is currently configured; add one as a required reviewer later when Junban has a confirmed active release maintainer. The additional `workflow_dispatch` condition ensures a pushed tag still cannot publish even if `production-release` protection is accidentally absent.

## Blocking GitHub Release Authorization and Immutability Activation

Both publication variables are fail-closed attestations to repository settings that workflow YAML cannot configure or fully inspect. Do not set them merely to make a run pass.

Before setting `IMMUTABLE_RELEASES_ENABLED=true`:

1. Under **Settings**, scroll to **Releases**, and select **Enable release immutability**. Organization owners may instead enforce immutable releases for this repository through the organization release policy. GitHub applies this only to releases published after activation; drafts remain mutable.
2. With an administrator token that has repository Administration read access, require HTTP `200` **and** a response body whose `enabled` field is exactly `true`:

   ```bash
   test "$(
     gh api \
       -H "X-GitHub-Api-Version: 2026-03-10" \
       repos/Artificial-Source/Junban/immutable-releases \
       --jq '.enabled'
   )" = true
   ```

   HTTP `200` with `{ "enabled": false }` is disabled and must block activation; a non-200 response also fails the check.

3. Confirm the two active `refs/tags/v*` rulesets described below separate authorized creation from no-bypass update/deletion immutability.

Before setting `RELEASE_ACCESS_REVIEWED=true`, export/review direct collaborators, outside collaborators, teams, base permissions, deploy keys/apps, and automation credentials that can write repository contents. Choose and document one of these authorization models:

- Restrict repository **Write/Maintain/Admin** access to trusted release maintainers. GitHub's built-in Write role can create and edit releases, so ordinary contributors who do not release must use Triage/Read plus pull requests.
- On GitHub Enterprise Cloud, assign non-release writers a custom repository role based on a role that does **not** already include create/edit release authority, adding only their required non-release permissions; reserve release creation/editing for the release-maintainer role. A custom role cannot subtract a permission inherited from its base role, so do not base this role on built-in Write if Write includes release authority.
- Alternatively, publish from a dedicated release repository/identity whose write credentials and membership are limited to release maintainers. Treat the cross-repository credential as a signing-equivalent secret and protect it with the release Environment.

Then verify `production-release` requires only `g0dxn4`, **Prevent self-review** is false, administrator bypass is disabled where available, and its custom policy admits only `branch:developer`. Record the access-review date and maintainer confirmation outside the mutable draft (for example, in the release run/approval record), then set `RELEASE_ACCESS_REVIEWED=true`. This is a solo-maintainer confirmation, not independent review. Repeat this access review whenever membership, roles, apps, credentials, Environment protection, or organization base permissions change; clear the variable until the review is complete.

### External GitHub platform limitation

GitHub does not provide an atomic "verify these draft bytes and publish this exact draft" API. Users with built-in repository Write access can create/edit releases and can mutate draft assets. Immutable releases protect assets and the associated tag only **after** publication. The one-step publication code, ID/name/size/timestamp snapshots, ETags, final conditional reads, protected tags, and immediate `draft:false` call minimize and detect most interference, but they cannot eliminate the final platform TOCTOU between the last successful read and the unsupported conditional `PATCH`. Release access restriction (or a dedicated release repository/identity) is therefore a mandatory external control, not an optional defense-in-depth claim.

Activation verification for each real release:

1. Confirm both activation variables resolve to literal lowercase `true` in the `g0dxn4`-confirmed `production-release` job.
2. Confirm the publication job contains one step, no checkout, and logs successful candidate archive digest, remote byte/provenance verification, metadata snapshots, and final `304 Not Modified` conditional checks.
3. Confirm the release response reports `immutable: true` after publication, and verify a release-maintainer-controlled test cannot edit an asset or move/delete its associated `v*` tag. Do not test destructive operations against the production tag.
4. Re-run the immutable-release API check and access review periodically. A variable is an affirmation, not live proof of a setting.

## Mandatory `v*` Tag Protection

Maintain two active repository rulesets with the exact include pattern `refs/tags/v*`; one ruleset cannot safely express both authorized creation and no-bypass immutability:

1. The **creation-only** ruleset restricts tag creation and grants `OrganizationAdmin` its sole `always` bypass so an authorized organization owner can create a release tag. The current organization has one owner, `g0dxn4`; repeat the ownership/access review whenever that membership changes.
2. The independent **update/deletion** ruleset restricts tag updates and deletions and has **no bypass actors**. Release tags are immutable; creation authority must not confer authority to move or delete them.
3. Verify both rulesets are active and target only the intended `refs/tags/v*` namespace before creating the public release tag. Audit any proposed change as a release-authority change; never add a routine update/deletion bypass.

The workflow independently resolves and peels `refs/tags/<tag>` from GitHub immediately before draft mutation and again immediately before publication. A missing tag, a non-commit tag target, or any peeled commit that differs from the initially verified `tag_sha` fails closed. Both rulesets remain mandatory because workflow checks do not constrain other credentials or interfaces that can mutate refs.

## User Verification

Download the assets into one directory and verify checksums:

```bash
sha256sum --check SHA256SUMS
```

On macOS, use `shasum -a 256 -c SHA256SUMS` if GNU `sha256sum` is unavailable. `SHA256SUMS` is generated from byte content with C/bytewise filename ordering and the conventional two-space separator.

Verify GitHub provenance for an executable/package (replace the path as needed):

```bash
gh attestation verify Junban_*.AppImage \
  --repo Artificial-Source/Junban \
  --signer-workflow Artificial-Source/Junban/.github/workflows/release.yml
```

Repeat for the CLI tarball or platform installer being consumed. An attestation links bytes to a GitHub workflow and commit; it is not a claim that the software is vulnerability-free. The workflow is configured with `id-token: write` and `attestations: write` only in the assembly job and uses a commit-pinned attestation action.

GitHub artifact attestations are available for public repositories and for private/internal repositories only on eligible GitHub plans/configurations. The checked-in workflow configures the feature but is **not proof that an attestation exists** until a real release run succeeds and `gh attestation verify` passes. If the repository is private, confirm the organization plan permits attestations and enables Actions/OIDC before activation. The assembly job fails, rather than silently claiming provenance, when GitHub will not issue the attestation.

Inspect `junban.spdx.json` with any SPDX 2.x consumer. The release gate requires both npm and Cargo package URLs so the web/CLI and Rust desktop dependency surfaces cannot silently disappear from the inventory.

## OS Code-Signing Status and Activation

Tauri updater signing is separate from Authenticode and Apple Developer ID. `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are always required; general policy places them in `release-signing` Environment secrets, subject only to the documented v2.0.8 repository-secret continuity exception above. Updater payloads without matching, non-empty `.sig` files cannot be staged; `latest.json` must embed the exact selected signature contents. Presence is not treated as cryptographic proof: after final-byte signing, every base64-encoded Tauri signature is decoded and verified by the checksum-pinned host-neutral Minisign WASM verifier against the public key checksum-carried from the immutable tagged Tauri configuration. A wrong private key fails this gate before any signed artifact upload.

For v2.0.8, `APPLE_SIGNING_ENABLED=false` and `WINDOWS_SIGNING_ENABLED=false`; release notes therefore explicitly label Windows and macOS channels **UNSIGNED**. Users should expect SmartScreen or Gatekeeper warnings. Never describe those channels as OS-signed merely because mandatory updater signatures, checksums, SBOM, or attestations exist.

### Windows Authenticode

Create these `release-signing` Environment secrets:

- `WINDOWS_CERTIFICATE`: base64-encoded PFX bytes
- `WINDOWS_CERTIFICATE_PASSWORD`: PFX export password
- `WINDOWS_CERTIFICATE_THUMBPRINT`: expected certificate thumbprint without ambiguity
- `WINDOWS_TIMESTAMP_URL`: CA-provided RFC 3161/Authenticode timestamp URL

Then set repository variable `WINDOWS_SIGNING_ENABLED=true`. After unsigned Tauri bundling has completed, the signing job writes the PFX only to a temporary runner file and invokes the Windows SDK `SignTool` directly for the exact MSI and NSIS paths with SHA-256 and the configured timestamp service. It never imports the certificate into a persistent certificate store and deletes the temporary PFX in the same step. Only after Authenticode changes are complete does the pinned Tauri signer sign the final installer bytes. PowerShell then verifies both `Status == Valid` and the expected signer thumbprint before upload.

Activation test path:

1. Run a non-public release candidate from an existing test tag.
2. Confirm logs contain successful Tauri/SignTool signing.
3. Confirm the workflow Authenticode verification step passes for MSI and NSIS EXE.
4. On a clean Windows VM, run `Get-AuthenticodeSignature <installer>` and inspect the certificate chain/timestamp.
5. Only then advance the draft to maintainer publication confirmation.

### Apple Developer ID and Notarization

Create these `release-signing` Environment secrets:

- `APPLE_CERTIFICATE`: base64-encoded Developer ID Application `.p12`
- `APPLE_CERTIFICATE_PASSWORD`: `.p12` export password
- `APPLE_SIGNING_IDENTITY`: exact `Developer ID Application: ...` identity
- `APPLE_API_ISSUER`: App Store Connect API issuer UUID
- `APPLE_API_KEY`: App Store Connect API key ID
- `APPLE_API_PRIVATE_KEY`: full downloaded `AuthKey_<KEY>.p8` content

Then set repository variable `APPLE_SIGNING_ENABLED=true`. Before credentials are exposed, the signing job validates and expands only the checksum-bound `Junban.app` archive. A single constrained native-tool step creates a temporary keychain, imports the certificate, signs the prebuilt app, submits it for notarization, staples it, recreates the updater `.app.tar.gz` from that signed/stapled app, assembles the final DMG, and signs/notarizes/staples that DMG. The keychain, P12, API key file, and notarization archive are removed by an exit trap. Only afterward does a separate step expose the updater key to the pinned Tauri signer and sign the final app archive bytes. Before upload, each DMG must pass:

```bash
codesign --verify --strict --verbose=2 <artifact.dmg>
spctl --assess --type open --context context:primary-signature --verbose=2 <artifact.dmg>
xcrun stapler validate <artifact.dmg>
```

Activation test path:

1. Confirm the certificate is a **Developer ID Application** certificate for distribution outside the App Store.
2. Run both architecture builds with a non-public release candidate.
3. Confirm the constrained native signing/notarization step and all three checks above pass, then confirm the updater signature was generated afterward.
4. Open each DMG on a clean Intel/Apple Silicon Mac and confirm Gatekeeper acceptance.
5. Only then advance the draft to maintainer publication confirmation.

Signing secrets are referenced only by narrowly named steps in the fixed post-build `sign-desktop` job. Unsigned desktop builders, verification, CLI, assembly, draft staging, and publication jobs do not receive signing credentials. This YAML boundary relies on signer-job, Environment/ref, and no-checkout/no-dependency-build isolation; `release-signing` has no human approval gate. New signing keys must be in Environment custody, while the v2.0.8 repository-scoped updater pair remains only under the continuity exception above. Checked-in workflow text cannot enforce those external settings.

## Public Repository Release Readiness

Complete this source-controlled checklist for each release candidate before staging a draft. It supplements—not replaces—the protected workflow and external release gates below.

- [ ] Run `pnpm screenshots:readme` with Node.js 22 when README product images change; inspect the generated set, retain only current assets, and confirm the packaged-only hosted-access capture came from a real isolated package.
- [ ] Review README image alt text, captions, local links, stable-versus-next-release wording, install instructions, and trust-state language. Run `pnpm docs:check` and verify no public asset or document exposes task content, tokens, filesystem paths, private hostnames, or credentials.
- [ ] Update the changelog and release-facing links. Describe code-signing, notarization, checksums, attestations, and package availability only when evidence for that release exists; label any unsigned channel honestly.
- [ ] Confirm `git diff --check`, `git status --short`, and the release-artifact inventory/checksum gates leave no unexpected or stale artifact. Do not publish from a dirty or unreviewed tree.

These are maintainer actions outside this repository commit and must be recorded with release evidence rather than checked off by source changes:

- [ ] Review GitHub's community profile: contribution/support/security routes, issue forms, and any maintainer-approved Code of Conduct policy.
- [ ] Set or review the repository description, homepage, useful topics, and social-preview image in GitHub settings. Suggested description: "Local-first task management for desktop, web, CLI, MCP, and optional AI, voice, and plugins." Suggested topics: `task-management`, `productivity`, `local-first`, `privacy`, `tauri`, `sqlite`, `mcp`, `plugins`.
- [ ] Review the GitHub release body, package links, and displayed trust-state labels against the final artifacts. Existing release bodies are not changed by this checklist.

## Release Preparation

The desktop-server artifact is an active recursive Tauri resource (`resources/desktop-server/`, not a shallow wildcard). Manifest modes are canonical role metadata: the known server, native addon, sidecar, and built-in plugin executables are `0755`, and all other payloads are `0644`. POSIX hosts additionally require actual modes to match and reject world-writable files; Windows ignores only emulated actual POSIX bits. Every host still rejects noncanonical manifest modes and retains exact sorted safe paths, regular-file/no-symlink type checks, size, SHA-256, executable-role, native-binary, and application-compatibility checks. `node scripts/build-tauri-hook.mjs` derives the effective Cargo/Tauri target, runs the frontend build, builds a Node 22 target-native SEA runtime plus native `better-sqlite3` addon, stages the resource, and verifies its manifest. `node scripts/verify-tauri-desktop-server.mjs` is also the Tauri pre-bundle gate. After packaging, `node scripts/verify-tauri-bundle-resources.mjs --target <rust-target> --bundle <package-or-app>` validates the final Linux DEB, pre-DMG macOS `.app`, or final Windows **NSIS** setup executable. It extracts privately and disposably (including bounded nested NSIS archives), finds exactly one `desktop-server/artifact/manifest.json`, and reuses `verifyDesktopServerArtifact` to reject missing, extra, tampered, wrong-target, wrong-architecture, wrong-ABI, or wrong-version payloads. The verifier fails closed before or during extraction above 512 MiB cumulative archive input, 1 GiB cumulative extracted bytes, 50,000 files, 16 archives, or depth 4; all listing and extraction subprocesses have bounded output and a 30-second timeout. This is deliberately not MSI verification: every Windows row must build NSIS and the verifier checks that NSIS package. Never reuse a host artifact for another target, hand-edit the staged tree, bypass either verifier, or commit generated runtimes/addons. On each release target, retain build, manifest, smoke, installer, startup, authority-cutover, and recovery evidence; a local run proves only that host target.

1. Merge release work into `developer`.
2. Run `pnpm release:prepare <version>` and update `CHANGELOG.md`.
3. Run `pnpm check:ci`, `pnpm rust:audit`, and `cargo check --locked` in `src-tauri` where platform dependencies are available.
4. Merge the release-prep commit to `developer`.
5. Create and push the annotated `v<version>` tag.
6. Let signing and staging run automatically after their upstream candidate gates, then inspect the tag-run draft, `SHA256SUMS`, SBOM, updater signatures, signing labels, and byte-comparison log.
7. Manually dispatch `Release` for the same tag. Signing and staging repeat automatically for that fresh candidate after confirming the same immutable tag.
8. After exact dispatch-run artifact and manual evidence, maintainer `g0dxn4` confirms `production-release` only after reviewing the newly staged draft. This is not independent review; never treat the three Environments as a blind batch.

The workflow rejects tags not in `developer` history, malformed tags, and tags whose version differs from `package.json`.

## CI and Supply-Chain Gates

- Every third-party workflow action is pinned to a reviewed 40-character commit SHA with a human-readable release comment. `pnpm workflow:check` fails mutable refs or non-exact Node/Rust/Syft/cargo-audit tool versions. It also rejects signing secrets outside `sign-desktop`, secret-bearing unsigned builds, checkout/package/Cargo/Tauri build commands in the signing job, missing public-key verification/wrong-key failure checks, source checkout or repository scripts in write-token jobs, candidate ID/digest binding gaps, provenance checks against candidate copies instead of remote assets, missing artifact digest checks, missing activation/ETag/asset-metadata guards, more than one protected publication step (including an unrelated privileged shell step), or enabled Tauri release hooks.
- Dependabot continues to propose GitHub Action updates, but maintainers must review the referenced official tag and replace both its dereferenced commit SHA and comment; the current refresh uses `Swatinem/rust-cache` `v2.9.1`, `pnpm/action-setup` `v6.0.9`, `actions/github-script` `v9.0.0`, and `actions/checkout` `v7.0.1`. npm minor and patch updates are grouped by production/development dependency type and coherent lint/format, test, or general tooling families. Runtime-sensitive packages (`@anthropic-ai/sdk`, `openai`, `onnxruntime-web`, `chrono-node`, `@tanstack/react-virtual`, and `framer-motion`) and release/UI-compiler-sensitive tooling (`@tauri-apps/cli`, `tailwindcss`, and `@tailwindcss/*`) remain individual review PRs; explicit #114-#116 deferrals ignore only semver-major updates so current-major patch/minor security fixes remain available.
- JavaScript production and full audits at `--audit-level low` remain blocking. `@modelcontextprotocol/sdk@1.29.0` is narrowly overridden to use `@hono/node-server@2.0.11`, rather than its declared v1 adapter edge. `tests/mcp/sdk-hono-override.test.ts` starts a bounded loopback Node HTTP listener, sends MCP `initialize`, and verifies the SDK streamable-HTTP response through that adapter; Junban's supported MCP transport remains stdio. The global `brace-expansion` 5.0.8 security floor is paired with a versioned pnpm patch that adapts only minimatch 3.1.5's legacy CommonJS import to the v5 named export; `tests/config/dependency-security-policy.test.ts` pins that contract and representative ESLint brace globs. That test also requires the compatible transitive `@ungap/structured-clone` 1.3.3 resolution and rejects deprecated 1.3.0 without a direct dependency or broad override. On every MCP SDK or ESLint/minimatch upgrade, remove or re-evaluate the corresponding version-scoped override/patch only after its compatibility test and both audits pass.
- Rust uses `cargo-audit 0.22.2` and `src-tauri/audit-allowlist.json`. Vulnerabilities always block. Each informational warning must match advisory, crate, version, and category and include dependency path, impact, reachability, checked versions, upgrade trigger, owner, review date, and expiry. New/stale/expired warnings fail. `RUSTSEC-2024-0429` / `GHSA-wrw7-89jp-8q8g` remains a bounded Linux-desktop `tolerable_risk`: Tauri 2.11.5 remains current but GTK 0.18.2 requires `glib ^0.18`, while patched glib starts at 0.20. The affected framework path is not known unreachable; re-review it on every Tauri update or patched upstream path and do not extend its 2026-10-12 expiry without fresh evidence.
- `scripts/release-assets.mjs` runs only in non-publishing build/assembly jobs: it first collects exact unsigned Junban filenames and checksum-seals the complete signer input, then rejects legacy updater formats and missing/empty/mismatched signatures, permits only the installer-specific targets and safe macOS base fallbacks listed above, verifies every target-to-payload binding, rejects unexpected release assets, and validates SPDX/checksum coverage. Write-token staging/publication jobs do not check out or execute this tag-controlled script; their fixed workflow-inline verifier independently inventories, hashes, and byte-compares the candidate and remote sets.

## Data Locations

Packaged desktop installs use the OS AppData directory for `com.asf.junban`, with one active server-owned database at `ASF Junban/server/junban.db`. The historical `ASF Junban/junban.db` namespace is migrated once, backed up under `backups/desktop-authority-v1/`, and then guarded against downgrade; retained snapshots are not active databases. `pnpm share:host:start` uses the same AppData database and must not run concurrently with the packaged app. Repo development defaults to the isolated `./data/dev/junban.db`; Markdown mode defaults to `./tasks/dev/`. Switching general source backends does not migrate data automatically.

## Manual Platform Matrix

Before broad distribution, use clean real or virtual machines and the exact private draft. **Do not invoke the v1.0.19 in-app updater for v2.0.8:** its embedded A774 authority cannot verify 4BCB signatures. For every channel that existed in v1, create and verify a Complete backup, manually download/install or replace the v2 package, relaunch, and confirm the installed version and retained user data. Windows ARM64 has no v1 package, so it requires fresh-install evidence only. Separately inspect `latest.json`, cryptographically verify each signature, and confirm every target key selects the exact payload below; this validates v2 updater metadata without claiming an impossible v1 updater bridge. For the release after v2.0.8, use an installed v2.0.8 package as the previous-release automatic-update baseline.

| Host / v2 package                          | Updater target to inspect | Matching signed payload               | v2.0.8 manual checks                                                                                                |
| ------------------------------------------ | ------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Linux x86_64 AppImage                      | `linux-x86_64-appimage`   | `Junban_<version>_amd64.AppImage`     | Manually replace the v1 AppImage, run the writable v2 AppImage, and verify version plus retained AppData.           |
| Linux x86_64 Debian                        | `linux-x86_64-deb`        | `Junban_<version>_amd64.deb`          | Manually install the v2 `.deb`, approve the administrator prompt, and verify package version plus retained AppData. |
| Linux x86_64 RPM                           | `linux-x86_64-rpm`        | `Junban-<version>-1.x86_64.rpm`       | Manually install the v2 `.rpm`, approve the administrator prompt, and verify package version plus retained AppData. |
| Windows x86_64 MSI                         | `windows-x86_64-msi`      | `Junban_<version>_x64_en-US.msi`      | Manually install v2, then verify Windows Installer registration, unsigned trust status, and retained AppData.       |
| Windows x86_64 NSIS                        | `windows-x86_64-nsis`     | `Junban_<version>_x64-setup.exe`      | Manually install v2, then verify the NSIS install location, unsigned trust status, and retained AppData.            |
| Windows ARM64 MSI                          | `windows-aarch64-msi`     | `Junban_<version>_arm64_en-US.msi`    | First-channel fresh install only; verify native Windows Installer registration and unsigned trust status.           |
| Windows ARM64 NSIS                         | `windows-aarch64-nsis`    | `Junban_<version>_arm64-setup.exe`    | First-channel fresh install only; verify the native NSIS install location and unsigned trust status.                |
| macOS Apple Silicon app installed from DMG | `darwin-aarch64-app`      | `Junban_<version>_aarch64.app.tar.gz` | Manually replace the app from the v2 DMG, then verify relaunch, retained AppData, and unsigned Gatekeeper status.   |
| macOS Intel app installed from DMG         | `darwin-x86_64-app`       | `Junban_<version>_x64.app.tar.gz`     | Manually replace the app from the v2 DMG, then verify relaunch, retained AppData, and unsigned Gatekeeper status.   |

Also inspect the two macOS base keys against the same architecture-specific payload as compatibility fallbacks. Do not add base fallbacks for Linux or Windows and do not list architectures or package formats that the workflow does not build. `v2.0.7` run `30230788946` passed all five unsigned native rows and two signer rows, but three host-tooling signer rows failed. `v2.0.8` is the immutable public release from run `30257681092` release ID `360367378` with 24 assets; local Linux evidence still does not substitute for native GitHub runs on later releases.

## Platform Notes

- In-app updates are desktop-only and select the updater payload matching the installed package type.
- Debian and RPM updates invoke the matching system package installer and may require administrator approval. If the privilege UI is unavailable, users can install the matching release package manually.
- Release notes shown in-app come from `latest.json`/the release body.
- Real-device manual v1-to-v2 replacement tests and independent updater-metadata/signature checks in the matrix above remain required for v2.0.8. Automatic release-to-release updater testing resumes from an installed v2.0.8 baseline for the next release.
