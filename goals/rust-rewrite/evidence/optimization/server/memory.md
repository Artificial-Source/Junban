# Hosted memory and frozen workload results

These are release **server-service cgroup** measurements, not browser RAM, PSS estimates, or the larger separately budgeted active-plugin workload. Each original `scripts/bench-hosted-server.py` `*_protocol_config(False)`, `run_*sample` and `build_*summary` ran without changes. `OptServer/gates.py` interleaved the five Phase 1 samples AB/BA and supplied private scratch instead of the CLI's fixed `/tmp`. The measured cgroup contained one Rust server and no Node process. Fresh profile per sample, original counts, budgets and settle times; no samples removed.

| Release / workload                        | Samples | Warm median / max MiB | Peak max MiB | Outcome                           |
| ----------------------------------------- | ------: | --------------------: | -----------: | --------------------------------- |
| Baseline (`8f39be47`), Phase 1            |       5 |        9.309 / 10.043 |       10.297 | Pass                              |
| Profile + static (`e2113acb`), Phase 1    |       5 |        9.344 / 10.020 |       10.031 | Pass                              |
| Same candidate, scale                     |       3 |       17.375 / 17.594 |       17.594 | Pass, all latency classes         |
| Same candidate, temporal                  |       5 |       18.828 / 19.441 |       20.344 | Memory pass; latency **fail**     |
| Same candidate, export / backup / restore |       3 |         8.148 / 8.234 |       26.910 | Pass, exact integrity and cleanup |

The matched Phase 1 median difference was +0.035 MiB, well inside the frozen variance allowance. Both maxima stayed within **24 MiB warm / 32 MiB peak**. The non-passing temporal run is retained: pooled p95 Nudges 477.03 ms (limit 100), bulk recurrence complete 1,023.84 ms and uncomplete 1,151.62 ms (limits 1,000). The five Nudges observations were 21.65, 590.88, 20.76, 21.31 and 20.19 ms. The same second sample was slow in both bulk directions. Neither API fix modifies any of these handlers. No latency waiver, outlier trimming, or inferred cause.

Replay: `S=$HOME/.cache/junban-overnight/OptServer`, `TMPDIR=$S/tmp`, `CARGO_TARGET_DIR=$S/target`; `cargo build --locked --release -p junban-storage --features scale-bench --bin junban-scale-seed` followed by `DIST=$S/dist HEAD_DIST=$S/dist python3 "$S/gates.py" phase1 scale temporal phase4` in `opt-server`. Use `junban-heavy` for builds and collection; only the memory run used `JUNBAN_HEAVY_MEM=8G`. Build, system and heavy persona provenance are in [profile.md](profile.md). Fixture for these frozen gates is the original empty/10,000-task profile, **not** the 25,000-task heavy journey.

Raw JSON under `$S` (SHA-256):

| File                 | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------ |
| `phase1-base.json`   | `7814a60852b554d33e79c64f617f4f1f8233d3753b8595b4e7a7e05b1ee3fe9d` |
| `phase1-head.json`   | `708cd3abe873d9a5051c78456e6781a33f20e12b970cdf13fb839b1d1641b01d` |
| `scale-head.json`    | `451efcde1216ab67b9874dde840bd02b8df33d1c98fe716438d37acea1fbdb4e` |
| `temporal-head.json` | `cd5bde7c45793abf765860f7c2bea947c3257166874186a227bf6dcd630964bd` |
| `phase4-head.json`   | `13856670870e417c784a6fd83c7244892b670eab2ef66471300127b91fabddc5` |

The unchanged parent also ran the identical full temporal protocol (`temporal-base.json`, SHA-256 `61b415bede895c7b2238fb6643a5981575468fa26b78e799a2952718cf460cc5`). Its Nudge p95 24.89 ms and bulk complete/uncomplete p95 464.30/615.44 ms passed, but its 39.41 MiB warm and 40.86 MiB peak maxima did not. The first parent process already had 23.37 MiB idle versus 5.98–6.39 MiB in the next four. Neither this run nor the first candidate temporal run was an all-gates pass. The integrated release must pass the complete protocol; no thresholds or sample exclusions changed.

**Unchanged candidate temporal repeat:** no all-gates pass. Nudge/complete/uncomplete p95 passed (22.88/88.56/158.63 ms), but first-sample max warm/peak 39.13/41.14 MiB failed, similar to first-sample parent 39.41/40.86 MiB. Other four candidate warm samples ranged 18.19–18.86 MiB and peaks 20.19–20.48 MiB. Keep the first observation: this comparison does not clear the 24/32 MiB temporal limits. Raw `repeat-gates/temporal-head.json` SHA-256 `77df40790f1f0eeb4045bf6d33d27dc8bd822603ac40522cb5df6115add67ded`.
