# Shipped voice component guard

Run `python3 -B scripts/desktop-package/voice_guard.py dist` after a production build. Add `--tauri` to check the configured local `build.frontendDist` too. The desktop prepare hook does both. This is a known-component detector, not a license opinion or proof against arbitrary code transformations. It does not prohibit Kokoro, ONNX, CMUdict, or words in settings and notices.

## What was actually inspected

- **Hosted `dist/`:** Exit 1 on `d5537aa487`; 21 named files, including the two Kokoro chunks carrying the worker, its entry point, Piper WASM/data, loaders and manifest references. No notices counted. `ci.yml` scans the production build before the isolated QA build.
- **Linux x86-64 DEB:** Raw-extracted DEB SHA-256 `782e671cdea9faa4b952d4383925916b48b8c56f3b23f5ba7c9343b0e286bf8d`: the same 21 files under `usr/lib/Junban/dist/`. `desktop.yml` checks the full raw extraction, including control files, before installation.
- **Tauri boot frontend:** For that DEB's main executable, all three `boot/` source paths were present in Cargo's depfile. Their asset keys and the exact three codegen Brotli blobs were in the executable. All decoded bytes passed scanning; CSS and JS also matched the sources byte-for-byte. Tauri rewrites HTML: checked its source dependency, key and linked decoded payload, **not** byte equality to the source HTML. Each native job passes the build depfile to `install.py`. The renderer's `dist/` is a **separate loose resource**, whose complete hash manifest must match the fresh build.
- **macOS Intel/ARM64 DMG and Windows x64/ARM64 NSIS:** Not executed locally. CI mounts the DMG read-only (`hdiutil`) or extracts NSIS (7-Zip), scans the whole tree, verifies embedded assets, and checks the installed tree on each native runner.

Those are all configured native packages. No RPM, AppImage or MSI is produced by the matrix; no coverage of such installers is claimed. A new bundle format needs an extraction path and native runner check, not a strings scan of its installer. The guard traverses nested archives using the existing package inspector's bounds and also decodes `.br` sidecars and ordinary base64 data URLs. Keep both structural signatures and measured hashes when a dependency is rebuilt.

## Reproduction and controls

- Inspected retained release products from `/home/xn3/Projects/Personal/ASF/junban-audit/integrate` at `d5537aa48752b25c89774869b9fbe8e07ff9fa73`; hosted `.vite/manifest.json` SHA-256 `a8a798cdef65348e598ed00ac269082e8fe67acd4983aaf907af352a6c4b03ca`. No package was installed or released for this check.
- File-by-file reports in `/home/xn3/.cache/junban-overnight/VoiceGuard/`: `d553-hosted.log` (`ca4d981f63a952a14196a97822e24879f91521a64d3a105b57d01098ca4f1a41`), `d553-deb.log` (`ae655d7a69e6ce755aa4233cb1dc1abd878699ed58375618f6b5bdf7dcfa3b44`), `d553-inline.log` (`c0c6e605f382836840fcb36d9411172b4785c9e6ddb9e663cc59b0402d9d4fe9`). The DEB log includes the source and linked-blob digests.
- The 113 dictionaries and three phoneme tables sliced at the upstream loader's offsets from the real Piper `.data` were all recognized by contents alone, without filenames. The known Piper WASM, encoded in a neutral JS file as a base64 data URL, was rejected by its decoded SHA-256.
- `python3 -B -m unittest discover -s scripts/desktop-package -p test_prohibited_voice.py` exercises nested, renamed, inlined and Brotli payloads, stale/mismatched embed evidence, and permissive speech/unrelated prose controls. Existing `test_scan.py` and `test_install.py` also passed on Linux.

## Advisor review

Proposal `b68a02d88a`: scan actual bytes and names, retain current chunk hashes, and verify the Tauri codegen blobs against the extracted executable.

1. **False positives — fixed.** Do not flag a quoted attribution or an unrelated `party_dict` / `piper-design.svg`. Refined component names and code contexts; the mixed clean control passes and no old notices appear in the baseline findings.
2. **Inline WASM false negative — fixed in `24596d5dd8`.** The advisor showed the same forbidden WASM was rejected loose but accepted as a [Vite inline data URL](https://vite.dev/guide/assets#explicit-inline-handling). Base64 members are now decoded into a bounded spool and inspected recursively. The actual inlined baseline now fails by hash. No claim to evaluate arbitrary JavaScript or deobfuscate custom encodings.
3. **Evidence precision — accepted.** Distinguish the transformed HTML check from source byte equality and distinguish native CI wiring from locally observed Linux results.

Alternatives considered: binary `strings` misses linked Brotli assets; a hash-only denylist misses regenerated workers; an inline allowlist would require approving unrelated new inline assets; an [SBOM](https://github.com/anchore/syft#features) inventories package metadata but misses compiled-in worker bytes. Exact packaged-resource manifests and implementation signatures serve different purposes; retain both.

**Decision:** AdvisorDocs signed off on `24596d5dd8` after inspecting the recursive decoder, controls, and the three refreshed reports. No unresolved findings or disagreement.
