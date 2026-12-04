# Combined product measurements

Local measurements compare the clean baseline `d5537aa48752b25c89774869b9fbe8e07ff9fa73` with frozen product `5204bff090940c04157037c5618784c9a602e309`, not the later evidence-only commits. Runtime binaries and package artifacts were built before the measurement runs. [Per-change controls and tradeoffs](attribution.md) are separate; do not sum the isolated improvements.

## Release artifacts

These are exact byte counts from ordinary optimized Linux x64 builds, not samples of a latency distribution. The bundle rows come from `scripts/measure-product-costs.mjs --graph`. The optional and voice reachability sets overlap, so do not add them. An available asset is not necessarily downloaded by a user. Gzip estimates describe the graph, not a network capture.

| Artifact                              |          Baseline bytes |             Final bytes |
| ------------------------------------- | ----------------------: | ----------------------: |
| Installable desktop deb               |              49,552,840 |              39,596,968 |
| Initial renderer closure, raw / gzip  |       966,816 / 249,259 |       968,840 / 249,983 |
| Optional renderer closure, raw / gzip | 53,236,694 / 19,948,706 | 35,745,214 / 10,705,231 |
| Voice closure, raw / gzip             | 54,828,480 / 20,714,351 | 35,430,992 / 10,618,610 |
| Standalone hosted server              |              44,240,888 |              44,283,128 |
| CLI                                   |              45,986,552 |              46,003,704 |
| MCP                                   |              47,293,304 |              47,309,048 |
| Native plugin host                    |              16,483,296 |              16,483,424 |

The deb shrank by 9,955,872 bytes. The initially reachable renderer grew by 2,024 raw / 724 gzip bytes; the reduction is in optional assets, with the separate offline voice replacement included in the combined product. No renderer startup speedup is implied. Final package preparation scanned the actual production `dist` (76 members including five archives) as well as the Tauri boot input, and the independent third-party source/notice verifier returned success. This does not by itself establish that a native installation boots or that every platform has the same package bytes.

Build manifests under `~/.cache/junban-overnight/`: `OptDesktop/base-inputs.json` SHA-256 `aa12a1ce220c6f1370526e024a5636fceaddbd8aa77f1052bb58527a18484f73`, `OptLead/combined-build/candidate-inputs.json` `25343d4a4bc7a85114803f3269adc627dbf6f948a58c4d3f71266a57eb6826bb` (final deb `b9c0fd091bb3d924a60aaf0a7ea09d84ada01165d9996e3642dcf04cd5b37327`). Graph receipts `OptLead/before-graph.json` / `OptLead/combined-build/graph.json`: `1f5275c32d608416211d8b32285751763fdab47c52e00f5bbad5f4049cc73458` / `abab1961b5ebcde10cabe4a98f6d89ac73f19557ea0c01671cd6bcd8ba934a0a`. Final production Vite manifest `d62910b0b34460e731e8d26d7d7497d098edb9d3685c57250ebb6ac20a85a672`.

## Installed desktop on a heavy workspace

Five alternating pairs of real deb installations, each with a fresh copy of the same 25,000-task profile in a private X11 session. The authenticated task-row witness, plugin process, civil day, viewport, and 600-second idle window matched in all ten launches. PSS is summed over the native process tree and shown in decimal MB. Differences are calculated within pairs; a difference of the two medians is not the paired median.

| Heavy desktop              | Baseline median [min, max] | Final median [min, max] | Paired change [min, max] |
| -------------------------- | -------------------------: | ----------------------: | -----------------------: |
| First usable (ms)          |          3160 [3137, 4287] |       3115 [3099, 6521] |         −45 [−55, +2234] |
| Settled PSS (MB)           |       422.4 [418.2, 426.2] |    424.0 [419.9, 426.0] |        −0.8 [−4.1, +5.8] |
| End-of-idle PSS (MB)       |       415.2 [411.2, 418.8] |    419.0 [413.5, 420.6] |        +3.9 [−1.7, +7.2] |
| CPU seconds / 600 s        |          8.15 [8.10, 9.30] |       8.57 [7.91, 8.98] |     −0.24 [−1.17, +0.87] |
| Voluntary switches / 600 s |    15,374 [15,335, 15,491] | 14,967 [14,960, 14,981] |        −393 [−531, −362] |
| Tray action (ms)           |       183.2 [180.4, 187.3] |    179.6 [171.1, 183.1] |       −4.8 [−9.9, −0.06] |
| Quick Capture action (ms)  |       652.1 [631.3, 660.1] |    630.0 [592.9, 651.9] |     −18.2 [−67.2, −0.18] |

Neither first usable time, CPU use nor whole-tree PSS showed a consistent improvement. All pairs had fewer voluntary switches and slightly quicker tray/capture actions, but switches are not scheduler wakeups or energy. Wakeup counts are unavailable because the measured thread inventory changed. The 6.52 s final launch is retained. These installed heavy-workspace values are not the frozen private-GPU, two-task, main-only acceptance gate. Raw `~/.cache/junban-overnight/OptLead/jfinal-installed-heavy/desktop.json` SHA-256 `b5d2089478fdcd7e361e4ce4eee8f71d99182c562199ff1e387df89f0355038f`.

## Browser behavior, appearance and accessibility

The unchanged signed-Pomodoro regression passed on the frozen combined server, plugin host and production renderer: both Chromium and WebKitGTK saved and resolved competing edits with two tabs. Small workspace 2/2 (17.5 s); heavy workspace 2/2 (14.6 s). `OptLead/combined-browser/summary.json` SHA-256 `364d11274aeaf5e3bc76951ec45f5f31a2bbeff9ecd6959332e3be6e2de9bab3`, binding both logs to the package's build receipt.

Fourteen pairs compared Search and Board on both production releases. All eight equivalent states (Search dialog, narrow Search page, wide and narrow Board in each engine) were byte-for-byte identical. Six post-interaction states changed where the previously incorrect behavior was fixed; **four exceed the unchanged 1% pixel tolerance**. No existing baseline was updated.

| Corrected state                                                                                  | Chromium changed pixels (%) | WebKitGTK changed pixels (%) |
| ------------------------------------------------------------------------------------------------ | --------------------------: | ---------------------------: |
| Clear Search via keyboard: cleared value, focus on textbox instead of stale query and lost focus |             19,081 (1.472%) |              19,120 (1.475%) |
| Wide Board: cancelled drag then unrelated drop, card remains in its persisted lane               |              8,117 (1.014%) |               8,402 (1.036%) |
| Narrow Board: same cancelled/drop case                                                           |                243 (0.102%) |                 243 (0.097%) |

These are functional corrections that exceed the 1% tolerance, **not pixel parity**. No visual exception or baseline update is needed for the eight unchanged states. The original lossless captures and all six original pixel-difference images are retained in [visual/](visual/).

| Surface                   | Before                                                 | After                                                  | Difference                                                   |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| Chromium: Clear           | [Before](visual/chromium-1440-clear-base.png)          | [After](visual/chromium-1440-clear-final.png)          | [Pixels](visual/chromium-1440-clear-final-diff.png)          |
| WebKitGTK: Clear          | [Before](visual/webkit-1440-clear-base.png)            | [After](visual/webkit-1440-clear-final.png)            | [Pixels](visual/webkit-1440-clear-final-diff.png)            |
| Chromium: cancelled drop  | [Before](visual/chromium-1440-cancelled-drop-base.png) | [After](visual/chromium-1440-cancelled-drop-final.png) | [Pixels](visual/chromium-1440-cancelled-drop-final-diff.png) |
| WebKitGTK: cancelled drop | [Before](visual/webkit-1440-cancelled-drop-base.png)   | [After](visual/webkit-1440-cancelled-drop-final.png)   | [Pixels](visual/webkit-1440-cancelled-drop-final-diff.png)   |

The Board test dispatches the browser drag events, then checks the owner's stored lane; it does not establish an OS drag gesture. Scoped axe reported a critical `aria-required-children` finding after Clear on the baseline in each engine (one repeated finding, not two distinct bugs). No violations were observed in the final 14 captures; six incomplete-rule observations remain. This is not whole-app accessibility certification or evidence the renderer is leak-free. AdvisorTests verified 28 PNG digests and both regression logs. Under `~/.cache/junban-overnight/TestUi/final-surfaces/`: `comparison.json` SHA-256 `28f466079e7cb422a636aef61a33296c60df6e5972fb5fda8bfbe43d2a7a46ad`, `inputs.json` `ab68429cfbc90b97f5bca62522b2cd56cad92427766ae3479f152498ae144259`, `observations.json` `c32891b362c37a7e256f9b9287ae2c3aba4583dfae2acd51f6c9077ff9eb8df5`.

## Hosted journeys

[All sixty release launches](browser-journeys.md) completed with matching output witnesses: light, heavy and extreme in both Chromium and WebKitGTK, five independent pairs each. On light Chromium, time from owner start to usable Today fell from 297.68 to 287.59 ms, paired −7.54 [−13.35, −0.64] ms; light GTK was mixed. Heavy Chromium returned to Today faster in every pair, 68.23→51.98 ms; heavy GTK opened Board faster in every pair, 376.77→370.59 ms. Heavy first usable, sequential 50-completion and search results had mixed signs in both engines. At 100,000 tasks every browser timing's paired range included zero: there is no general extreme-profile UI latency improvement from this suite.

Post-interaction server PSS was higher in all heavy pairs: Chromium +2.04 [0.74, 3.42] MiB, WebKitGTK +2.25 [1.29, 3.49] MiB. Extreme likewise showed +0.79 [0.31, 8.55] MiB in Chromium and +1.26 [0.82, 1.40] MiB in GTK. This checkpoint includes a large profile, its active plugin and 50 acknowledged completions. It is not the frozen workload's idle cgroup charge. Live network throttling was not used for this combined matrix: the much larger [isolated narrow-link static-file result](../server/) answers a different question.

## API, CLI, MCP and recovery

[Sixty independent launches](automation-journeys.md) compared actual public responses and verified the 25 MCP writes. For each read type there are 10 calls in each launch: **100 calls per persona across both arms**, not 100 independent samples. Per launch, the median one-shot CLI Today read was faster in all 15 pairs: paired medians −9.13 ms (light), −8.77 ms (heavy), −8.62 ms (extreme). MCP list improved by 0.58, 0.63 and 0.63 ms respectively; persistent MCP search and bulk edits had mixed paired results. The extreme HTTP search increased 14.38→14.60 ms, paired +0.15 [0.04, 0.28] ms. Post-automation owner PSS increased in every pair, with paired medians +1.05, +1.12 and +1.04 MiB. Neither post-workload measurement is a substitute for the frozen memory gates.

At 25,000 tasks, median JSON export fell 4.207→0.133 s, backup 2.847→1.431 s and restore response 4.336→2.104 s. At 100,000 tasks, export fell **60.475→0.537 s**, backup **18.661→3.897 s** and restore response **31.489→5.908 s**; every one of the five pairs improved and verified the exported bytes, the post-backup witness's absence after restart and the restored export. Light export and restore improved in every pair; light backup did not (one final launch was 257 ms slower). Cross-arm ordered query signatures light/heavy/extreme `dc60d592…`/`067f6039…`/`d04af48d…`; restored exports `1f08c314…`/`a183cdb0…`/`ce1b22f6…`. One preflight abort corrected the base native host provenance against its actual installer receipt before any paired samples. Independent readback report `~/.cache/junban-overnight/OptAutomation/final-cohorts/report.txt` SHA-256 `4addbfacfa360f82af8da172978fa02afa79016f8af66495bbc7ec42ff8115fe`.
