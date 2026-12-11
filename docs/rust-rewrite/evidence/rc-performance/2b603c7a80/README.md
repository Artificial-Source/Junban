# R4 performance — `2b603c7a80f48ad9b3985ce9b253ff171540231f`

**R4 passed for this source and package.** The raw automation run failed the relative external-owner change check only during MCP writes. The documented durable-state disposition explains every outlier in the **original** raw series as well as those in the matched control run. Hosted, seeded and installed-desktop checks passed. The [earlier `aaba4a721f` read-only CLI finding](../aaba4a721f/README.md) **remains open**: this run neither explains that original observation nor grants a historical exception.

[Input identities](inputs.json) include the package, installed desktop and plugin host, installed CLI/MCP, optimized server, seeder, frozen harnesses, production manifest and 75 distribution file hashes. The deb SHA-256 is `1fd8f36a4658a318842f6107b91ff4c619152e95ebfbef6f763324e4605ceced`. Every entry in the build's `artifacts.sha256` matched before launch. Both independent hosted reports and the two full automation reports are retained individually. For public hosted reports only, the hostname was omitted and private machine paths were normalized to `$SOURCE` and `$RUN`; no measurements or verdicts changed. Original report SHA-256 values are recorded in `inputs.json`.

## Automation: evaluate the original failures

The [raw automation run](automation-raw.json) exited **1**, solely on `owner_delta`. The read-only active-owner CLI delta was +0.3984 MiB, within its 1.1596 MiB allowance. The three outliers were all MCP write workloads, with +1.7344, +1.5898 and +1.4063 MiB external-owner growth (limit 1 MiB each). In each, SQLite/WAL grew by 1,179,648 bytes. File-cache increases were 1.1250, 1.1484 and 1.1250 MiB; anonymous increases were 0.5703, 0.4805 and 0.5742 MiB. These are measurements of the external owner, not of the MCP process.

Only after those original samples passed the frozen workload-specific predicates was the [separate full disposition run](automation-disposition.json) performed with `--accept-explained-owner-delta durable-sqlite-state-growth`. It exited **0**. Its own read-only owner delta was +0.3672 MiB (allowance 1.1877 MiB); its two write outliers met the predicates. Two fresh matched no-client idle controls recorded −0.6836 and −0.0039 MiB settled-current changes and zero SQLite growth. The absolute memory, process, integrity, cleanup and latency checks passed in **both** runs.

[Independent evaluation of the original raw outliers](automation-original-evaluation.json) applies this candidate's unchanged `evaluate_owner_delta_disposition` to `automation-raw.json`'s `raw_series`, using the second run **only for its `idle_controls`**. Every original failing sample was explained, both controls were flat, and the disposition passed. The decision covers only this candidate's relative write-growth outliers; raw `accepted=false` was preserved and no absolute ceiling was waived.

| Measurement                           |               Raw | Separate decision |   Budget |
| ------------------------------------- | ----------------: | ----------------: | -------: |
| Active-owner CLI p50 / p95 (ms)       |     44.54 / 45.35 |     45.50 / 49.75 | p95 ≤150 |
| No-owner CLI p50 / p95 (ms)           |    91.17 / 104.95 |    90.63 / 101.49 | p95 ≤350 |
| MCP create p50 / p95 (ms)             |     0.662 / 3.542 |     0.668 / 3.465 | p95 ≤100 |
| MCP get p50 / p95 (ms)                |     0.265 / 0.325 |     0.258 / 0.317 |  p95 ≤75 |
| Attached MCP max warm / peak (MiB)    |   9.4141 / 9.9883 |   9.6445 / 9.9844 |  24 / 32 |
| Local-owner MCP max warm / peak (MiB) | 13.0430 / 14.0547 | 13.3086 / 13.5586 |  24 / 32 |

Each run used 20 active-owner and 10 no-owner CLI reads, three attached MCP sessions with 50 creates and 50 exact-ID reads each, three idle samples per MCP ownership mode, and the frozen lifecycle exercises.

## Hosted and seeded workloads

| Protocol                             |   Fresh profiles |                 Maximum warm / peak (MiB) | Result |
| ------------------------------------ | ---------------: | ----------------------------------------: | ------ |
| [Phase 1](phase1.json)               |    5 × 100 tasks |                         10.5430 / 10.6055 | Pass   |
| [Phase 1 repeat](phase1-repeat.json) |    5 × 100 tasks |                         10.6758 / 11.1484 | Pass   |
| [Scale](scale.json)                  | 3 × 10,000 tasks |                         18.2461 / 18.5234 | Pass   |
| [Temporal](temporal.json)            | 5 × 10,000 tasks |                         19.3398 / 21.0195 | Pass   |
| [Data](phase4.json)                  | 3 × 10,000 tasks | 7.6289 post-restore / 27.7031 sample peak | Pass   |

Every Phase 1 sample passed the **24 MiB warm / 32 MiB peak** ceilings, with exactly one server process and no Node marker. Warm medians were 10.3477 and 10.0977 MiB; the difference (0.2500 MiB) was below max(1 MiB, 15% of the first median) = 1.5522 MiB. The first median was +0.4844 MiB versus the [preceding product measurement](../../product-measurements/hosted-candidate.json) of 9.8633 MiB, below the max(2 MiB, 20%) regression threshold of 2 MiB. Relative to the first run on `aaba4a721f` the increase was 0.3633 MiB. Every profile in all four modes cleaned up.

The linked reports retain p50/p95 per operation, every seeded profile's timings and memory snapshots, process identities and exit verdicts. For scale, worst pooled p95 by class was 4.559 ms list/view, 5.613 ms search/filter, 4.356 ms single mutations, and 8.586 ms bulk/reorder (limits 75/100/75/150 ms). Temporal calendar and Stats recorded 41.547 and 22.995 ms p95 (limits 100/150), and bulk recurrence complete/reversal recorded 76.417/152.744 ms (limits 1,000 each). Timeblocking, single recurrence, Nudges and reminder lease/claim also passed.

| Data operation  |      p50 / p95 (ms) | Median MiB/s | Max attributable peak (MiB) |
| --------------- | ------------------: | -----------: | --------------------------: |
| Export          |     480.46 / 491.74 |        1.950 |                     10.2695 |
| Complete backup |     776.08 / 778.19 |        9.076 |                     18.9688 |
| Restore         | 1,212.59 / 1,217.89 |        5.808 |                     27.6758 |

All three data samples validated the export and backup, enforced the restart-required response, restored exactly 10,000 tasks, and cleaned up. Data latency and throughput are observations; the absolute unit maximum also counts toward the 32 MiB sample peak ceiling.

## Installed Linux desktop

**244.173 MB median settled process-tree PSS** (243.700–246.651 MB; decimal). All five launches were below 250,000,000 bytes. Median observed launch to first authenticated task row: **2.485 s** (2.446–2.503 s). [Launch timings, process-level PSS, package identity and frame digests](desktop.json) · [window-only frames](frames/).

The private GNOME compositor used NVIDIA GBM on a 1920×1080 virtual monitor. The actual installed deb matched all 82 payload files checked against the installer. The matched CLI seeded two due-today tasks; after the seed owner quit, each launch copied the closed seed, started with fresh WebKit cache/state and retained OS page caches. The installed 1200×800 main window used the shipped Linux acceleration policy, without a diagnostic override. At first authenticated row observation and after ten seconds of settlement, the probe summed `smaps_rollup` PSS of the exclusive subreaper's full product tree, including the WebKit web and network processes but excluding the driver and compositor. Quick Capture was never requested. Each launch exposed both task controls and quit normally. Each frame was captured after the PSS checkpoint, scoped to the focused installed window. Independent OCR read **Baseline apricot** and **Measured persimmon** in every frame, and every frame matched its capture digest. No physical display was touched. **Physical confirmation: pending owner session.**

## Reproduction and decision rule

Use the matching clean checkout, receipt-verified package/clients/server/seeder, production `dist`, and a fresh private result directory. Two serial `junban-heavy` reservations used `JUNBAN_HEAVY_MEM=8G`. The drivers' explicit `tempfile.mkdtemp(dir="/tmp")` calls allocated under the private `$RUN/tmp` instead; the measured binaries, harnesses, samples and workload parameters were unchanged.

1. Run `scripts/check-phase5-automation-budget.py --server "$SERVER" --cli "$INSTALLED_CLI" --mcp "$INSTALLED_MCP" --web-dir "$DIST" --output "$RUN/automation-raw.json"` **without** a disposition. Check each individual failed sample, not just the name of the aggregate failing gate.
2. Only `owner_delta` failed and all original growth outliers passed the frozen workload-attribution predicates. Re-run the full automation workload with `--accept-explained-owner-delta durable-sqlite-state-growth` and a distinct `automation-disposition.json`. For independent adjudication, call the frozen `evaluate_owner_delta_disposition` with the first report's `owner_delta_disposition.raw_series`, the second report's `owner_delta_disposition.idle_controls`, and the first report's authoritative, absolute-ceiling, process/no-Node and cleanup checks. The separate evaluation receipt identifies both input report digests and the evaluator SHA-256. Do not substitute the second workload's raw series for the first.
3. Run `scripts/bench-hosted-server.py --mode MODE --server "$SERVER" --web-dir "$DIST" --output "$RUN/NAME.json"`: `phase1` twice with distinct output names, then `scale`, `temporal` and `phase4` with `--seeder "$SEEDER"`.
4. In the second reservation, run five shipped-arm launches using the [private GPU measurement method](../../phase-8-desktop.md) and the matched revision's unchanged `scripts/desktop-qa/{linux,access,accounting,supervise,tray}.py`. A physical-seat measurement, subprocess RSS or blank-window screen capture is not equivalent.
