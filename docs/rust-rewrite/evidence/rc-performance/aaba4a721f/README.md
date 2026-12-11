# R4 — refrozen candidate `aaba4a721f2429fc21a2635af606c7be25768962`

**R4 is not a pass: read-only owner-delta exception open before release.** The raw automation run exceeded the external owner's relative memory-growth allowance during read-only CLI calls without corresponding SQLite or file-cache growth. The separate disposition run explains its own write-related excursions, not this earlier read-only failure. The frozen rule requires every outlier to be explained. Both reports remain intact. The [earlier local-owner MCP absolute breach](../19095e143b/README.md) did not recur. Every other R4 family passed on this package; none clears the open automation row.

The [follow-up attribution](owner-attribution/README.md) found bounded anonymous growth and variable per-CPU cgroup charge stock. A measurement artifact is suspected; a protocol change is the owner's decision. Only the separate package rehearsal and [review PR](https://github.com/Artificial-Source/Junban/pull/38) were authorized to proceed. Release remains blocked.

[Input identities](inputs.json) bind the full source revision, package, installed desktop, installed plugin host, installed CLI and MCP, optimized hosted server, development-only seeder, original harnesses, production manifest and all 75 distribution file hashes. The SHA-256 of the installer is `fe4c4d2c4c8a2eea7bb89e8e86a4faa505c1b59fe0c81ebd6c07e7e9325e5e4b`. All candidate artifact digests matched before running; the desktop probe also checked the installed version and payload against the deb. The reports preserve raw values, p50/p95, peaks and status separately. For public hosted reports only, the hostname was omitted and private checkout/scratch prefixes became `$SOURCE` and `$RUN`; `inputs.json` includes the original report hashes. Both automation reports are byte-for-byte harness outputs.

## Automation: raw result versus explained result

| Measurement                              | [Raw run (exit 1)](automation-raw.json) | [Controlled disposition (exit 0)](automation-disposition.json) |   Budget |
| ---------------------------------------- | --------------------------------------: | -------------------------------------------------------------: | -------: |
| Active-owner CLI p50 / p95 (ms)          |                           44.04 / 47.04 |                                                  43.91 / 44.90 | p95 ≤150 |
| No-owner CLI p50 / p95 (ms)              |                          93.22 / 100.17 |                                                216.20 / 252.47 | p95 ≤350 |
| MCP create p50 / p95 (ms)                |                           0.724 / 4.123 |                                                 0.746 / 65.982 | p95 ≤100 |
| MCP get p50 / p95 (ms)                   |                           0.249 / 0.321 |                                                  0.243 / 0.371 |  p95 ≤75 |
| Attached MCP max settled / peak (MiB)    |                         9.5078 / 9.7852 |                                                9.5078 / 9.9883 |  24 / 32 |
| Local-owner MCP max settled / peak (MiB) |                   **12.9922 / 13.5625** |                                          **13.3477 / 13.8203** |  24 / 32 |

Each run used 20 active-owner and ten no-owner CLI reads, three attached MCP sessions with 50 creates and 50 exact-ID reads each, three idle samples per MCP ownership mode, and the frozen lifecycle cases. Both runs met the no-Node, process count, cleanup, protocol, latency and absolute owner/client memory checks. For comparison, the earlier package measured 27.1445 MiB max settled local-owner MCP on the same protocol.

- **Original unwaived result:** only `owner_delta` failed. The external owner grew 1.3593 MiB during CLI reads versus a 1.1391 MiB allowance (SQLite size unchanged), and 1.4179 MiB in an MCP write sample versus 1 MiB. Do not attribute the first CLI excursion to SQLite or relabel this report as passing.
- **Separate decision run:** `--accept-explained-owner-delta durable-sqlite-state-growth`, same artifacts and frozen workload. This time the CLI delta was +0.7188 MiB, below 1.0998 MiB. The two outlying write samples grew 1.2071 and 1.0196 MiB versus 1 MiB; each showed 1,179,648 additional SQLite/WAL bytes and passed the file-cache, bounded anonymous memory and composition predicates. Two fresh idle controls had unchanged SQLite size and settled-current changes of −0.7578 and −0.8789 MiB. `owner_delta_raw_passed=false`, `every_failing_sample_explained=true`, `disposition_passed=true`, and `accepted=true` refer to **this** run. No change to either absolute memory ceiling was requested or made.

**Open failure: active-owner CLI reads.** During 20 `junban --json task list --limit 100` calls the external server's settled `memory.current` rose from 7,962,624 to 9,388,032 bytes (7.5938 → 8.9531 MiB; +1,425,408 bytes). Its threshold was max(1 MiB, 15% of 7.5938 MiB) = 1.1391 MiB. SQLite, SHM and WAL stayed exactly 946,176, 32,768 and 1,024,000 bytes. Cgroup `memory.stat` showed file bytes fixed at 2,011,136; anonymous bytes rose 4,018,176 → 4,296,704 (+278,528); kernel bytes rose 1,089,536 → 1,093,632 (+4,096). Those snapshots do not establish what caused the full change.

Applying this revision's unchanged `evaluate_owner_delta_disposition` **offline**, using the original report's `raw_series` and the second report's two `idle_controls`, returns `disposition_predicates_failed:every_failing_sample_explained`. For raw CLI index 0 the predicates `durable_db_wal_grew`, `file_cache_grew`, `composition_covers_delta` and `sample_explained` are false; the raw MCP write outlier at index 2 passes. This is an interpretation of the two stored receipts, not a third workload run. An independently passing CLI sample on the second run cannot replace the original failing one.

## Hosted and seeded workloads

| Protocol                             |   Fresh profiles |                     Max warm / peak (MiB) | Verdict |
| ------------------------------------ | ---------------: | ----------------------------------------: | ------- |
| [Phase 1](phase1.json)               |    5 × 100 tasks |                         10.4102 / 10.4688 | Pass    |
| [Phase 1 repeat](phase1-repeat.json) |    5 × 100 tasks |                         10.2461 / 10.5117 | Pass    |
| [Scale](scale.json)                  | 3 × 10,000 tasks |                         18.5352 / 18.5352 | Pass    |
| [Temporal](temporal.json)            | 5 × 10,000 tasks |                         19.4688 / 21.2734 | Pass    |
| [Data](phase4.json)                  | 3 × 10,000 tasks | 8.0312 post-restore / 27.0664 sample peak | Pass    |

Each sampled server cgroup contained exactly one optimized Rust server, no Node marker, and every profile cleaned up. Both five-sample hosted runs met 24 MiB warm and 32 MiB peak in **every** profile. Warm medians of 9.9844 and 9.8359 MiB differed by 0.1485 MiB, below the larger of 1 MiB or 15% (1.4977 MiB). The first median grew 0.1211 MiB versus the [product baseline](../../product-measurements/hosted-candidate.json) of 9.8633 MiB; this is below the larger of 2 MiB or 20% (2 MiB). Versus the earlier RC's first median of 9.6641 MiB the change was +0.3203 MiB.

The full seeded reports contain each operation's pooled p50/p95 and individual snapshots. Scale's worst p95 in each gated class was 4.126 ms for list/view (limit 75), 4.605 for search/filter (100), 4.516 for single mutations (75) and 8.667 for 25-task bulk/reorder (150). Temporal calendar and Stats took 40.634 and 21.652 ms p95 (limits 100/150); bulk recurrence complete and reversal took 75.999 and 152.921 ms p95 (limit 1,000 each). Timeblocking, single recurrence, Nudges and reminder lease/claim also passed.

| Data operation  |      p50 / p95 (ms) | Median throughput (MiB/s) | Max attributable peak (MiB) |
| --------------- | ------------------: | ------------------------: | --------------------------: |
| Export          |     472.05 / 474.42 |                     1.985 |                     11.2148 |
| Complete backup |     764.26 / 770.21 |                     9.216 |                     25.5586 |
| Restore         | 1,194.12 / 1,205.99 |                     5.898 |                     27.0664 |

All three exports and restores validated 10,000 tasks, backup framing, required restart and cleanup. Throughput and latency above are observations, not additional limits.

## Installed Linux main window

**238.309 MB median settled summed process-tree PSS** across five launches, 237.603–239.212 MB (decimal). Every launch was below 250,000,000 bytes. Median launch to first observed seeded row: **2.434 s** (2.375–2.460 s). [Per-launch geometry, timing, process PSS and frame hashes](desktop.json) · [five new window-only frames](frames/).

The unchanged `scripts/desktop-qa/` probe modules verified the installed deb, seeded two due-today tasks through the matched CLI, closed the seed owner, and measured reproducible fresh launches on an isolated GNOME/NVIDIA GBM Wayland compositor. Each launch copied the same closed seed, started with fresh WebKit cache/state, displayed a 1200×800 main window, exposed the task controls, settled for ten seconds and quit normally. The app used its shipped Linux main-webview acceleration policy without a diagnostic switch. `smaps_rollup` PSS was summed for the exclusive child-subreaper's stable product descendants, including WebKit web/network processes, not the driver or compositor. Quick Capture stayed unopened. After each measurement, the observer captured only the focused installed window; independent OCR read both **Baseline apricot** and **Measured persimmon** in all five frames. No physical screen was used. **Physical confirmation: pending owner session.**

## Reproduction

Use the matching clean source and the binaries, production distribution and private dpkg installation identified in `inputs.json`. Under the serial `junban-heavy` measurement wrapper (`JUNBAN_HEAVY_MEM=8G`), run the unchanged `scripts/check-phase5-automation-budget.py --cli "$INSTALLED_CLI" --mcp "$INSTALLED_MCP" --server "$SERVER" --web-dir "$DIST" --output "$RUN/automation-raw.json"` first. Only if **solely** `owner_delta` fails, repeat the full workload with `--accept-explained-owner-delta durable-sqlite-state-growth` and a different output name. The harness performs the matched idle controls and evaluates the decision; do not edit the raw report.

In the same reservation, run `scripts/bench-hosted-server.py --mode MODE --server "$SERVER" --web-dir "$DIST" --output "$RUN/NAME.json"` for `phase1` twice with distinct output names, then `scale`, `temporal` and `phase4` with `--seeder "$SEEDER"`. Only the driver's explicit `/tmp` allocation was redirected to a private `$RUN/tmp`, outside the measured product cgroups. A second reservation used the [private GPU desktop protocol](../../phase-8-desktop.md), shipped arm only, with unchanged `linux`, `access`, `accounting`, `supervise` and `tray` modules from this revision. Do not substitute a debug binary, blank window, physical-seat input, or process RSS for these measurements.
