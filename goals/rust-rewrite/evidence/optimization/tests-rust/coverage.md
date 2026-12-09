# Rust coverage baseline

Revision `d5537aa48752b25c89774869b9fbe8e07ff9fa73`. The [module table](module-lines.csv) is line coverage of Junban source exercised by the complete **Linux workspace test run** (including callers in other crates and child processes), not coverage from each crate's own unit tests alone. Use the [risk ranking](risks.md) to choose tests; read the [advisor review](review.md) for challenges to the behavioral oracles.

| Workspace crate              | Hit / mapped source lines | Line coverage | Modules without mapped lines |
| ---------------------------- | ------------------------: | ------------: | ---------------------------: |
| junban-ai                    |             2,816 / 3,666 |         76.8% |                            2 |
| junban-app                   |             4,685 / 5,572 |         84.1% |                            1 |
| junban-cli                   |             3,550 / 4,923 |         72.1% |                            1 |
| junban-desktop (`src-tauri`) |               383 / 1,738 |         22.0% |                            2 |
| junban-domain                |             5,686 / 6,918 |         82.2% |                            0 |
| junban-mcp                   |                 722 / 907 |         79.6% |                            1 |
| junban-plugin-host           |             1,389 / 3,073 |         45.2% |                            1 |
| junban-plugin-sdk            |             2,921 / 3,309 |         88.3% |                            3 |
| junban-server                |           23,728 / 29,585 |         80.2% |                            4 |
| junban-storage               |           24,699 / 27,724 |         89.1% |                            3 |

Across the 211 source modules inventoried: 70,579 / 87,415 mapped lines (80.7%).

**How to use this table.** Risk outranks percentage. Existing SQLite migration, reminder and transaction modules are 91.0%, 92.7% and 96.7% covered, yet a transport can still discard a write precondition. Recurrence (75.6%), portable format parsing (78.7%) and backup/restore (83.2%) are more consequential than a missed formatting branch. The CLI executor is 71.0% covered; the live-owner cases check actual persisted state, not just request construction. Server authorization (99.7%) and plugin runtime (78.8%) need denial/transition oracles, not simply a higher line count. The host-wide 45.2% includes 1,542 lines of generated adapters with 9.6% hit. Desktop draft, controls, and clipboard modules all have mapped code and **zero hits** in this host Rust suite; this identifies a gap and says nothing about separate native package/UI checks.

## Measurement

- Linux x86-64, Rust 1.100.0, cargo-llvm-cov 0.8.4, locked dependencies, default features, private Xvfb/D-Bus, one memory-capped `junban-heavy` job. Input was a `git archive` of the base revision, not the working tree containing new tests. `cargo llvm-cov --locked --workspace --tests --no-clean --ignore-run-fail --json --summary-only` ran **34 test executables: 1,496 passed, zero failed, seven ignored**. The flag permitting report generation on failure is not the verdict: the individual libtest summaries were counted. Desktop accounted for 12 passes and two ignores.
- A bare desktop build failed _before executing tests_: Tauri requires the real Linux plugin-host sidecar and `dist/` resources. The measured run used the packaged baseline inputs staged in the scratch archive. Linux UI/clipboard checks marked ignored by the crate, macOS/Windows runtime, non-default features, doctests, benchmarks and package/e2e jobs are not part of this measurement.
- The stock report omitted the desktop source despite its test executable running. Cargo 1.100 placed test binaries under `debug/build/<package>/<hash>/out/`. Do not use the partial stock summary. Export the _original merged counters_ with the matching toolchain's `llvm-cov export -format=lcov -skip-functions -instr-profile=…`, passing `-object` for the 34 actual binaries in Cargo's `Running … (…)` lines and the five built application/tool executables. The [LLVM export reference](https://llvm.org/docs/CommandGuide/llvm-cov.html#llvm-cov-export) describes multi-binary reports. This changes the source maps used to interpret the same counters; it does not rerun or credit extra tests.
- The CSV covers `.rs` files under each crate's `src/` and `src-tauri/src/`, including checked-in generated adapters. It excludes dependency code, build scripts, external test modules/files and inline test-only module/function/item ranges (Rust AST plus `cfg(test)`/test attributes). Each remaining `DA` line counts once; a positive count means hit. `NA` means **no mapped executable line**, e.g. gated or type-only modules; it does not mean 0% executed. Percentages are weighted by mapped lines, not an average of modules. No branch, mutation, integration correctness or cross-platform guarantee follows from line coverage.

### Raw receipts

Under `~/.cache/junban-overnight/TestRust/`:

| File                                                             | SHA-256                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `coverage-ready.log` (actual targets/outcomes)                   | `bd336d7fec119c8096835a96bfe7d27cf6aa32f08017d0ad703d07be7ce6e469` |
| `baseline-measured.profdata`                                     | `93dbff4ea95ebe1ff760e76091d21daea2bf6591dfdf5587f517d984906f22a2` |
| `baseline-objects.txt` (39 resolved object paths)                | `3e7cab697292c2bfb1bd2d79bb5198600ec4e01cf6ed4cba89087b88218d9947` |
| `test-ranges.jsonl` (AST exclusions, one-based inclusive lines)  | `ea79012173abf6403023d3b0ae0452566332fb72bb19d0e18126e9eb02aef1f4` |
| `module_coverage.py` (per-module aggregation)                    | `f683c4f1c9f576ac596bdb941963432f4e879970f5d380edf4c63fc3f766189a` |
| `all-objects.lcov` (corrected original counters and object maps) | `08808b31c267830fa2ed1b2e6a26d7321c8171e749afefd49b79cd2d15297ec4` |
| `module-lines.csv` (also committed here)                         | `0ccb59571b8630d71bf0bbc2674025ba48c2bec263b4e8166fc3d7908ac3afe7` |
