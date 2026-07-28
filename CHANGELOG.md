# Changelog

All notable changes to ASF Junban are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Make the abrupt-parent desktop runtime proof join the exact controller-reported sidecar PID after listener closure and before relaunch, so Linux validation no longer races final runtime disposal and SQLite owner-guard release. A new secretless `ubuntu-24.04` CI job runs the staged desktop-server, unified-runtime, and packaged-runtime sequence before future tags.
- Replace Tauri's opaque macOS DMG attach/resize/detach choreography in unsigned release builders with documented app-only bundling plus one explicit, visible `/usr/bin/hdiutil create -srcfolder ... -format UDZO` operation. A Node 22 assembler validates exact non-symlink `Junban.app` input and architecture-labelled output, copies through absolute `/usr/bin/ditto`, creates `Applications -> /Applications`, validates the nonempty image, and always removes its private temporary root.
- Add a secretless ordinary `macos-15-intel` workflow that creates a minimal valid app, invokes the real assembler, verifies the DMG, mounts it read-only/non-browsing at an owned mountpoint, checks the exact app and Applications link, and detaches it before cleanup.
- Keep lightweight release metadata/tag/branding validation first, then run full immutable-source verification, CLI packaging, and unsigned native builds in parallel. Desktop signing still waits for both complete source verification and every unsigned native build; signer isolation and all staging/publication gates remain unchanged.

### Release and trust state

- Immutable `v2.1.1` is **tagged/not-published failed history**, not a package baseline or reuse candidate. Run `30331167326` passed controller preflight, source verification, CLI packaging, Windows x64, Windows ARM64, and macOS ARM64. Linux x64 job `90189234731` failed with `OWNER_ACTIVE` because listener closure preceded exact sidecar process exit and SQLite owner-guard release. macOS Intel job `90189234729` built `Junban.app`, then Tauri CLI 2.11.2's generated `bundle_dmg.sh` failed after about 32 seconds and left `diskimages-help` from its opaque DMG choreography. Signing, assembly, staging, and publication were skipped. Retained partial Actions artifacts `8677750923`, `8677953210`, `8678055540`, and `8678085440` are internal and non-reusable; no `v2.1.1` release or draft exists. [v2.0.8](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8) remains the public package and updater authority.

## [2.1.1] — 2026-07-28

### Release status

- **Tagged/not-published.** Immutable annotated tag `v2.1.1` exists, but its only tag run `30331167326` failed in the Linux x64 and macOS Intel unsigned native rows before signing, assembly, staging, or publication. No GitHub Release or draft exists for v2.1.1, and its four retained partial artifacts are internal and non-reusable. Do not move, delete, recreate, reuse, publish, or attach packages to this tag.
- Immutable annotated tag `v2.1.0` also remains **tagged/not-published** history. Its Actions artifacts and zero-asset draft evidence are not reused. [v2.0.8](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8) remains the current public package and automatic updater authority.

### Breaking changes and migration

- The immutable tagged source remains backward-compatible and adds no new breaking public contract beyond the existing v2 line; no v2.1.1 package was published.
- **v2.0.8 remains the public release and automatic in-app updater baseline.** **v1.0.19 still requires manual download and replacement**; there is no supported v1-to-v2 in-app updater bridge.
- Plugin API remains exactly `2.0.0`; desktop wire protocol remains `2`; durable storage and recovery markers remain protocol `1`.
- macOS packages remain intentionally **OS-UNSIGNED** (not Apple-signed or notarized); Windows packages remain intentionally **OS-UNSIGNED** (not Authenticode-signed). Tauri updater signatures, release-level `SHA256SUMS`, the SPDX SBOM, and GitHub attestations remain mandatory publication gates and are separate from OS code signing.
- No v2.1.1 package, updater payload, checksum, SBOM, attestation, or public release evidence exists. The feature history below describes the immutable tagged source only.

### Added

- Deliver the v2.1 agent-interface package: shared ToolRegistry CLI catalog (`junban tools` / `junban-tool-catalog` v1 with additive `origin` provenance), exact `junban tool call <raw_name> [--input-json]`, and non-colliding built-in kebab direct commands with schema-derived flags; registry surfaces emit exactly one JSON document on stdout with diagnostics on stderr.
- Ship one combined agent skill at `.agents/skills/junban` (installable as `npx skills add Artificial-Source/Junban@junban`) that routes CLI vs source-checkout MCP, discovery-first usage, date/reminder rules, and storage/profile safety.
- Package only first-party built-in plugins whose manifest declares exact `ai:tools` into `junban-cli.tgz` (currently timeblocking); plugin tools remain dynamic and exact-call only.

### Fixed

- Let a correct hosted-access API token bypass and clear the invalid-credential throttle so a Tailnet peer sharing Tailscale Serve's loopback proxy address cannot lock out authorized desktop or hosted clients.
- Replace the generic purple-circle data favicon with Junban's branded PNG favicon across source, packaged, and hosted web clients.
- Isolate cold CLI process suites (`tests/cli/executable.test.ts`, `tests/cli/tool-executable.test.ts`) into a serial `pnpm test:cli-process` lane that builds `dist-node` once, so full `pnpm test` / coverage runs no longer race destructive CLI rebuilds or time out healthy fsync-heavy Markdown suites under the ordinary high-parallel unit pool.
- Preserve CLI JSON and MCP stdio stdout purity when plugins use `console.debug`, and classify direct-command/core provenance from both raw source and the exact static built-in name map so a plugin ID of `builtin` cannot spoof core origin.
- Make public tool-catalog ordering locale-independent and derive registry test inventories instead of freezing the current core-tool count.
- Release staging confirms create/update drafts by exact numeric `getRelease(release_id)` plus a fixed bounded zero-only exact-tag list visibility window (15 attempts × 2 seconds) before any asset deletion or upload. Duplicate, wrong-ID/tag, published/non-draft, or malformed list results fail immediately; poll exhaustion fails closed. Generic Octokit retry and `getReleaseByTag` remain rejected.
- Add a protected, checkout-free controller preflight reusable workflow (`.github/workflows/release-controller-preflight.yml`) with `workflow_call` and manual `workflow_dispatch`. The release workflow calls it with exactly `contents: write` before `verify-release`, so no verify/CLI/native/sign/assembly/stage/publish work starts if preflight fails. The rehearsal uses a run-unique non-SemVer identity, retains only the create-response numeric ID as cleanup authority, proves exact-get and bounded list visibility, deletes only a validated zero-asset private draft, proves absence, and never publishes or mutates a git ref.

### Documentation

- Document CLI catalog/direct/exact surfaces, MCP registry parity and source-only launch, CLI `ai:tools` built-in packaging, Tailnet-vs-token authorization (including valid-token-first throttling), and the combined agent skill across README, backend CLI/MCP/plugin docs, setup/security guides, and releases.
- Correct MCP shutdown guidance to avoid promising awaited plugin/runtime/storage disposal, and use stable developer-branch GitHub URLs for canonical docs inside the installable Junban skill while keeping packaged references local.
- Record immutable `v2.1.0` as tagged/not-published after staging list-visibility failure (draft `360793559` deleted; tag retained), and document the protected controller preflight and exact-ID release authority used for v2.1.1.

## [2.1.0] — 2026-07-27

### Release status

- **Tagged/not-published.** Immutable annotated tag `v2.1.0` (`9cd5fb00`, peeling to `c2582235`) exists. Tag run `30319396571` passed verify/CLI/native/sign/assemble, then staging failed when `createRelease` returned draft ID `360793559` and the immediate exact-tag list returned zero. The zero-asset private draft was later list-visible and was deleted by exact ID after evidence capture. No public package, updater payload, checksum, SBOM, attestation, or immutable release page exists for v2.1.0. Do not move, delete, recreate, reuse, or publish this tag. **Current public package authority remains [v2.0.8](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8).**

### Breaking changes and migration

- Backward-compatible feature release. No new breaking public contract beyond the existing v2 line.
- **v2.0.8 remains the current public release and the automatic in-app updater baseline** until a later version is chosen and published. **v1.0.19 still requires manual download and replacement**; there is no supported v1-to-v2 in-app updater bridge.
- Plugin API remains exactly `2.0.0`; desktop wire protocol remains `2`; durable storage and recovery markers remain protocol `1`.
- macOS packages remain intentionally **OS-UNSIGNED** (not Apple-signed or notarized); Windows packages remain intentionally **OS-UNSIGNED** (not Authenticode-signed). Tauri updater signatures, release-level `SHA256SUMS`, the SPDX SBOM, and GitHub attestations remain mandatory publication gates and are separate from OS code signing.
- No v2.1.0 package, updater payload, checksum, SBOM, attestation, or public release evidence exists. The feature history below is retained for the tagged source line only.

### Added

- Expose the shared ToolRegistry on the CLI through `junban tools` (`junban-tool-catalog` v1), exact `junban tool call <raw_name> [--input-json]`, and non-colliding built-in kebab direct commands with schema-derived flags; registry surfaces emit exactly one JSON document on stdout with diagnostics on stderr. Catalog v1 now includes the additive `origin: "builtin" | "plugin"` provenance field while retaining raw `source` for the plugin ID.
- Ship one combined agent skill at `.agents/skills/junban` (installable as `npx skills add Artificial-Source/Junban@junban`) that routes CLI vs source-checkout MCP, discovery-first usage, date/reminder rules, and storage/profile safety.
- Package only first-party built-in plugins whose manifest declares exact `ai:tools` into `junban-cli.tgz` (currently timeblocking); plugin tools remain dynamic and exact-call only.

### Fixed

- Let a correct hosted-access API token bypass and clear the invalid-credential throttle so a Tailnet peer sharing Tailscale Serve's loopback proxy address cannot lock out authorized desktop or hosted clients.
- Replace the generic purple-circle data favicon with Junban's branded PNG favicon across source, packaged, and hosted web clients.
- Isolate cold CLI process suites (`tests/cli/executable.test.ts`, `tests/cli/tool-executable.test.ts`) into a serial `pnpm test:cli-process` lane that builds `dist-node` once, so full `pnpm test` / coverage runs no longer race destructive CLI rebuilds or time out healthy fsync-heavy Markdown suites under the ordinary high-parallel unit pool.
- Preserve CLI JSON and MCP stdio stdout purity when plugins use `console.debug`, and classify direct-command/core provenance from both raw source and the exact static built-in name map so a plugin ID of `builtin` cannot spoof core origin.
- Make public tool-catalog ordering locale-independent and derive registry test inventories instead of freezing the current core-tool count.

### Documentation

- Document CLI catalog/direct/exact surfaces, MCP registry parity and source-only launch, CLI `ai:tools` built-in packaging, Tailnet-vs-token authorization (including valid-token-first throttling), and the combined agent skill across README, backend CLI/MCP/plugin docs, setup/security guides, and releases.
- Correct MCP shutdown guidance to avoid promising awaited plugin/runtime/storage disposal, and use stable developer-branch GitHub URLs for canonical docs inside the installable Junban skill while keeping packaged references local.

## [2.0.8] — 2026-07-27

### Breaking changes and migration

- This patch adds no further public-contract break beyond the unpublished v2 line, but `v2.0.8` is now the first public v2 release. v1 clients must still migrate to the typed error/status/receipt and structured idempotency contracts below; standalone API clients must supply `API_TOKEN`; plugin registries and trusted-local confirmation must follow Plugin API 2.0.0; and packaged v1 data must use the documented v2 backup/cutover/downgrade procedure.
- **v1.0.19-to-v2 is a manual download and replacement install, not an in-app updater bridge.** Tags v1.0.11 through v1.0.19 embed unavailable A774 updater authority even though the public v1.0.19 AppImage signature verifies with the historical 4BCB key. Download the appropriate v2 package, replace the installation manually, and verify a Complete backup and retained data before and after replacement.
- Plugin API remains exactly `2.0.0`; desktop wire protocol remains `2`; durable storage and recovery markers remain protocol `1`.

### Fixed

- Replaced every host-native Minisign verifier archive and extraction branch with the one official checksum-pinned Minisign 0.12 WASM asset executed under the already-pinned Node runtime through WASI. Verification copies only public artifact, signature, and key inputs into one disposable staging preopen, never the signing secret or original release-output authority, and propagates the verifier's exact process result. Expected signature counts, fixed-wrong-key rejection, canonical base64 validation, and real tagged-key verification remain unchanged.
- Use a nonempty Bash-3.2-compatible tar command array initialized to `(tar)` on every signer row and replace it with `(tar --force-local)` only on Windows for both checksum-pinned Tauri signer `.tgz` extractions. This avoids both Windows drive-letter remote parsing and old-Bash empty-array `nounset` failures, while macOS `bsdtar` never receives the unsupported GNU-only option. Exact integrity checks, `--strip-components=1`, fixed destinations, no checkout, no package-manager install/build, and no credential exposure remain unchanged. Workflow authority and adversarial mutations reject native-verifier regressions, missing WASI exit propagation or path scoping, and either missing Windows-only `--force-local` extraction.

### Release and trust state

- The immutable annotated `v2.0.7` tag object `bd2577f267997957783e62e8f6c6eef431822785` peels to developer SHA `6920ac83e9472768d45a9c02fd77a1da3fa02c4e`. Tag run `30230788946` passed release verification, CLI packaging, and all five complete target-native unsigned desktop rows. Linux x64 and macOS ARM64 generated and cryptographically verified every expected updater signature against the restored tagged `4BCB` public authority. macOS Intel generated its updater signature, then failed independent verification because the official `minisign-0.12-macos.zip` contains only a Mach-O ARM64 executable (`Bad CPU type in executable`). Both Windows rows failed earlier while extracting the pinned Tauri CLI/native `.tgz` packages because GNU tar treated drive-letter archive paths as remote hosts; the v2.0.7 literal-path PowerShell Minisign ZIP correction was never reached. Assembly, staging, and publication were skipped. No draft or GitHub Release exists.
- The only retained `v2.0.7` artifacts are internal and non-reusable: CLI `8640243900`; unsigned macOS ARM64 `8640347455`, macOS Intel `8640446806`, Windows ARM64 `8640467169`, Windows x64 `8640480938`, and Linux x64 `8640509246`; successfully verified but incomplete-run macOS ARM64 `8640515696` and Linux x64 `8640516100`. Never rerun, move, delete, reuse, publish, or attach a release to `v2.0.7`.
- The immutable `v2.0.0` through `v2.0.7` tags remain not published and have no packages. No Actions artifact from those runs is reusable.
- macOS packages remain intentionally **UNSIGNED** by Apple and not notarized; Windows packages remain intentionally **UNSIGNED** by Authenticode. Tauri updater signing is separate and mandatory. `SHA256SUMS`, the SPDX SBOM, and GitHub attestations remain publication gates, but no `v2.0.8` asset or trust artifact exists unless its exact public release page lists it.

## [2.0.7] — 2026-07-26 (tagged, not published; no packages)

### Breaking changes and migration

- This patch added no further public-contract break beyond the unpublished v2 line. `v2.0.7` was tagged but not published; the fix-forward candidate is `v2.0.8`. v1 clients must still migrate to the typed error/status/receipt and structured idempotency contracts below; standalone API clients must supply `API_TOKEN`; plugin registries and trusted-local confirmation must follow Plugin API 2.0.0; and packaged v1 data must use the documented v2 backup/cutover/downgrade procedure.
- **v1.0.19-to-v2 is a manual download and replacement install, not an in-app updater bridge.** Tags v1.0.11 through v1.0.19 embed unavailable A774 updater authority even though the public v1.0.19 AppImage signature verifies with the historical 4BCB key. Download the appropriate v2 package, replace the installation manually, and verify a Complete backup and retained data before and after replacement.
- Plugin API remains exactly `2.0.0`; desktop wire protocol remains `2`; durable storage and recovery markers remain protocol `1`.

### Fixed

- Restored the exact historical Minisign public authority `4BCBFC45BE98E7FE` in Tauri configuration. A source regression requires canonical base64, the exact two-line Minisign public key, and its exact bytes; it rejects A774 and every other payload, without exposing, regenerating, or rotating the private signer secret.
- Replaced the Bash-4-only `mapfile` signature collector with a Bash-3.2-compatible null-delimited `while read` array loop over top-level regular `.sig` files while retaining exact counts, wrong-key rejection, and real tagged-key verification.
- Made Minisign verifier download/hash authority use one exported verified archive path. Windows now extracts that ZIP using literal-path built-in PowerShell `Expand-Archive` and copies only `minisign-win64/x86_64/minisign.exe`; Linux/macOS extraction and reviewed SHA-512 pins remain unchanged. Workflow invariants and adversarial mutations reject `mapfile`, `sort -z`, and Windows `tar -xf` regressions without weakening signer isolation.

### Release and trust state

- The immutable annotated `v2.0.6` tag object `e89842383155394ef1423251013fd5cf79a4102c` peels to developer SHA `82ca00a581f7f14a525945a3eaba258b5e96fb30`. Run `30211621310` passed Verify Release Candidate, CLI Package, and all five unsigned native build rows. Linux signed all three payloads then Minisign rejected secret key ID `4BCBFC45BE98E7FE` against tagged public key `A7747AF2BFB68D56`; both macOS rows signed then failed because Bash 3.2 lacks `mapfile`; both Windows rows failed before signing because GNU tar treated the Minisign ZIP drive-letter path as remote. No signed artifact upload, assembly, draft, release, or publication occurred.
- The only retained `v2.0.6` artifacts are internal and non-reusable: `8634789277` (CLI), `8634995565` (Linux x64), `8634986927` (macOS x64), `8634855938` (macOS ARM64), `8634968094` (Windows x64), and `8634984513` (Windows ARM64). Never rerun, move, delete, reuse, publish, or attach a release to `v2.0.6`.
- The immutable `v2.0.0` through `v2.0.7` tags remain not published and have no packages. The exact `v2.0.7` host-tooling signer failure and non-reusable artifact inventory is recorded in the `v2.0.8` release-and-trust section above; none may be reused.
- macOS packages remain intentionally **UNSIGNED** by Apple and not notarized; Windows packages remain intentionally **UNSIGNED** by Authenticode. Tauri updater signing is separate and mandatory. No `v2.0.7` asset or trust artifact exists.

## [2.0.6] — 2026-07-26 (tagged, not published; no packages)

### Breaking changes and migration

- This patch added no further public-contract break beyond the unpublished v2 line. `v2.0.6` was tagged but not published; the fix-forward candidate is `v2.0.8`. v1 clients must still migrate to the typed error/status/receipt and structured idempotency contracts below; standalone API clients must supply `API_TOKEN`; plugin registries and trusted-local confirmation must follow Plugin API 2.0.0; and packaged v1 data must use the documented v2 backup/cutover/downgrade procedure.
- Plugin API remains exactly `2.0.0`; desktop wire protocol remains `2`; durable storage and recovery markers remain protocol `1`.

### Fixed

- Preserved the release verifier's exact 1 MiB SHA-256 chunk size while moving its buffer from a build-script stack array to a heap `Vec`. This fixes the Windows x64 and ARM64 release-profile build-script `0xc00000fd` (`STATUS_STACK_OVERFLOW`) failure without reducing checksum coverage, increasing stack size, retrying, skipping files, or weakening fail-closed artifact verification. A source regression requires the heap allocation and rejects the 1 MiB stack array.
- Added exact locked release-profile Cargo checks to the permanent Windows native desktop context and every target-native release row, after the debug locked check and before warning-denying Clippy. Exact workflow authority and mutation tests reject removal, omitted `--release`, reordering, or a wrong target or manifest while preserving format, debug check, Clippy, tests, runtime gates, and packaging order.

### Release and trust state

- The immutable annotated `v2.0.5` tag object `ec97d267fe34b83dc29ea3578fb3cd10626555be` peels to developer SHA `7e52091eee6d170a842b4304f1bf75294f0ce618`. Run `30207536438` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows passed artifact preparation/verification, staged/unified/packaged runtime, and target-native Rust gates, then failed in release bundling before the first artifact checksum when the release-profile build script exited `0xc00000fd` (`STATUS_STACK_OVERFLOW`). Signing, assembly, staging, and publication were skipped.
- The only retained `v2.0.5` artifacts are internal, partial, and non-reusable: `8633666416` (CLI), `8633887257` (Linux x64), `8633812783` (macOS x64), and `8633746094` (macOS ARM64). No GitHub Release, draft, public package, updater signature, checksum, SBOM, attestation, or updater metadata exists. Never rerun, move, delete, reuse, or attach a release to `v2.0.5`.
- The immutable `v2.0.0` through `v2.0.7` tags remain not published and have no packages. The exact `v2.0.6` signer failure and non-reusable artifact inventory remains historical; none may be reused.

## [2.0.5] — 2026-07-26 (tagged, not published; no packages)

### Breaking changes and migration

- This patch added no further public-contract break beyond the unpublished v2 line. `v2.0.5` was tagged but not published and produced no packages; migration guidance remains recorded for the fix-forward `v2.0.8` candidate.
- Plugin API remains exactly `2.0.0`; the application patch version does not change plugin compatibility authority.

### Fixed

- Serialized the filesystem-heavy `test:packaged-runtime` aggregate with Vitest `--maxWorkers=1` to prevent independent owner-lock, explicit-recovery, and storage-authority suites from competing for Windows filesystem/antivirus/runner resources while preserving their internal domain-concurrency coverage. PR run `30204045226` remains valid proof that the unchanged production implementation passed all seven checks, including 72/72 packaged-runtime tests and 29/29 target-native Windows Rust tests. Docs-only final-head run `30204607060` failed before the Rust gate only when concurrent packaged-runtime scheduling produced 10 timeouts on attempt 1 and the storage-authority nine-boundary replay timeout on attempt 2; it was not a D20/D21 regression. After serialization, final PR-head run `30205510836` and merged-developer run `30205997520` passed all seven checks, including packaged runtime and 29/29 target-native Windows Rust tests.
- Replaced Windows `PlatformContainment` raw Job `HANDLE` ownership with `std::os::windows::io::OwnedHandle`. The unique successful Job handle transfers exactly once after assignment, closes through `OwnedHandle` drop semantics, and now keeps Tauri state and the monitor thread `Send`/`Sync` without an unsafe implementation, cast, duplication, leak, or containment change. Made the durable-persistence `File` import non-Windows-only so Windows Clippy has no unused import.
- Made the permanent `Windows Native Desktop Runtime Smoke` install the exact release-pinned Rust 1.93.0 `x86_64-pc-windows-msvc` toolchain with `rustfmt` and `clippy`. After its existing packaged-runtime gate, it now runs the exact release format, locked check, warning-denying Clippy, and test commands; workflow authority and mutation tests reject removal, reordering, target/component changes, omitted check/test, or weakened warning denial.
- Fixed Windows Rust-test startup by disabling Tauri build's bin-only default Common Controls manifest and linking the checked-in Common Controls v6 manifest into every Rust artifact. `/MANIFESTUAC:NO` prevents the linker from injecting `asInvoker` metadata absent from Tauri's source manifest, preserving prior UAC and filesystem/registry virtualization semantics. Protected run `30203080746` natively passed the OwnedHandle compile/check/Clippy gates but its Rust test executable failed before Rust code with `0xc0000139` (`STATUS_ENTRYPOINT_NOT_FOUND`); after the fix, PR run `30204045226` passed all seven checks, including 29/29 target-native Windows Rust tests.
- Centralized the Node fsync platform policy. Migration restore-lock and live-connection-lease directory fsync is omitted only on Windows; POSIX keeps directory fsync and propagates injected durability failures. Explicit desktop recovery, storage authority, changed Markdown transaction files, and staged Markdown-to-SQLite databases keep ordinary-file fsync active, using writable handles only on Windows and retaining read-only no-follow POSIX handles. Sync-only numeric opens never create or truncate, and no global `EPERM` swallowing was added.
- Added a bounded privacy-safe desktop-sidecar startup diagnostic: one JSON stderr line within the existing 1,024-byte protocol bound, containing only constant fields, the protocol error code, and up to four narrow errno `code`/`syscall` pairs. Stdout's protocol error line is unchanged, and staged smoke reports the validated protocol error kind/code without appending server output.
- Replaced the one-turn desktop-server startup yield with wire protocol v2's exact contained-parent admission frame. Node now waits before owner acquisition, recovery, storage authority, bootstrap, plugins, or listener creation; pre-admission EOF/shutdown and malformed, oversized, mismatched, or unknown first frames have no owner/database/listener effects. The first complete exact admit line is irrevocable startup authority regardless of chunk boundaries or trailing bytes. Later shutdown is terminal and graceful, while duplicate or malformed post-admission control fails closed without claiming that already-authorized startup had zero effects. Rust normal and recovery launch establishes parent containment and redacted readers before writing/flushing admission, and write failure kills and waits.
- Decoupled desktop wire compatibility from durable storage schema authority. Existing `storage-authority.json` and interrupted explicit-recovery markers remain protocol `1`, are not rewritten for wire protocol `2`, and retain exact resume/rollback behavior with existing packaged/shared data.
- Added the permanent `Windows Native Desktop Runtime Smoke` CI context on `windows-2025` x64 with Node 22.22.2, frozen pnpm installation, a named five-minute WIN-FSYNC-001 gate for focused policy/caller regressions plus real Markdown commit/rollback and Markdown-to-SQLite migration operations, exact target-specific desktop-server preparation/verification, and the staged, unified, and packaged runtime suites. Protected run `30198018901` first passed that complete runtime-only context; v2.0.5 now extends it with the exact target-native Rust gates below.
- Corrected the Node-only historical sql.js fixture to convert its `locateFile` asset URL with `fileURLToPath(new URL(...))` rather than URL `.pathname`, which is not a native Windows path. A focused source invariant rejects `.pathname` and verifies option-based Windows URL conversion; protected runs `30197688820` and `30198018901` subsequently passed native unified acceptance and the complete runtime suite.
- Made packaged-runtime assertions portable without weakening desktop authority checks: renderer-cutover normalizes Rust source line endings before structural slicing, and shared-served-authority returns both exit code and signal. POSIX retains graceful `{ code: 0, signal: null }` plus diagnostic-marker removal; Windows asserts Node's forced `{ code: null, signal: "SIGTERM" }` result, listener closure, fresh guarded restart, and clean authenticated API/data access rather than treating the best-effort plain marker as an owner.
- Settled the two project-route recovery tests' intentional fire-and-forget `Project` preload with Vitest's `vi.dynamicImportSettled()` before their jsdom environments close. This preserves production lazy loading and unhandled-error enforcement while preventing late dynamic imports from being reported as teardown errors.

### Release and trust state

- Immutable `v2.0.3` run `30189054552` passed verification, CLI packaging, Linux x64, macOS Intel, and macOS ARM64. Both Windows rows passed target-native artifact preparation/verification and then returned protocol `STARTUP_FAILED` during SQLite startup before unified/packaged runtime, Rust, or Tauri package gates. The run retained only `cli-package`, `unsigned-desktop-linux-x86_64`, `unsigned-desktop-macos-x86_64`, and `unsigned-desktop-macos-aarch64`; it produced no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata. Those four internal partial artifacts must not be reused or published.
- Protected diagnostic run `30193916386` confirmed REL-NATIVE-021: Windows pre-admission EOF raced the former `setImmediate`, exited `0` after one strict `ready`, created the database, and closed the listener. The explicit protocol-v2 admission fix then passed native early-EOF, staged, unified, and packaged-runtime evidence in protected run `30198018901`.
- Protected run `30196715842` passed WIN-FSYNC-001, target artifact verification, and full staged desktop-server smoke including explicit early EOF/admission, then failed only in unified abrupt-parent acceptance after listener closure while it waited for best-effort `owner.lock` diagnostic removal. The revised harness proves the authoritative `owner.lock.sqlite` `BEGIN EXCLUSIVE` guard is released through fresh sidecar relaunch and clean stop; protected runs `30197688820` and `30198018901` subsequently passed native unified acceptance.
- Protected run `30197052995` again passed WIN-FSYNC-001, artifact verification, and the full staged sidecar admission/early-EOF smoke. That run then failed only while the historical sql.js fixture converted a file URL through `.pathname`; `fileURLToPath` corrected the native path, and protected runs `30197688820` and `30198018901` passed the unified and complete runtime suites.
- Protected run `30197688820` passed WIN-FSYNC-001, target artifact verification, full staged sidecar smoke, and `Unified desktop runtime acceptance passed for x86_64-pc-windows-msvc`. It then passed 70 of 72 packaged-runtime tests; only CRLF-sensitive renderer structural slicing and POSIX-only `SIGTERM` termination expectations failed.
- Protected PR run `30198018901` passed all seven required checks on implementation SHA `1df18455`, including the first complete green native Windows x64 context: WIN-FSYNC-001, artifact verification, staged admission/early-EOF smoke, unified runtime, and all 72 packaged-runtime tests passed. Final PR-head run `30198432920` then passed all seven checks; PR #153 merged as `fbafe68d`.
- Merged-SHA run `30198820591` passed Windows Native Desktop Runtime Smoke, Rust, lint/unit, Playwright, and performance. Coverage executed all 4,789 tests successfully, but Coverage Gate failed on exactly two `EnvironmentTeardownError` unhandled rejections from late `Project` dynamic imports in the project recovery tests; Build Web App was skipped.
- CI-COV-025's `vi.dynamicImportSettled()` settlement fix passed all seven protected checks on implementation SHA `33e17745` in PR #154 run `30199619669`. Final PR head `d9fb3e98` passed all seven in run `30200048424`; PR #154 merged as developer SHA `8c19f24a`, whose run `30200469721` again passed all seven before the v2.0.4 tag. Publication remains pending.
- The immutable annotated `v2.0.4` tag object `d171d9c147e431a0a70d1d7e0d8ea914521665f0` peels to developer SHA `8c19f24a88814188bb4f5fd5f3c8edfa645e10cb`. Run `30200946520` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64, but both Windows rows failed at `Run target-native Rust gates` with `cargo check` E0277 from raw Windows Job `HANDLE` ownership; a Windows-only unused `File` warning was also present. Signing, assembly, staging, and publication were skipped. The four internal partial artifact IDs `8631754130`, `8631932003`, `8631876018`, and `8631821389` are non-reusable CLI/unsigned Linux/macOS inputs; no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata exists.
- Protected run `30203080746` natively passed the v2.0.5 Windows OwnedHandle compile/check/Clippy gates, then its Rust test executable failed at process startup with `0xc0000139` (`STATUS_ENTRYPOINT_NOT_FOUND`) before Rust code ran. PR run `30204045226` passed all seven checks after the all-artifact Common Controls manifest fix, including 29/29 target-native Windows Rust tests. Docs-only final-head run `30204607060` then exposed only packaged-runtime file-level scheduling flake before the Rust gate (10 timeouts on attempt 1; one nine-boundary storage-authority replay timeout on attempt 2), not a D20/D21 regression. The one-worker aggregate passed on final PR head `7eb8e138` in run `30205510836`; PR #155 merged as developer SHA `8168bbbf`, whose run `30205997520` again passed all seven checks.
- The immutable `v2.0.0` through `v2.0.5` tags remain not published and have no packages. The exact `v2.0.5` failure and artifact inventory remains historical; none may be reused.
- macOS and Windows channels remained intentionally OS-unsigned. No `v2.0.5` updater signature, checksum, SBOM, attestation, updater metadata, or public asset exists.

## [2.0.4] — 2026-07-26 (tagged, not published; no packages)

### Release and trust state

- Immutable tag object `d171d9c147e431a0a70d1d7e0d8ea914521665f0` peels to `8c19f24a88814188bb4f5fd5f3c8edfa645e10cb`. Run `30200946520` passed Verify Release Candidate, CLI Package, Linux x64, macOS Intel, and macOS ARM64; both Windows rows failed at `Run target-native Rust gates` on raw Job `HANDLE` E0277/non-`Send` containment state. Signing, assembly, staging, and publication were skipped. IDs `8631754130`, `8631932003`, `8631876018`, and `8631821389` are non-reusable internal partial inputs only; no draft, release, package, checksum, SBOM, attestation, or updater metadata exists.

## [2.0.3] — 2026-07-26

### Fixed

- Removed the stale desktop-server smoke-local artifact verifier. Smoke now delegates exactly to the builder's exported `verifyManifestFiles`, retaining canonical executable-role validation, exact inventory/type/size/SHA-256 checks, and shared Windows/POSIX mode policy without a smoke-specific platform bypass.

### Release and trust state

- The immutable `v2.0.0` and `v2.0.1` tags were not published and produced no packages, artifacts, drafts, or GitHub Releases. The immutable `v2.0.2` tag run `30186830760` passed release verification, CLI packaging, Linux x64, macOS Intel, and macOS ARM64, but both Windows rows failed before Rust/package gates. It produced exactly four internal partial Actions artifacts—CLI and unsigned Linux/macOS build inputs—without a draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata. None of those artifacts may be reused or published.
- Immutable `v2.0.3` run `30189054552` passed release verification, CLI packaging, Linux x64, macOS Intel, macOS ARM64, and Windows artifact verification. Both Windows startup smokes then returned protocol `STARTUP_FAILED`; the run retained exactly four internal partial artifacts—CLI and unsigned Linux/macOS build inputs—and produced no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata. None may be reused or published. macOS and Windows remained intentionally OS-unsigned, and no `v2.0.3` asset or trust artifact exists.

## [2.0.2] — 2026-07-26

### Breaking changes and migration

- **API and idempotency:** v1 clients must migrate to typed `{ error, code, details? }` errors, HTTP 201 creation/restoration and 204 relation-removal statuses, and exact task mutation receipt envelopes. Generate one `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` identity per logical mutation, retain it across uncertain retries, and handle expired, unverifiable, capacity, and post-commit outcomes without blindly re-executing work.
- **Authentication and plugins:** standalone Hono and Vite API routes, including loopback, require an operator-provided server-side `API_TOKEN`; enter it at runtime under **Settings > Data > Server Connection** and do not embed it as `VITE_API_TOKEN`. Plugin registries require schema v2 and archive SHA-256 values, while trust-changing plugin operations require explicit trusted-local confirmation.
- **Storage and downgrade:** packaged desktop and hosted browser access now share one server-owned AppData SQLite database. The first packaged v2 start backs up and migrates the legacy sql.js image; create a v2 **Complete backup** before upgrading, and restore the validated pre-migration database before any downgrade to v1.

### Major platform highlights

- Added the unified local desktop/server runtime, optional loopback-bound Tailnet hosted access, authenticated web/CLI/MCP surfaces, strict complete backup/restore, durable mutation receipts and undo, Plugin API v2, hardened optional AI/voice/plugin boundaries, and target-native Linux x64, macOS Intel/ARM64, and Windows x64/ARM64 release rows.
- Added release supply-chain gates for exact updater signatures, SHA-256 checksums, SPDX SBOM generation, GitHub attestations, immutable candidate binding, and protected draft-to-publication verification.

### Fixed

- Made the CLI package smoke test install the packed archive through the unambiguous local spec `./release-output/junban-cli.tgz`; workflow invariants enforce that exact command and reject removal of `./`.
- Made every target-native Rust 1.93.0 matrix row explicitly install the `rustfmt` and `clippy` components for its matrix target before the unchanged format, check, Clippy, and test gates; workflow invariants reject either component's omission.
- Made desktop-server artifact manifests derive canonical modes from executable roles: known executable payloads are `0755` and every other payload is `0644`. POSIX verification still rejects world-writable files and actual/manifest mode mismatches; Windows ignores only host-emulated POSIX bits while retaining canonical manifest-role, exact path/type/file-set, size, SHA-256, native-binary, and application-compatibility checks. Invalid manifest modes fail on every platform.
- Moved only release verification and the canonical Markdown performance job to fixed Ubuntu 24.04 runners. Ubuntu 24.04's modern 7-Zip is the canonical verifier for the unchanged synthetic zip-backed `.exe` fixture that legacy Ubuntu 22.04/p7zip rejected.
- Made the Markdown transaction measurement pipeline enable `pipefail`, so producer failure cannot be masked by `tee`; workflow invariants reject either runner downgrade or a multiline real `| tee` pipeline without prior pipefail. The newly honest gate exposed a formerly masked baseline defect, not a Markdown production regression: 37 historical 15,000-file artifacts had a 1,199.1 ms median, 1,345.6 ms P95, and 1,354.1 ms maximum, while the fixed Ubuntu 24.04 PR job failed twice at 1,028.5 and 1,058.3 ms. The evidence-calibrated canonical CI policy now uses five task and five renewal samples per size, a 1,500 ms inclusive median limit, and an exact 15,000/5,000 task-transaction growth ratio below 4.0 while retaining all structural, read, journal, history, hard-cap, and bounded-state gates. Protected PR run `30183597345` passed the exact policy with a 1,055.8 ms 15,000-task median, 1,055.5 ms renewal median, 2.886x canonical growth, one parsed/hashed file, and unchanged reminder history.
- Gave only the two identified fsync-heavy durability regressions explicit 30-second per-test bounds; global test timeouts and storage behavior are unchanged.

### Release and trust state

- `v2.0.2` is immutable, not published, and must never be moved, deleted, reused, rerun as a publication attempt, or attached to a GitHub Release. Run `30186830760` produced exactly four internal partial Actions artifacts—CLI and unsigned Linux/macOS build inputs—after both Windows rows failed before Rust/package gates. It produced no draft, GitHub Release, public package, signed asset, checksum, SBOM, attestation, or updater metadata; its artifacts must not be reused or published.
- macOS and Windows remain intentionally OS-unsigned. The attempted v2.0.2 run produced no public or signed trust asset; the fresh v2.0.3 candidate retains Tauri updater signatures, `SHA256SUMS`, SPDX SBOM, and GitHub-attestation publication gates.

## [2.0.0] — 2026-07-25 (tagged, not published; no packages)

### Breaking changes and migration

- **API, errors, statuses, receipts, and idempotency:** clients must migrate to the typed `{ error, code, details? }` error envelope, HTTP 201 creation/restoration and 204 relation-removal statuses, and exact task mutation receipt envelopes. Explicit mutation identities now use `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>`; generate one identity per logical action, retain it across uncertain retries, and handle the documented durable expired, unverifiable, capacity, and post-commit outcomes without blindly re-executing work.
- **Standalone API authentication:** every protected Hono and Vite-inline route, including loopback, now requires an operator-provided `API_TOKEN`. Remove legacy session-token, cookie bootstrap, unauthenticated-LAN, and client-build `VITE_API_TOKEN` configuration; set the token only in the server environment and enter it at runtime under **Settings > Data > Server Connection**.
- **Plugin trust and integrity:** community registry documents must use schema version 2, and every installable entry/direct install must provide the final archive SHA-256. Direct plugin-management clients must send `localConfirmation: "trusted-local-plugin"` for trust-changing operations; re-enable trusted local plugins only after reviewing their code, requested permissions, source, and digest.
- **Packaged storage, downgrade, and backup:** packaged desktop and hosted access now share the server-owned AppData SQLite database. The first packaged v2 start backs up and migrates the legacy sql.js image into that namespace and records downgrade authority; do not reopen migrated data with v1. Restore the validated pre-migration database backup before any downgrade, and create a v2 **Complete backup** before upgrading or moving data.

### Changed

- **Curated dependency maintenance:** audited all 16 open Dependabot PRs against current `developer`, closed already-applied or migration-sized stale proposals with evidence, and published follow-up issues for the deferred Node-floor/toolchain, AI/voice contract, parser/UI, and Tauri release upgrades. Integrated only the reviewed low-risk runtime and coherent test/lint/build patches, pinned `actions/setup-node` v7 to the publisher-verified `v7.0.0` commit, updated serde/serde_json within current Rust MSRV, and split future npm minor/patch proposals by production, lint/format, test, and general development ownership. Runtime-sensitive AI, ONNX, Chrono, virtualizer/motion, Tailwind, and Tauri CLI updates remain individually reviewable rather than passengers in a broad grouped PR.
- **Post-merge Dependabot refresh:** replaced annotated GitHub Action tag-object pins with the official `v2.9.1`/`v6.0.9`/`v9.0.0` dereferenced commits and updated checkout to `v7.0.1`; bounded Cargo (`libc`, `getrandom`) and current-major npm (Prettier, Playwright, Autoprefixer, `@eslint/js`) refreshes changed only their targeted locks. Dependabot now defers only explicitly tracked semver-major migrations (#114-#116), preserving patch/minor and security proposals.
- **Terminal compatible dependency patches:** updated direct Cargo `getrandom` to 0.4.3 while retaining Junban's sole `getrandom::fill` use; Cargo pruned its removed WASI/WIT-only edge and deduplicated now-unneeded nodes. Updated ESLint 9.39.5 with `@eslint/js` 9.39.5, Node-22 ambient types 22.20.1, and the compatible transitive `@ungap/structured-clone` resolution to 1.3.3. The dependency-security policy now rejects the deprecated 1.3.0 resolution without adding a direct dependency or broad override.

- Fixed `junban done`, `junban edit`, and `junban delete` to accept generated URL-safe task IDs beginning with `-` without requiring an argument separator; known-option and excess-argument validation remain enforced.

- **Public documentation and community entry points:** refreshed the README around the local-first desktop experience, current screenshot gallery, stable-versus-next-release status, official installation, hosted access, backup, and extension routes. Added root contribution/support entry points and privacy-aware issue forms; GitHub Discussions remains disabled. The canonical setup guide now carries the repaired Linux source-installer contract: `install.sh --desktop` builds and verifies a resource-complete AppImage, while `--web` retains a checkout, serves the built UI with a token-protected loopback API, and provides `junban-web status|token`; desktop installation requires Node 22.x while web-only source work remains Node 22+. Setup now lists the exact v2.0.0 workflow package matrix by architecture, distinguishes live release-page authority from source metadata, identifies v1.0.19 as the prior upgrade baseline, and links the released CLI's no-sudo install/data-path guide. Replaced stale README screenshots with the current reproducible synthetic set and a real isolated packaged hosted-access capture.

- **Packaged desktop hosted web access Settings UX:** the stale packaged-desktop Server Connection placeholder in Settings > Data is replaced by a **Hosted web access** section rendered only when main-window runtime authority is present (Quick Capture shows nothing). The section displays local-server running status, the logical database location (never an absolute path), loopback port, and that desktop and hosted clients share one database. An off-by-default hosted toggle and exact Tailnet/MagicDNS hostname input use staged edits with an explicit **Apply** button; enabling without a hostname yields inline `role=alert` guidance; non-ASCII hostname tokens are rejected before any normalization with inline `role=alert` guidance and disabled Apply, and ASCII-only lowercasing (not Unicode folding) matches native `to_ascii_lowercase` so characters like the Kelvin sign are never silently accepted; applying/restarting disables controls with `aria-busy` pending status and blocks repeat activation; success updates the displayed config and served URLs without reload; failure preserves drafts with a retryable inline alert. Copyable `tailscale serve` command and served URL guidance come from `tailscaleServeCommand`/`servedUrls` with `role=status`/`role=alert` copy feedback. Full-admin token controls are masked by default with accessible reveal/hide, copy, and an inline two-step rotation confirmation (not `window.confirm`); rotation is awaited/single-flight, preserves safe state on failure, updates the token only from the returned native config, and never logs or persists the token; unknown-state recovery compares the recovered token against the pre-rotation token retained in memory (not the current shared authority, which may have been updated by an intervening hosted-access apply), and remains fail-closed unknown when that retained token is unavailable. An independent **Launch Junban at login** toggle loads with a layout-stable skeleton, awaits actual returned OS state, retains previous state with a retryable alert on failure, and explains login starts hidden in the tray while explicit Quit stops it. The `initialFocus="server-connection"` handoff focuses the hosted-access toggle after the lazy modal trap settles. Browser/source and Tauri-dev Server Connection behavior is unchanged.

- **Packaged desktop hosted-access authority:** native runtime config now migrates strict v1 port files to hosted-off v2 with exact bounded hostname authority and a monotonic generation. Hosted-off disables static serving; hosted-on still binds only loopback and admits only loopback/Tauri plus configured exact Hosts/HTTPS origins. Main-only restart-bound helpers change port/hosting and atomically rotate the full-admin token; Quick Capture receives only its limited connection response. Tauri autostart 2.5.1 adds independent exact `--hidden` login launch while manual single-instance launch reveals the app. The Settings card and real packaged Tailnet pass now exercise this authority end to end; Junban only displays—never executes—the Tailscale Serve command.
- **Packaged desktop storage authority:** production Tauri now starts one manifest-verified target-native Node 22/Hono server before importing the application graph, verifies its canonical `/api/health` route, and routes all renderer data access through its token-protected `127.0.0.1` API. The active database is AppData `ASF Junban/server/junban.db`; the legacy renderer-owned sql.js image is recovered, backed up, migrated once, and downgrade-guarded. `pnpm share:host:start` intentionally uses the same database under an exclusive owner marker, while repository development profiles remain isolated.
- Final accessibility hardening makes Filters & Labels edit/delete actions visible on touch and small layouts while preserving desktop hover/focus reveal; clamps Focus Mode to the dynamic viewport with vertical scrolling and stacked narrow-screen actions; exposes Focus Mode sub-task completion state as assistive text; and generation-fences overlapping lifecycle persistence retries so an older settlement cannot clear, rewrite, or steal focus from a newer failure.
- **Breaking transport error contract:** task, project, tag, section, template, and stats failures now share canonical typed error codes; Hono and Vite-inline expose the JSON envelope `{ error, code, details? }`, while direct adapters throw the transport-neutral typed error. Codes are `VALIDATION_ERROR`, `INVALID_JSON`, `INVALID_URL_ENCODING`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, and `INTERNAL_ERROR`; typed relation-cycle, duplicate-relation/project/tag, and task-restore conflicts now return HTTP 409, and daily stats require valid ordered `YYYY-MM-DD` bounds. Clients should branch on `code` instead of matching error text. Milestone 2 explicit API authentication is unchanged.
  - Packaged direct-service mutations in these domains now run through a runtime-scoped idempotency gateway. A sql.js mutation that committed in memory but whose file flush is pending preserves and returns its committed result while automatic persistence retry remains active; retrying with the same mutation identity retries only persistence and cannot duplicate a create or event.
- **Breaking v2 task mutation success and status contract:** resource creation and restoration use HTTP 201, no-content relation removal uses 204, and task delete/complete/update routes return exact transaction receipts needed for undo. Bulk complete/update/delete no longer return a bare task array or `{ tasks, relations }`; they return one compact top-level `{ results, completionDelta }`, `{ results, updateDelta }`, or `{ results, deleteDelta }` envelope. Each bulk delta appears once and is never duplicated on every task. Clients must migrate before using the v2 API.
  - Task mutations now require the versioned identity grammar `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` for explicit `Idempotency-Key` values. The issued-at epoch milliseconds may be at most five minutes ahead of server time. Use `generateOperationIdentity()` once per logical action and retain that exact value across uncertain retries; omission generates a fresh, non-deduplicating identity per invocation. Documentation distinguishes header-policy failures from grammar/clock failures and gives precise remote-client generation guidance.
  - Delete receipts now retain exact task rows, tag joins, comments, activity/history, relations, and reminder sidecar transitions in one shared delta; delete undo restores that delta transactionally and conflict-safely. Completion receipts retain exact generated-occurrence fields, tags, dependent state, nullable before/after transitions for deterministic generated-ID reminder audit, and every source/descendant reminder row around completion reconciliation, including unchanged cancelled or delivered audit. Update and bulk-update receipts now likewise retain exact before/after reminder rows for every changed task. Update undo validates complete task/reminder after-state before any write, restores task intent, reconciles once, and reinstates exact prior status, claims, attempts, retries/errors, delivery audit, and timestamps without duplicate delivery. Completion/update `reminderOccurrences` arrays are required even when empty, so omission is rejected before undo reconciliation. Completion undo removes only reminder rows proven absent before that execution and restores pre-existing authority byte-for-byte without reactivating old cancelled audit. Exact undo endpoints are `POST /api/tasks/completion/undo`, `POST /api/tasks/update/undo`, and `POST /api/tasks/delete/undo`; each accepts `{ delta }`, returns `Task[]`, and uses a new logical idempotency identity.
  - Relation add/remove retry identities are now owned by the mounted logical UI interaction instead of a module-global payload cache. Ambiguous retries reuse an identity, while inverse/new actions and remounts rotate it.
  - Durable task receipts reserve bounded worst-case result capacity before dispatch and survive storage/runtime recreation. `IDEMPOTENCY_OUTCOME_EXPIRED` means retained authority proves the old outcome is no longer replayable; `IDEMPOTENCY_OUTCOME_UNVERIFIABLE` means the action may have committed but no exact safe result can be returned; `IDEMPOTENCY_CAPACITY_EXCEEDED` is always pre-commit and is retryable only when existing receipt capacity may clear; `POST_COMMIT_DURABILITY_FAILED` means the domain change is already committed and persistence recovery must continue under the same identity. Task HTTP/Vite post-commit envelopes include the exact `committedValue`/transaction delta for applied UI and undo handling.
  - Idle retryable receipt identities now reserve zero bytes and atomically reacquire the full 32 MiB worst-case reservation on same-key redispatch; pending/in-flight work remains fully reserved. New and retryable identities run execution preflight before receipt reservation, pruning, or cutoff mutation, so definitive rejection leaves all retained authority byte-identical; admission then rechecks atomically to close cross-process races. Completed replay bypasses preflight. SQLite/sql.js migrations `0017_retryable_receipt_reservations` and forward correction `0018_receipt_physical_accounting`, plus Markdown receipt aggregate v3, deterministically normalize legacy mixed rows, expire stale/excess unresolved authority, and advance the fail-closed cutoff. Finalized JSON is counted once logically and by its exact nested escaped bytes physically; pending admission conservatively reserves its worst-case escaped form. All backends share the 64 MiB logical and 129 MiB physical row authority, while Markdown enforces a 130 MiB aggregate file ceiling and rejects an oversized file from stable metadata before reading it. Downgrading the application requires restoring the validated pre-migration database because older binaries are not compatible with the new retryable-row check.
  - New-input task tag lists are now limited to 100 trimmed names of 100 characters across create/update/bulk update, explicit tag creation, Junban/Todoist/text parsers, and generic imports; generic imports additionally allow at most 10,000 distinct normalized tag names. Receipt-only persisted snapshots remain legacy-compatible (including 101 tags and 101-character names), and recurrence copies existing tag identities without passing them through new-input limits. Bulk complete/update/delete allow at most 500 unique IDs and reject duplicates before mutation admission. Exact completion/update/delete candidates are size-checked inside their storage transaction, while conservative preflight includes existing reminder audit, possible reconciled rows, generated tag IDs/joins, recurrence/reminder sidecars, and descendant cascades. Completion now validates both its compact result and the exact full-task result of its eventual keyed undo before commit, so a completion that cannot remain durably undoable is rejected with `committed: false` and no retained pending receipt. Completion undo also validates its authoritative transaction-local restored result before its first write, closing post-preflight task-growth races. Completion, update, and delete undo schemas accept the full supported 15,000-row task delta through application, Hono, Vite, and direct parsing; Vite preserves split multibyte JSON by decoding buffered UTF-8 once. Delete preview, exact recapture, and undo now share one delta validator: a 15,001st task or over-limit sidecar rejects before delete writes/events/pending authority, while task-tag joins allow the full 1,500,000 byte-dominated boundary and byte-admissible receipts above the former 100,000 mismatch round-trip. Update-undo preflight sizes core's exact deduplicated before-task output rather than twice the request, and completion-state `updatedAt` accepts the same legacy string contract as task restore.
- Centralized raw settings, task comments, AI chat-session metadata/invalidation, and AI memories in typed application services shared by Hono, Vite inline, packaged direct UI, AI tools, and MCP callers. Services now own validation, transaction boundaries, privacy-preserving canonical outcomes, and post-commit invalidation events; transport adapters no longer save or emit these mutations themselves.
- **Breaking standalone authentication migration:** protected Hono and Vite-inline API routes now require an explicit `API_TOKEN`, including on loopback. `/api/session-token`, runtime-cookie bootstrap, `API_LOCAL_DEV_SESSION`, `API_ALLOW_UNAUTHENTICATED_LAN`, and client-side `VITE_API_TOKEN` support were removed; socket/Host/origin/forwarding metadata can no longer mint credentials through a local reverse proxy.
  - Browser/source developers set `API_TOKEN` in `.env` or the server shell and enter it at runtime under Settings > Data. Tauri dev is pinned to its local Hono dev backend and offers a token-only local backend control without accepting a renderer URL. LAN/self-hosted users must also add expected LAN IPs, MagicDNS names, or reverse-proxy hostnames to `API_ALLOWED_HOSTS` or `API_ALLOWED_ORIGINS`.
  - Security-relevant boolean environment variables now trim/case-normalize documented `true`/`false` values and reject malformed or undocumented values.
- **Breaking plugin-management hardening:** community plugins are trusted local code and remain disabled by default; enabling community-plugin mode now uses `POST /api/plugins/community-mode` instead of the generic settings write path.
  - Plugin registry documents now require schema `version: 2`; installable entries and direct install requests require the final archive's external SHA-256 digest before bounded extraction. Pre-v2 registries are rejected.
  - Direct plugin-management API clients must send `localConfirmation: "trusted-local-plugin"` when enabling trusted community-plugin mode, installing a community plugin, enabling/toggling a community plugin, or approving community-plugin permissions.
  - Node `vm` restrictions are documented as accident-reduction only, not a hostile-code sandbox boundary.
  - `PLUGIN_REGISTRY_URL` now selects a local path or public HTTPS registry, while `PLUGIN_DIR` and `PLUGIN_MAX_SIZE_MB` consistently configure discovery/install location and compressed archive limits across Hono and Vite-inline transports.
- Tightened Hono/Vite/API contract parity for malformed JSON, oversized request bodies, AI base URL validation, AI memory categories, community-mode request shape, voice routes, and representative project/tag/task import paths.
  - AI routes now use exact pathnames, one raw-segment decode, and canonical validation/error envelopes. Remote Hono and Vite-inline preflights explicitly allow `Idempotency-Key` alongside authentication headers.
  - Fingerprinted, bounded AI mutation/chat retention rejects changed-payload key reuse, joins concurrent duplicate chat streams behind one provider/tool/persistence run, and replays completed events. Foreground sends accepted before shutdown retain a scoped writer through drain/final persistence, while session generation tombstones prevent delayed switches or late writers from recreating deleted sessions.
- Allowed user-configured HTTPS AI base URLs for all built-in cloud provider default hosts while keeping cloud HTTP URLs, arbitrary domains, credentials, private addresses, and local-name hosts rejected.
- Hardened stored-secret encryption with `enc:v2` protected key material (`JUNBAN_SECRET_KEY`, local key file, or browser-origin random material) while keeping legacy `enc:v1` secrets readable; re-save AI credentials to upgrade old envelopes.
- Narrowed Tauri exposure with an explicit production CSP `connect-src` allowlist, AppData-scoped filesystem capability, and no arbitrary Remote Server controls in any desktop runtime. Production uses local-only direct services; `pnpm tauri:dev` is pinned to the isolated local Hono backend/profile selected by `VITE_USE_BACKEND=true`.
- Repository Node/backend commands load root `.env` without overriding shell values, while Vite restores native shell > local/mode files > root `.env` precedence. Coordinated backend/Vite dev graphs validate the same resolved backend config, and non-`VITE_*` secrets remain out of renderer assets. The installed CLI remains process-environment-only.
- Hardened trusted-local plugin boundaries with DNS-aware network egress checks and runtime Zod validation for plugin task/project/tag API inputs. Stable Plugin API v2 task writes preserve their documented public results: update/complete return a bare `Task`, delete returns `boolean`, and internal transaction deltas remain private. CLI `done --json` and `edit --json` likewise emit bare documented task objects while human output is unchanged.
- Collapsed final draft byte/provenance/freshness verification and publication into one protected no-checkout step with ETag/asset-metadata rechecks and blocking immutable-release/access-review activation guards; documented GitHub's residual non-atomic publication limitation.

### Added

- Added Phase 4 release-matrix verification for native Linux x64, macOS Intel/ARM64, and Windows x64/ARM64 (preview) runners. Every row now builds its exact Node 22/ABI 127 desktop-server artifact, runs staged, unified-runtime, packaged-runtime, and Rust gates before packaging, and verifies the final Linux DEB, pre-DMG macOS app, or Windows NSIS installer contains exactly one manifest-verified resource tree. Windows MSI is built but is not represented as bundle-resource verification. GitHub matrix evidence is pending its first execution.
- Added bounded desktop startup/crash recovery, explicit destructive pre-cutover restore with current DB/WAL/SHM archival, controlled complete-backup restart, main-window-only runtime credentials/recovery capabilities, parent-death containment, target-aware Tauri build/pre-bundle artifact verification, and packaged smoke/authority/renderer-gate coverage.
- Added a strict, separate complete-backup workflow (`junban-complete-backup`, version 1) with canonical checksum, exact supported-record inventories, authenticated `GET`/`POST /api/backup/complete`, bounded 16 MiB UTF-8 and 15,000-record-per-category admission, and empty/restore-ready atomic restore across SQLite, sql.js, and Markdown. Restore excludes host-bound secrets, permissions/trust grants, external plugin files, and live reminder claims; rejects imported receipt cutoffs or issuance times beyond the trusted five-minute future allowance; commits durable same-identity restore authority; and provides runtime-specific restart/reload recovery.
- Added Settings > Data separation between lossy Task transfer and Complete backup, accessible confirmation/download/restore controls, app-lifetime exact-byte retry state, and protected onboarding recovery into the restore control.
- Added 9+ remediation planning/review standards, coverage gates, Playwright smoke coverage in CI, plugin trusted-local-mode tests, local API auth/Host tests, storage recovery/migration tests, theme contrast tests, i18n foundation tests, and route-contract regression tests.
- Added sql.js/Tauri database recovery checks that validate final/tmp/backup candidates, quarantine invalid persisted databases, and refuse to overwrite corrupt data with an empty replacement.
- Added durable storage/migration/plugin/auth diagnostics that persist across restarts and surface through Settings > About logs. Public `/api/health` is now liveness-only and returns `{ ok: true }`.

### Fixed

- Remediated newly published high-severity `GHSA-mh99-v99m-4gvg` by forcing the official bounded `brace-expansion` 5.0.8 implementation through every npm path. A narrow versioned pnpm patch adapts only minimatch 3.1.5's legacy CommonJS import shape; machine-checked glob behavior, full lint, and both production/full audits guard the override until the ESLint toolchain no longer retains minimatch 3. Removed the deprecated `@types/tar` stub because tar 7 supplies its own types.

- Bound the `dev:full` Vite frontend explicitly to `127.0.0.1`, matching Playwright's readiness probe and eliminating deterministic GitHub Actions startup timeouts when Ubuntu resolves `localhost` to IPv6 first. Browser tests now wait on Hono's public `/api/health` route through the Vite proxy, preventing the first reset from racing backend startup.
- Kept actionable toast text and backgrounds fully opaque throughout their slide-in animation so moving a recovery notice into Focus Mode cannot restart a fade and create a transient WCAG contrast failure.
- Fixed packaged desktop recovery shells stranding explicit Quit/Restart when native shutdown readiness is unresolved. Native now records positive main-renderer bridge readiness and falls back to stopping its managed sidecar before exiting/restarting when no bridge is ready. An ambiguous `renderer_ready_for_shutdown` response retains the already-installed listener but blocks packaged runtime/application admission until Recovery Retry positively confirms readiness; retry reuses that one listener and still never imports direct services, sql.js, or the application graph.
- Fixed packaged upgrades from the historical sql.js database: migration metadata and the exact SQL inventory are now strictly read once into a bounded immutable snapshot; standard web and Drizzle journal schemas plus every row must be exact canonical prefixes. After the pre-mutation backup, one `BEGIN IMMEDIATE` transaction re-reads both journals, recovers an absent or empty native journal only from valid web authority, and applies the same snapshot's suffix with bound journal writes. Healthy native prefixes may extend older web prefixes, while malformed, gapped, future, unknown, or conflicting states fail closed and later resource replacement cannot change authorized SQL. Full current images no longer replay migration `0000` into existing tables. The unified runtime inventory assertion compares the exact flat inventory independently of JSON key insertion order while retaining checksum and value/shape equality.
- Hardened packaged pre-cutover recovery and shared AppData ownership: explicit restore now runs through a manifest-verified, token-free one-shot process that acquires the same exclusive SQLite guard as desktop/served ownership before any database mutation; a synced hash-bound transition makes DB/WAL/SHM archival and publication restartable, safely recreates bounded plain partial recovery temporaries only from hash-verified authority, and rejects unsafe or tampered artifacts; bounded stale/partial diagnostic owner markers no longer rely on PID liveness after the SQLite guard proves exclusivity.
- Updated `tar`, `fast-uri`, `sharp`/libvips, Hono and its Node adapter, `postcss`, `protobufjs`, `body-parser`, `brace-expansion`, `js-yaml`, and `shell-quote` to patched releases after the final production and development dependency audits identified newly published denial-of-service, path-handling, URI-canonicalization, and PostCSS source-map auto-loading path-disclosure advisories (`GHSA-r28c-9q8g-f849`). PostCSS is a direct development/build dependency; this remediation does not imply runtime production exposure. The remaining MCP SDK adapter edge is narrowly overridden from `@modelcontextprotocol/sdk@1.29.0` to `@hono/node-server@2.0.11`; a bounded loopback streamable-HTTP `initialize` compatibility test exercises the forced adapter while Junban's supported MCP transport remains stdio. Re-evaluate or remove this version-scoped override when upgrading the MCP SDK.
- Retained `RUSTSEC-2024-0429` / `GHSA-wrw7-89jp-8q8g` as a bounded Linux-desktop `tolerable_risk`, not a fix or reachability exemption: current Tauri 2.11.5 resolves GTK 0.18.2, which requires `glib ^0.18`, while patched glib begins at 0.20. Re-review on every Tauri update or patched upstream path; the machine-checked exception still expires 2026-10-12.
- Recovered authenticated hydration after token rotation with an actionable Server Connection path from Welcome; onboarding completion remains unpersisted until the ordered settings handoff and successful connection.
- Routed Node structured diagnostics, info, warning, and error logs to stderr so CLI `--json` stdout remains one machine-readable document without changing human mode.
- Unified browser/process-local calendar-day classification for floating dates and instants, removed ISO-prefix truncation from calendar consumers, and made monthly recurrence preserve its original day anchor with short-month clamping and timezone-neutral floating dates.
- Fenced browser speech recognition by generation and abort during stop, unmount, and teardown; permission denial now exposes an accessible alert and late transcripts cannot auto-send.
- Kept accessible semantic accent roles available in older Safari/WebKit and Tauri WebViews by defining contrast-safe Light/Dark/Nord fallbacks before guarded relative-OKLCH enhancements; persisted raw accents no longer overwrite semantic hover fallbacks, and the production build verifies both CSS branches survive bundling.
- Closed final saved-filter recovery races: retained updates now compare exact intended field patches against their queue-time base, preserve disjoint newer fields, and visibly reject overlapping changes; exact retry busy state survives view remount, blocks discard atomically, and repairs focus when reconciliation removes a focused Retry, Edit, or Cancel control.
- Kept Vite service bootstrap/migration resolution inside canonical operation response handling, and limited `INVALID_JSON` to explicit request-body parsers so internal or corrupt stored JSON `SyntaxError` failures remain masked `INTERNAL_ERROR` responses.
- Replaced message-based conflict inference with typed domain/application error codes, including an explicit `ConflictError` for relation cycles.
- Made AI configuration one atomic, browser-compatible application service across Hono, Vite inline, and packaged direct mode: secrets are validated/encrypted before commit, direct success waits for durable flush, and one redacted invalidation follows commit without partial provider changes.
- Made AI chat, memory, session, and configuration mutations request-identity safe across interleaved whole-image flushes. Committed outcomes remain retained until their original caller acknowledges success, so fail A -> succeed B -> retry A cannot duplicate messages/events, rerun providers/tools, or overwrite B.
- Fixed chat deletion to retire and drain every session-scoped foreground/background writer, including detached one-message streams after new/switch. Definitely pre-publication failures may restore state, while published or ambiguous cleanup failures never reactivate a deleted session; sql.js published-save cleanup can recover in-process on the next flush.
- Enforced the effective advertised tool allowlist again at execution time and gave background memory extraction a recall/save-only registry facade, denying destructive and plugin tools returned outside that contract.
- Preserved flattened AI validation details, shared the inferred `AiConfigUpdate` type (including nullable `baseUrl` and the auth enum), and made Vite AI/settings/comments handlers catch promises synchronously inside a masked canonical bootstrap/error mapper.
- Moved provider credentials, auth normalization, executor/tool-context construction, session restore, and chat switch/start behind one shared service, and added runtime tracking so shutdown/cancellation cannot drop accepted memory-extraction writes.
- Made `VITE_API_URL` source clients report their effective environment-managed Remote Server URL read-only in Settings, preventing a false “Local only” state and documenting the required env removal/restart to return local; access tokens remain runtime localStorage-only.
- Fixed PATCH schemas so update requests no longer materialize create-time defaults or reset unrelated task/project/template fields.
- Guarded destructive test-reset endpoints so they are unavailable outside test/E2E modes.
- Corrected SQLite foreign-key actions with migration `0010_equal_the_call`, added targeted indexes, and hardened native/web migration validation with post-migration foreign-key checks.
- Made task/tag mutations atomic across SQLite/sql.js and improved Markdown rollback recovery so failed imports and interrupted restores do not leave orphaned tags or partial metadata.
- Improved Markdown storage parity for iterative 15,000-task hierarchy deletion/undo, O(1) comment/activity identity lookup, batched task sidecar persistence, relation and metadata persistence, tag/project cleanup, and task-template project delete behavior. Delete preview and in-transaction execution now capture task tags, comments, activity, relations, and reminders in bounded batches; exact undo validates one authoritative ownership index and uses batched restoration instead of per-task reads/writes. Cyclic hierarchy restore now stages unresolved internal parents and restores them only after every task exists, transactionally on Markdown and in bounded `CASE` batches on SQLite/sql.js; divergence leaves no partial files/rows and replay returns the exact retained result. Reserved bounded receipt authority no longer consumes the user-file ceiling, so durable cleanup deletion remains dispatchable at capacity. SQLite/sql.js task-ID hydration and adjacent read/write paths use deterministic host-safe chunks; instrumented 15,000-task durable delete/undo and 32,768-task completion regressions protect statement and variable limits.
- Made completion undo conflict when an absent deterministic generated-occurrence ID has a different task owning the same recurrence source, when the generated occurrence has child/subtask dependents, or when exact source/descendant reminder audit diverges. Exact cancelled and delivered rows are retained even when completion leaves them unchanged, preserving duplicate-delivery history and preventing undo reconciliation from reactivating old cancelled audit on both storage backends. Its final exact-result validator now runs against transaction-local task contents before any delete/update, so a result that grows beyond 32 MiB after preflight rejects without task writes, events, or committed receipt authority.
- Replaced recursive completion cascades with deterministic iterative enter/exit traversal, preserving recurrence/delta/event order at 15,000-task depth and reconciling reminders once per outer completion transaction. Completion now rejects a 15,001-task changed closure before task writes while retaining keyed 15,000-task completion/undo, and recurring completion/undo batches task-owned reminder, relation, comment, activity, tag, and parent authority instead of rescanning it per generated occurrence. Same-millisecond single/bulk updates now produce an empty undo delta and no task event when both task and reminder state are unchanged; reminder-only reconciliation changes retain an explicit, idempotent exact transition.
- Made Markdown `_chat` and `_task_meta` filenames use injective full-ID tokens, with locked/journaled legacy migration and fail-closed case-fold ownership checks that preserve case-distinct IDs without overwriting existing data.
- Fixed Vite dev plugin RPC parity for the built-in timeblocking plugin so `updateSlot` and `deleteSlot` behave like the Hono API route.
- Improved modal/dialog focus management, route-change focus, mobile bottom-nav keyboard behavior, plugin safety dialog semantics, and theme contrast tokens.
- Closed remaining UI accessibility gaps: pending toast/Focus Mode actions now guard every dismissal/navigation/unmount path with stable retry identity and focus recovery; Focus Mode keeps N/P/Escape available from focused buttons while preserving native Space and nested-modal ownership, moves focus before disabling pending controls, and traps Tab on a stable fallback when no child is enabled; saved-filter deletion restores focus deterministically, announces a bounded polite status, retains both management/sidebar entries on definite pre-commit failure, and removes the shared My Views entry immediately after acknowledged or committed-persistence-pending application. App-wide saved-filter writes are serialized as semantic add/update/delete operations evaluated against the latest applied snapshot; requested and applied generations are separate, older applied results publish before newer attempts, and a later pre-commit failure cannot suppress them. Exact committed-pending snapshots and guidance now survive management remount, direct **Retry save** acknowledgement clears every mounted warning, and fetch mode never replays the domain mutation without a supported exact retry. Successful add focuses and announces the new navigation action, Cancel/Escape restores **Add filter**, and failed retry controls remain focus-stable through settlement. Definitive pre-commit add/update/delete failures now retain their semantic descriptor, editable draft, compare-and-set base, and bounded URL-sanitized error at app lifetime when the submitting view unmounts; remount exposes focused Retry, Edit, and Cancel recovery, while queued retry re-evaluates current authority and newer applied mutations reconcile or explicitly conflict instead of duplicating, overwriting, or resurrecting filters. Sidebar/project/filter disclosures expose complete state/control relationships; and all content-bearing accent utilities use dynamic semantic action, foreground, hover, boundary, and focus roles across every exposed/acquired hex color, built-in themes, and forced-colors mode.
- Recovered first-run onboarding through Server Connection settings: when the finish step fails, the wizard offers **Open Server Connection settings**, keeps completion unpersisted, performs an ordered non-inert handoff to Settings > Data, and restores the still-uncompleted wizard after Settings closes. A one-shot lazy-content focus targets **Remote server** for fresh local browser configuration or the token input when already visible, then resets so normal Settings openings keep standard focus. The token remains user-entered and is never embedded or logged.
- Made reminder mutations use `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` identities with a five-minute future allowance, body-first Hono/Vite parsing, direct-input parity, generic header-policy errors, canonical grammar/clock errors, and runtime-validated success payloads. Lost, rejected, or malformed-2xx outcomes retain the same key/ack; received-but-locally-stale acquire/renew responses rotate their settled key but withhold local authority until a fresh authoritative round trip.
- Reversed recurring completion from the exact retained action/receipt: concurrent completion execution/replay for one retained action joins a single in-flight `perform()`, ambiguous completion outcomes replay the same key before exact undo, same-session undo removes only execution-owned generated work, and `UndoManager` discards receipt/delta/key ownership when neither 50-entry history stack retains the action. After reload, the conservative fallback reopens only the source and preserves generated occurrences.
- Made Daily Planning and Daily Review root-body portal dialogs above Sidebar and below nested `z-50` modals, with topmost focus/Escape ownership and full-shell pointer blocking. Pending saves block backdrop/Escape, route/history navigation, and `beforeunload`; unresolved state/errors remain mounted and rejection focuses the initiating retryable action, with short-viewport/200% zoom reflow and scroll coverage.
- Made Calendar Day and Week cards noninteractive with valid phrasing content and sibling named native Open/Complete controls; explicit transitions respect reduced motion, targets are at least 24px (32px Day/mobile), and awaited single-flight completion is disabled/`aria-busy`, treats applied-persistence-pending as applied, and retains a focused local retry. Accessibility coverage asserts semantics, labels, targets, stable descriptions, and no axe findings.

## [1.0.19] — 2026-06-29

### Changed

- Clarified Linux install/update guidance so the AppImage path is documented as the supported in-app update channel and package-manager installs are manual/admin update paths.
- Strengthened release asset verification so publishing fails when an advertised platform installer, updater artifact, updater metadata, or CLI tarball is missing.
- Added RPM guidance to the main install table and verified updater metadata contains every required platform entry before publishing.

### Fixed

- Updated the pinned `undici` override to a patched release so full dependency audits pass.
- Made CLI help/version output avoid bootstrapping storage, preventing `junban --help` from creating a SQLite database or printing backend logs before usage.
- Fixed TypeScript/Zod compatibility for plugin dependency manifests and TypeScript path aliases.
- Bundled VAD ONNX model files with the web/Tauri build so packaged voice activity detection can load its local model assets.
- Bundled the Linux AppImage media framework so packaged voice/audio features can resolve WebKit/GStreamer media components.

## [1.0.18] — 2026-06-17

### Fixed

- Recorded and displayed native updater install/relaunch errors instead of collapsing them into a generic update-check failure, including a macOS DMG install-location hint.

## [1.0.17] — 2026-06-16

### Added

- Added native tray/menu-bar actions for showing, hiding, and quitting Junban.

### Changed

- Restored the tray/menu-bar icon to the regular Junban logo PNG instead of a macOS template mask.

### Fixed

- Made close-to-background behavior consistent across desktop platforms so tray actions can restore the main window after it is closed.

## [1.0.16] — 2026-06-16

### Fixed

- Bundled the sql.js WebAssembly database asset through Vite so packaged Tauri builds load the real WASM binary instead of a root-relative fallback response.

## [1.0.15] — 2026-06-16

### Fixed

- Marked the native desktop tray/menu-bar icon as a macOS template image so it remains visible in light and dark menu bars.

## [1.0.14] — 2026-06-16

### Fixed

- Avoided probing the bare Tauri AppData directory during packaged startup so macOS filesystem scope checks only touch the database file path.

## [1.0.13] — 2026-06-15

### Added

- Added a native desktop tray/menu-bar icon that restores the main Junban window after it has been hidden.

### Fixed

- Allowed the packaged Tauri app to access its historical `AppData/ASF Junban` directory itself, fixing the macOS `forbidden path` database startup error.

## [1.0.12] — 2026-06-15

### Added

- Added a copyable in-app diagnostics log in Settings -> About and error boundaries so users can share captured frontend errors in bug reports.
- Restored CLI tarball packaging with `pnpm build:cli`, npm `bin` metadata, and a required `junban-cli.tgz` release asset.

### Changed

- macOS release builds no longer require Apple Developer signing/notarization while Junban is self-distributed for local use.
- Renamed the desktop bundle display name to `Junban` so macOS Command-Tab shows the product name without the ASF prefix.

### Fixed

- Fixed packaged Tauri runtime detection by recognizing Tauri v2 globals, preventing self-contained desktop builds from falling back to browser `/api` fetches.
- Fixed macOS window close behavior so closing the main window hides it in the background and reopening from the Dock restores focus.

## [1.0.11] — 2026-06-15

### Added

- **DevOps hardening** — graceful shutdown (SIGTERM/SIGINT) with plugin unload, uncaught exception handlers, Husky + lint-staged pre-commit hooks, `.nvmrc` for Node 22, Dependabot config, `.github/SECURITY.md` vulnerability reporting policy
- **OpenRouter model filtering** — model dropdown dynamically filters to tool-capable models only (via `supported_parameters.includes("tools")`), sorted alphabetically with clean display names
- **API key encryption** — AES-256-GCM encryption for API keys at rest
- **Plugin system** — production-ready loader, sandbox, CLI scaffolding, lifecycle tests, API docs
- **Swarm audit** — 10-round automated code quality audit with all fixes applied

### Changed

- Switched the repository release model to tag releases directly from `developer`; feature and fix work now branches from and opens pull requests into `developer`.
- Removed `.swarm/` audit artifacts and `.mcp.json` from git tracking
- Updated all README screenshots to reflect current UI state

## [1.0.0] — 2026-02-28

First stable public release after extensive sprint work, broad test coverage, and a large feature set.

### Added

- **Core task management** — CRUD, sub-tasks, recurring tasks, priorities (P1–P4), due dates with time, reminders, descriptions, comments, activity tracking
- **Natural language input** — `buy milk tomorrow 3pm p1 #groceries +shopping` parsed via chrono-node + custom grammar
- **Project & tag system** — project sections, tag colors, filtering by any combination
- **Dual storage backends** — SQLite (default, via Drizzle ORM) and Markdown files with YAML frontmatter, sharing the same `IStorage` interface
- **AI assistant** — sidebar chat with built-in tools for task/project/tag CRUD, reminders, task breakdown, duplicate detection, overcommitment checks, pattern analysis, workload detection, smart organization, energy-based scheduling, daily planning, productivity stats
- **LLM providers** — OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, and OpenAI-compatible; pluggable pipeline with middleware (retry, timeout)
- **Voice I/O** — adapters for Browser Speech API, Groq (Whisper STT + PlayAI TTS), Inworld AI TTS, Whisper local STT, Kokoro local TTS (Web Worker), Piper local TTS
- **Voice call mode** — hands-free AI conversation with VAD (voice activity detection), smart endpoint detection, grace period buffering
- **Plugin system** — Obsidian-style: manifest validation, sandboxed execution, lifecycle hooks, command/panel/view registration, per-plugin settings and storage, community registry
- **Built-in Pomodoro plugin** — example plugin demonstrating the full API
- **MCP server** — tools, resources, and prompts exposed over stdio for Claude Desktop and custom AI agents
- **CLI companion** — `junban add`, `junban list`, `junban done`, `junban edit`, `junban delete`
- **Views** — Inbox, Today, Upcoming, Project, Board (Kanban), Calendar (month/week/day/agenda), Eisenhower Matrix, Stats dashboard, Completed, Cancelled, Someday, Filters & Labels, individual task pages
- **UI features** — command palette (Ctrl+K), global search, keyboard-first navigation, drag-and-drop reordering, bulk operations, focus mode, responsive mobile UI (bottom nav, drawer, FAB), markdown descriptions
- **Settings** — tabs for general preferences, appearance, features, AI, voice, plugins, templates, keyboard shortcuts, data, and about
- **Themes** — light, dark, Nord; CSS design token system with custom theme support
- **Sound effects** — Web Audio API feedback for task create/complete/delete/reminder with per-event toggles
- **Undo/redo** — full stack for task mutations with UI integration
- **Data portability** — export to JSON, CSV, Markdown; import from Todoist JSON and plain text
- **Tauri desktop app** — cross-platform (macOS, Windows, Linux) with auto-updater
- **Workload capacity bar** — Today view shows estimated time vs daily capacity
- **Project progress** — completion ring in project header, mini progress bar in sidebar

### Changed

- Rebranded from "ASF Docket" to "ASF Junban" (Sprint 23) — all identifiers, DB filenames, localStorage keys, CLI commands updated
- Replaced raw `AppServices.queries` with `IStorage` abstraction (Sprint 11) for dual-backend support
- Structured logger (`createLogger`) replaces raw `console.log` across voice subsystem

### Fixed

- Task undo-delete now preserves all fields including tags, comments, and activity
- Undo-complete clears `completedAt` timestamp
- `[BLANK_AUDIO]` from STT filtered before sending to AI
- Voice call mode prevents duplicate auto-speak via `voiceCallActiveRef`
- Markdown backend sorts YAML frontmatter keys alphabetically for git-friendly diffs

[Unreleased]: https://github.com/Artificial-Source/Junban/compare/v2.1.1...HEAD
[2.1.1]: https://github.com/Artificial-Source/Junban/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/Artificial-Source/Junban/compare/v2.0.8...v2.1.0
[2.0.8]: https://github.com/Artificial-Source/Junban/compare/v2.0.7...v2.0.8
[2.0.7]: https://github.com/Artificial-Source/Junban/compare/v2.0.6...v2.0.7
[2.0.6]: https://github.com/Artificial-Source/Junban/compare/v2.0.5...v2.0.6
[2.0.5]: https://github.com/Artificial-Source/Junban/compare/v2.0.4...v2.0.5
[2.0.4]: https://github.com/Artificial-Source/Junban/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/Artificial-Source/Junban/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/Artificial-Source/Junban/compare/v2.0.1...v2.0.2
[2.0.0]: https://github.com/Artificial-Source/Junban/compare/v1.0.19...v2.0.0
[1.0.0]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.0
[1.0.11]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.11
[1.0.12]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.12
[1.0.13]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.13
[1.0.14]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.14
[1.0.15]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.15
[1.0.16]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.16
[1.0.17]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.17
[1.0.18]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.18
[1.0.19]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.19
