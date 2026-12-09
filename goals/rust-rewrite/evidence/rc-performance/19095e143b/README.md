# RC performance — `19095e143b78c5c89053cf3e447154288e13fd23`

**R4 failed.** The optimized local-owner MCP process exceeded the 24 MiB settled ceiling in **all three** independent idle samples. A separate relative owner-growth check failed. The hosted, seeded and installed-desktop results below passed their own budgets; none overrides this failure or applies to another build.

[Input identities](inputs.json) include the frozen candidate receipt digest, installer, installed desktop, plugin host, CLI/MCP, optimized server, development-only seeder, original harnesses, production manifest, all 75 production files and original hosted/automation report hashes. The installed desktop matched all 82 regular files checked against the deb under its private dpkg prefix. Hosted reports mask the hostname and machine-specific path prefixes (`$SOURCE`, `$RUN`); measurement values are unchanged. Both independent Phase 1 reports and the unwaived automation failure are retained separately.

## Hosted and seeded workloads

| Protocol                                          |         Profiles |                 Maximum warm / peak (MiB) | Verdict |
| ------------------------------------------------- | ---------------: | ----------------------------------------: | ------- |
| [Phase 1](phase1.json)                            |    5 × 100 tasks |                           9.8906 / 9.9492 | Pass    |
| [Phase 1, independent repeat](phase1-repeat.json) |    5 × 100 tasks |                         10.3516 / 10.3516 | Pass    |
| [Scale](scale.json)                               | 3 × 10,000 tasks |                         17.9180 / 17.9180 | Pass    |
| [Temporal](temporal.json)                         | 5 × 10,000 tasks |                         19.1523 / 22.2773 | Pass    |
| [Data](phase4.json)                               | 3 × 10,000 tasks | 8.5391 post-restore / 27.1992 sample peak | Pass    |

Every measured server snapshot contained one Rust server and no Node marker. All ten Phase 1 profiles met both absolute 24/32 MiB limits and cleaned up. Their warm medians were 9.6641 and 9.5234 MiB: a difference of 0.1407 MiB, within max(1 MiB, 15% of the first median) = 1.4496 MiB. The first median decreased by 0.1992 MiB versus the [preceding product measurement](../../product-measurements/hosted-candidate.json) at `2097f0fa`; the increase threshold max(2 MiB, 20% of its 9.8633 MiB median) was not reached.

The raw reports give every operation's p50/p95. For scale, the slowest pooled p95 in each gated class was 4.048 ms (Today view; limit 75), 4.612 ms (due-range filter; 100), 4.143 ms (uncomplete; 75) and 8.556 ms (25-task bulk; 150). Temporal calendar, timeblocking, Stats, Nudges, single recurrence, both bulk directions and reminder lease/claim met their p95 gates. The 500-affected bulk reversal took 150.241/151.795 ms p50/p95 (limit 1,000). All three data profiles validated the export, backup framing, restart-required response, restored task count and cleanup.

| Data operation  |      p50 / p95 (ms) | Median throughput (MiB/s) | Max operation-attributable peak (MiB) |
| --------------- | ------------------: | ------------------------: | ------------------------------------: |
| Export          |     465.80 / 466.14 |                      2.01 |                               11.1094 |
| Complete backup |     761.31 / 770.69 |                      9.25 |                               25.7773 |
| Restore         | 1,210.89 / 1,443.78 |                      5.82 |                               27.1719 |

Data latency and throughput are measurements, not independent pass gates. The larger absolute unit peak is included in the 27.1992 MiB sample maximum above.

## Automation blocker

The [unwaived automation run](automation.json) exited 1. No `--quick`, `--skip-memory`, or explained-delta option was used.

| Operation             | Samples | p50 / p95 (ms) | p95 limit (ms) |
| --------------------- | ------: | -------------: | -------------: |
| Active-owner CLI list |      20 |  51.50 / 52.73 |            150 |
| No-owner CLI list     |      10 | 96.49 / 100.04 |            350 |
| Attached MCP create   |     150 |  0.666 / 3.366 |            100 |
| Attached MCP get      |     150 |  0.252 / 0.336 |             75 |

Attached MCP maximum settled/peak was 22.8438/23.5586 MiB. In contrast, each fresh MCP hosting the owner **in its own process** settled above 24 MiB: **26.7383, 27.1445, 26.8203 MiB**. These were single-process snapshots with a reachable runtime, no Node, and a 638,976-byte SQLite/SHM/WAL footprint in each. The largest actual local-owner peak was **27.5547 MiB**, below 32; the frozen report uses a combined warm-and-peak predicate for both budget rows. This localizes the absolute breach to the local-owner workload, not to a proven allocation or leak.

During the separate attached create/read workload, owner settled-current increases were 1.3281, 0.9023 and 1.2110 MiB against a 1 MiB allowed change in each sample. The first and third failed. No cause is inferred and no disposition was applied: an explanation for that delta cannot waive an absolute MCP ceiling. The latency, protocol/tool error, lifecycle, cleanup, no-Node and secrecy assertions passed.

## Installed desktop

**248.284 MB median settled process-tree PSS** (range 248.172–248.717 MB, decimal; target ≈250 MB). Five of five launches were below 250,000,000 bytes. Median launch to the observed authenticated task control was 2.430 s (2.364–2.457 s). This is Linux private-GPU evidence, not physical-seat confirmation or hosted cgroup memory.

An isolated GNOME Shell Wayland compositor used the NVIDIA GBM render node and a 1920×1080 virtual monitor. All five workspaces were 1200×800; the ordinary installed Linux build used the **shipped** main-view hardware-acceleration policy, with no diagnostic or compositing override. An installed CLI seeded two due-today tasks into a disposable hidden owner, then Quit closed it. Each measured launch copied only the stopped seed database directory, used fresh WebKit/XDG cache and state, retained OS page caches, and never requested Quick Capture. The launcher observed the first task via AT-SPI, waited ten seconds, observed the second, then summed `smaps_rollup` PSS for all stable descendants of the exclusive child subreaper, including adopted helpers but not the driver or compositor. All five samples contained the installed owner, WebKit network process and WebKit web process. Each Quit exited normally.

[Per-launch PSS, timing, geometry and frame hashes](desktop.json) · [window-only frames](frames/). After each PSS snapshot the observer captured only the focused installed Junban window. Independent OCR of each frame read **Baseline apricot** and **Measured persimmon**. No physical display was touched or captured. **Physical confirmation: pending owner session.**

## Reproduction

Use the matching clean checkout, verified production `dist`, installer/installed binaries and optimized seeder in `inputs.json`. The two measurement reservations ran serially with `JUNBAN_HEAVY_MEM=8G` under `junban-heavy`. The Python driver redirected only the explicit `tempfile.mkdtemp(dir="/tmp")` to a private on-disk `$RUN/tmp`; neither harness nor product was changed. Execute the unchanged scripts with these arguments, using a different output for every run:

```text
bench-hosted-server.py --mode phase1 --server $SERVER --web-dir $DIST --output $RUN/phase1.json
bench-hosted-server.py --mode phase1 --server $SERVER --web-dir $DIST --output $RUN/phase1-repeat.json
bench-hosted-server.py --mode scale --seeder $SEEDER --server $SERVER --web-dir $DIST --output $RUN/scale.json
bench-hosted-server.py --mode temporal --seeder $SEEDER --server $SERVER --web-dir $DIST --output $RUN/temporal.json
bench-hosted-server.py --mode phase4 --seeder $SEEDER --server $SERVER --web-dir $DIST --output $RUN/phase4.json
check-phase5-automation-budget.py --cli $INSTALLED_CLI --mcp $INSTALLED_MCP --server $SERVER --web-dir $DIST --output $RUN/automation.json
```

For desktop, the private GPU observer follows the [installed package measurement](../../phase-8-desktop.md) with **only the shipped arm**, using this checkout's unchanged `scripts/desktop-qa/{linux,access,accounting,supervise,tray}.py` for package identity, launch, observation, process-tree accounting and quit. Do not substitute a debug binary, physical-screen capture, blank frame, RSS, or a different display for the recorded gate.
