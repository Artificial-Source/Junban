# Codebase audit: simpler code, same behavior

The comparison starts at [the verified release candidate](https://github.com/Artificial-Source/Junban/pull/38#issuecomment-7385552795), `78c6d1614525d5c13230d1bcec749b79f71ada15`. Its 13 ordinary checks and five native jobs do not count as audit runs. The historical [read-only CLI owner-memory exception](rc-performance/aaba4a721f/owner-attribution/README.md) still requires the owner's decision. Private desktop sessions do not substitute for the [itemized physical checks](../execplan.md#phase-8--thin-tauri-desktop-and-native-lifecycle).

## Open before release: bundled speech assets

The local Piper engine imports `piper_phonemize.wasm` and `piper_phonemize.data` as same-origin assets. The npm package `@diffusionstudio/piper-wasm@1.0.0` declares MIT, but its build instructions clone eSpeak NG and preload the compiled speech data. The package label therefore does not establish the terms or corresponding source of everything in the distributed files. The desktop MPL source notice describes five Rust crates, not those assets.

This is a **material distribution hold**. The owner must decide whether to keep the bundle with verified corresponding sources and notices, fetch it on first use with an explicit network/privacy decision, or replace the engine. A passing manifest audit, package smoke test or unsigned rehearsal does not resolve that decision.

## What co-change actually measured

The [baseline](codebase-audit/before/README.md) found 3,133 pairs above the [historical co-change cutoff](codebase-audit/before/cochange-hotspots.tsv). For each pair, count joint commits that touched at most ten paths in the frozen 930-file handwritten population; use the same first-parent diffs and count each path once per commit. This is a way to separate repeated focused edits from large landings, not a second refactor threshold.

| Focused joint commits | Pairs |
| --------------------: | ----: |
|                     0 | 2,794 |
|                     1 |   275 |
|                     2 |    55 |
|                     3 |     5 |
|                     4 |     3 |
|                     7 |     1 |

The most frequently paired files were **test infrastructure**, not two competing runtime implementations. `scripts/desktop-package/native_ui.py` drives the native observer, `native-uia.ps1` interacts with Windows UI Automation, and `test_install.py` checks the boundary. The seven joint changes to the first two included separating settings navigation from physical consent (`aa63693`, `3a5bd5d`), retaining the last observed stage for diagnostics (`11173f8`), and sending native input without compiling code at runtime (`028b3fe`). Merging the Python driver and Windows implementation would not remove the OS boundary. Retain the separation and its failure diagnostics.

Three other recurring pairings were an implementation changing **with its tests**: CLI discovery and `discovery_session.rs` (four small commits), sibling reorder and storage tests (three), and quick entry and the parser cases (three). Those edits protected real outcomes: refusing a stale owner, preserving unchanged siblings, and rejecting unsupported recurrence syntax. Removing tests to reduce this metric would make the code harder to change safely. The DTO/routes pair also had three small joint edits: the reorder field and transaction changes (`dcea63d`, `2d50f57`) and new Today/support projections (`d9d6865`). That is a reason to inspect the public contract at those sites, not to move persistence or transport responsibilities together. The [finding register](codebase-audit/ledger/README.md) records the other discovery signals separately.
