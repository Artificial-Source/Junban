# Native packaging and self-update without Tauri

Question: can the native Slint app be packaged and updated on all five shipped targets (Linux x64 deb, Windows x64 and ARM64 NSIS, macOS ARM and Intel dmg) without Tauri's bundler?

Answer: **yes, with one product decision and three real risks.** cargo-packager (as a build tool only) plus a roughly 200-line signed updater in `junban-native` built, installed, updated A→B (0.1.90 → 0.1.91) and relaunched on the four hosted runners listed below with no Tauri code. The fifth target, macOS Intel, did not run to completion: its `macos-15-intel` job sat queued for over five hours behind the shared runner limit and was cancelled by a later push. [INFERENCE] It should behave like macOS ARM (same code path, same `.app` swap), and the first CI run built, scanned and installed its dmg before the harness bug below, but its A→B update is **unproven**. The three risks are Windows ARM64 NSIS, macOS Developer ID signing and notarisation (not exercised: no certificate), and Windows CJK fallback (a visible bug in the screenshots).

Nothing here is released. Every package is built and installed on a disposable GitHub-hosted runner. Update signatures use a key that is generated for one run and deleted before the installed app ever sees an offer. No production key, release or tag was used or created.

## Per-target verdict

CI run [48181284642](https://github.com/Artificial-Source/Junban/actions/runs/48181284642) (commit `b96fbed5`; later commits only merge `native-pilot-final` and `main`, and CI for them runs at merge time; the first run, `6c6d0b58`, failed only on test-harness bugs, listed under "What the first CI run found"). Machine-readable results are in the per-target folders next to this file (`update.json`, `package.json`, `fonts/`).

| Target | Format | Runner | Package | Installed | Installs and starts | Update A→B | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| x86_64-unknown-linux-gnu | deb | ubuntu-24.04 | 24.5 MiB | 60.4 MiB | yes | **passed**: `dpkg -i` through sudo; B reopened, window visible, reports 0.1.91 | **Works.** Update needs administrator rights (pkexec on a desktop, passwordless sudo when unattended) |
| x86_64-pc-windows-msvc | NSIS, per-user | windows-2025 | 17.7 MiB | 59.2 MiB | yes | **passed**: passive installer `/P /R`; B reopened, window visible | **Works.** Unsigned: SmartScreen warns |
| aarch64-pc-windows-msvc | NSIS, per-user | windows-11-arm | 16.2 MiB | 53.4 MiB | yes, installed executable is a native `aarch64` PE | **passed**, same steps | **Works on the hosted runner, risk R1** |
| aarch64-apple-darwin | dmg, ad hoc signed `.app` | macos-15 | 20.9 MiB | 48.6 MiB | yes | **passed**: `.app.tar.gz` swapped beside the bundle without administrator rights; B reopened, window visible | **Works, but only unsigned/ad hoc, risk R2** |
| x86_64-apple-darwin | dmg, ad hoc signed `.app` | macos-15-intel | not run | | | | **Unproven.** Built and installed in the first run (`Desktop packages` also passed for it); the A→B job was queued 5 h and cancelled. Re-run `Native packages` to finish |

Every target also passed: `cargo test -p junban-native` (signature, version and feed rules), the package scan, the SBOM and in-toto recomputation, and the three negative update cases (empty feed changes nothing; a tampered download is refused with A byte-identical; B's signature offered as 0.1.92 is refused with A byte-identical). The throwaway key was deleted before A saw the first offer. The SPDX SBOMs (about 300 KB each) are in the CI artifacts, not here.

## Tool choice

| Option | Formats we need (deb, dmg, NSIS) | Updater | Verdict |
| --- | --- | --- | --- |
| [cargo-packager](https://github.com/crabnebula-dev/cargo-packager) 0.11.8 (Nov 2025; commits Dec 2026) | All three, plus AppImage, pacman, WiX ([README](https://raw.githubusercontent.com/crabnebula-dev/cargo-packager/main/README.md)) | [cargo-packager-updater](https://docs.rs/cargo-packager-updater/0.2.3/cargo_packager_updater/) 0.2.3 (Jul 2025): NSIS, WiX, AppImage and `.app` only, **no deb** | **Use the packager**, as a build tool only |
| [cargo-bundle](https://crates.io/crates/cargo-bundle) 0.12.0 | deb, rpm, AppImage, `.app`, experimental MSI; no dmg, no NSIS | none | No: misses two of our three formats |
| [dist (cargo-dist)](https://axodotdev.github.io/cargo-dist/book/installers/index.html) 0.34.0 | Shell, PowerShell, npm, Homebrew, MSI; dmg/`.app` is an open request ([#24](https://github.com/axodotdev/cargo-dist/issues/24)); no deb or NSIS | [axoupdater](https://crates.io/crates/axoupdater) reruns its own installer scripts | No: built for command-line tools, and its release flow creates GitHub Releases |
| [Velopack](https://docs.velopack.io/packaging/overview) 1.2 | Its own `Setup.exe`, macOS `.pkg`, Linux AppImage only ("There is no setup/installer package for Linux") | Built in, with delta updates | Not now: replaces deb, dmg and NSIS, so it is a product decision, not a drop-in |
| Plain platform tools (`dpkg-deb`/[cargo-deb](https://github.com/kornelski/cargo-deb), `makensis`, `hdiutil` + `codesign`) | All, by hand | none | Fallback: cargo-packager is a thin, readable wrapper over exactly these, so we can drop to them per format if it stalls |

**Why our own updater instead of cargo-packager-updater** (read in source, `cargo-packager-updater-0.2.3/src/lib.rs`):
- It cannot install a deb, our only Linux format.
- Its signatures are not bound to a version: cargo-packager signs with the trusted comment `timestamp:…\tfile:…` (`cargo-packager-0.11.8/src/sign.rs`). A feed could relabel an old signed build as new. Tauri's `requireSignedVersion`, which the current desktop requires, exists to stop exactly that.
- It brings a second HTTP stack (reqwest 0.12 next to the workspace's 0.13), `thiserror` 1 and `minisign-verify` 0.2.
- On Windows it panics if the installer cannot start, and on macOS it asks for an administrator password through an AppleScript string built from paths.

`crates/junban-native/src/update.rs` (about 200 lines without tests) keeps the parts the Tauri desktop relies on today: HTTPS feeds, plain HTTP only from this machine for tests, no redirects, a download location bound to the feed, a minisign signature that must name the offered version, and on Linux a dpkg control check (package, version, architecture) before anything is installed. It uses only crates already in the lockfile (`minisign-verify` 0.3, `reqwest` 0.13, `semver`, `base64`, `tempfile`). The throwaway test signer is an example program (`crates/junban-native/examples/sign-update.rs`) using the reference [`minisign`](https://crates.io/crates/minisign) crate as a dev-dependency; it never ships.

Signatures use the same minisign format as Tauri's updater, so a future Tauri-to-native cutover can keep one signing key, provided the native feed keeps requiring the version in the trusted comment.

## What CI proves on each target

`.github/workflows/native-packages.yml`, job `package`, per target:
1. `cargo test -p junban-native`: only the signed bytes and the named version are accepted; feed locations; Linux package control fields.
2. `native_package.py`: build, package with cargo-packager, scan the expanded package with `scan.py`, install it with `install.py`, and prove the installed executable is the packaged one.
3. `native_provenance.py`: unsigned SBOM and in-toto statement, created and then independently recomputed (reuses `provenance.py`).
4. `native_fonts.py`: four Today tasks with Chinese, Japanese, Korean and emoji titles, screenshot in light and dark with the system's own fonts.
5. `native_update.py`: build A (0.1.90) and B (0.1.91) trusting a throwaway key, sign B, delete the key, install A, then through the private `feed.py`:
   - an empty feed changes nothing;
   - a tampered download is refused and A stays byte-identical;
   - B's signature offered as 0.1.92 is refused and A stays byte-identical;
   - a valid offer installs B, which reopens and shows its window, and reports 0.1.91.

## What the first CI run found

Run [47982497307](https://github.com/Artificial-Source/Junban/actions/runs/47982497307) on `6c6d0b58` failed on three test-harness defects, none of them in the packaging or the updater, and Windows already passed there: (1) `native_update.py` expanded the new package into a scratch folder that did not exist yet (`dpkg-deb`, `hdiutil mount` both failed); (2) `native_fonts.py` read `SystemRoot` on macOS because a dict literal evaluated every platform's roots; (3) the dependency-lock stamp in `public/licenses/THIRD-PARTY.txt` no longer matched `Cargo.lock` after adding the signer's dev-dependency, so the existing Tauri `Desktop packages` jobs failed. `b96fbed5` fixes all three, and the Desktop packages jobs and all Native packages jobs except the one noted in the table pass.

## Fonts

Four Today tasks (Chinese, Japanese, Korean, emoji) rendered by the app with the system fonts, light and dark, in each target's `fonts/`. What the screenshots show:

| Target | Chinese / Japanese / Korean | Emoji | Verdict |
| --- | --- | --- | --- |
| Linux (runner image) | All rendered. `fc-match` picks Noto Sans CJK SC, Droid Sans Fallback for `lang=ja` and Noto Sans CJK KR | Noto Color Emoji, colour | Works only because the runner has `fonts-noto-cjk` and `fonts-noto-color-emoji`. The deb does not depend on any font package |
| Windows x64 and ARM64 | Latin, Japanese, Korean and Traditional Chinese render. **Simplified-only characters 议 and 备 are blank** (`회의 준비 · 会 准 · 会議の準備`), so Slint falls back to a Japanese font that lacks them even though `msyh.ttc` is installed | Segoe UI Emoji, colour | **Bug (R3)** |
| macOS ARM | All rendered (`Hiragino Sans GB.ttc` is in the font folder; `PingFang` is not listed there, so which system font drew the simplified glyphs was not recorded) | Apple Color Emoji, colour | Works. Emoji spacing is a little tight |

Screenshots are taken at the runners' native 1x scale; the owner's request for 2x capture applies to future browser captures, which this spike did not make.

## Signing and notarisation (not done; requirements)

- **macOS**: CI signs ad hoc (`codesign -s -`). An ad hoc app opened from a browser download is blocked by Gatekeeper, so distribution needs a Developer ID Application certificate (Apple Developer Program, USD 99/year), hardened runtime (cargo-packager already passes `--options runtime`), a secure timestamp, `notarytool` submission and stapling. cargo-packager runs `notarytool` itself when `APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` or `APPLE_API_KEY`/`APPLE_API_ISSUER`/`APPLE_API_KEY_PATH` are set; `native_package.py` deliberately strips every `APPLE_` variable.
- **Windows**: packages are unsigned, so SmartScreen warns on first download. Distribution needs an Authenticode certificate (OV/EV, or Azure Trusted Signing) through cargo-packager's `windows.certificateThumbprint` or `windows.signCommand`; the NSIS uninstaller is signed by the same command.
- **Linux**: the deb is not GPG-signed (same as today). Updates are authenticated by the minisign signature, not by apt.

## Open risks

**R1. Windows ARM64 NSIS.** It worked end to end on `windows-11-arm`: package built, installed, updated, relaunched, and the installed `junban-native.exe` is an `aarch64` PE. But the installer itself (`junban-native_0.1.0_arm64-setup.exe`) has an `i386` PE header (0x14c), as the x64 one does: it is the standard 32-bit NSIS stub running under Windows' x86 emulation. That works through Windows' x86 emulation on Windows 11 ARM64, but it means the installer is not a native ARM64 program, and cargo-packager's NSIS ARM64 support is relatively young (0.11.x). Both the packager and the NSIS toolchain are downloaded at build time. Mitigation if it ever fails: build the installer with `makensis` directly (the fallback in the tool-choice table). Not checked: a physical ARM64 device, Windows 10 ARM, a locked-down corporate machine.

**R2. macOS signing and notarisation.** Not exercised: there is no Developer ID certificate here and the workflow deliberately blocks `APPLE_*` variables. What we proved is only that the unsigned (ad hoc) `.app` can be built, installed, swapped in place by the updater and relaunched on a runner. Open risks: (a) the updater swaps the bundle with `tar` and a rename; a downloaded, quarantined, notarised bundle must keep its signature and stapled ticket through that swap, which we have not tested, (b) [INFERENCE] Gatekeeper translocation: an app launched straight from a quarantined download or mounted dmg may run from a read-only randomised path, where the updater refuses ("can only update itself when opened from its application bundle"), (c) the tarball signature protects against tampering but the new bundle also needs a valid Apple signature, so release builds must sign and notarise the `.app` before it is tarred, and (d) cost and time: USD 99 per year plus notarisation latency in CI. cargo-packager signs and notarises itself, which removes custom scripting, but only a dry run with a real certificate will tell.

**R3. CJK and emoji fonts.** Windows: simplified-Chinese-only characters are missing in the screenshots on both architectures (see Fonts), a user-visible defect unrelated to packaging; the fix is in font fallback, for example a script-aware fallback list (Microsoft YaHei before Yu Gothic for `zh-CN`) in the Slint renderer settings or the text run, not in the package. Linux: the deb must either depend on or recommend a CJK and an emoji font (`fonts-noto-cjk`, `fonts-noto-color-emoji`), otherwise a minimal install shows tofu. macOS is fine.

**R4. Linux update needs privileges.** A deb install is administrative by nature; unattended machines need passwordless sudo, desktops get a polkit prompt. Anyone who prefers no prompt needs an AppImage, which cargo-packager can build and `cargo-packager-updater` can update, but that is a different distribution format.

**R5. Smaller notes.** The updater and its feed are ours to maintain (about 200 lines plus tests), whereas Tauri's was a library. The feed must keep the version in the minisign trusted comment. cargo-packager 0.11.8 is pinned and installed with `cargo install` in CI (about 3 to 4 minutes of compile). cargo-packager fails when the build directory is a temp directory with a relative `icons` path, which is why the script writes an overlay config with absolute paths. No production key, release or tag exists.
