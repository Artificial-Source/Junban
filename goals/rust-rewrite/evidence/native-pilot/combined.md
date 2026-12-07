# Native desktop pilot: final measurements

**Do not adopt the native pilot.** The final measured executable passed memory and startup targets, but two of five 4K scrolling trials exceeded 50% of one core. The earlier executable independently missed the same threshold. The matched campaigns below are separate; no number was moved between binaries.

The pilot-only branch is based directly on `main`. It does **not** include tray eviction. The shipped Tauri Quick Capture form uses the same atomic Rust submission as the pilot; its focus, window lifetime and tray behavior remain those of `main`. The earlier stacked tests below are retained as historical evidence, not as features of this branch.

## Final executable (`7d4e007e`)

The final change to linked Rust source (`c9251802e4511e55498855599feea97a660f76bb`) documents the existing HTTP 413 response for capture. Its release executable SHA-256 is `7d4e007e229b3fc226a05e28aeeac66ff731ea47fdfbc8ab73a0d6e679f82c68`. The [one-pair sanity run](measurements/schema/sanity.json) found native 41.76 MB / 115.09 ms, outside the previous executable's 47.19–47.80 MB / 108.38–114.34 ms spread. It was not scored. Fresh campaigns used the same installed package, same private-session protocol, same 240-task profile and five alternating launches per arm.

| Gate                                                |          Installed desktop |                    Final native | Result                                           |
| --------------------------------------------------- | -------------------------: | ------------------------------: | ------------------------------------------------ |
| Main PSS, median                                    |                  334.05 MB |                        41.58 MB | Pass (≤80 MB)                                    |
| Capture, median paired increase                     |                  +58.62 MB |                        +0.34 MB | Pass (≤10 MB)                                    |
| First real task painted, median                     |                2,669.04 ms |                       111.58 ms | Pass (≤500 ms)                                   |
| Shortcut to first character                         | 5/20 misses, no finite p95 |             20/20, 70.17 ms p95 | Pass (≤150 ms)                                   |
| Idle CPU per full 600-second interval               |            0.39–0.45 CPU-s |                 0.17–0.19 CPU-s | Pass (every native trial ≤0.20 CPU-s)            |
| 4K scrolling CPU, % of one core                     |             135.74% median | 49.76% median; **50.54% worst** | **Fail** (every trial ≤50%)                      |
| Observed change interval, median of per-launch p95s |                   45.93 ms |                        20.26 ms | No optical regression; not physical frame timing |

[Launch](measurements/schema/launch.json) and [fixed-deadline capture receipts](measurements/schema/capture.json) include per-process PSS and all input outcomes. The calibrated first task is visible in both [desktop](measurements/schema/desktop-glyph.png) and [native](measurements/schema/native-glyph.png) pixels. Capture snapshots started 10,000.062–10,000.102 ms from observed foreground, irrespective of key confirmation. In decimal MB, main anonymous/file/shared medians were 161.94/166.59/5.25 desktop vs 9.40/30.24/1.92 native. With capture open in the separate paired campaign they were 207.84/178.72/5.77 vs 9.42/30.33/2.11.

The [final idle receipt](measurements/schema/idle.json) contains ten fresh processes in one uninterrupted private session. Installed CPU-seconds were 0.45, 0.44, 0.41, 0.39 and 0.45; native 0.19, 0.18, 0.17, 0.18 and 0.18. Each interval lasted at least 600 seconds. Earlier interrupted sessions contributed no samples. The independent reviewer verified the process ticks and signed the measured gates, including the strict 4K failure.

Each [scroll trial](measurements/schema/scroll.json) moved the list in every 250 ms interval. Native used 49.5222%, 49.7575%, 49.1579%, **50.5388%** and **50.3716%** of one core; installed used 134.5685%, 135.7390%, 135.1435%, 135.9040% and 136.4310%. No sample was discarded. The next experiment is a GPU renderer comparison (FemtoVG or Skia) under the same 4K, memory and launch gates.

## Earlier combined executable (`da490b99`)

In one of five 4K trials this executable used 50.34% of a CPU core, above the 50% limit. The software renderer ran without a GPU; no memory or startup stop threshold tripped.

Product source: `6ce719935068a14ac77d2976ba6e740b20791247`, including the tray change and the advisory-corrected dependency graph. Release binary SHA-256 `da490b99fbf17858f677c0084847836674a4f5ff5a68e7292624085a5197ab92`. Reference: installed Linux desktop from `184e57d40509bb5a85507be59aacf91a703d542a`, package `beaf5145b3a3c288e0840bace8b238e6ac99cfcaa6f84b4ff70c20cf001e23bb`. See the [protocol](protocol.md) and [original candidate and redraw diagnostic](results.md). The initial combined-build sanity pair was outside the original range on both arms (main PSS 336.88 → 47.40 MB, paint 2,615.36 → 108.19 ms). None of that pair's samples contributes to the table below.

| Gate                                           |                                 Installed |                 Combined native | Result                                                    |
| ---------------------------------------------- | ----------------------------------------: | ------------------------------: | --------------------------------------------------------- |
| Main PSS, median of five launches              |                                 337.64 MB |                        47.31 MB | Pass (≤80 MB)                                             |
| Capture opened, median paired PSS increase     |                                 +58.68 MB |                        +0.26 MB | Pass (≤10 MB)                                             |
| First task painted, median                     |                               2,654.86 ms |                       109.75 ms | Pass (≤500 ms)                                            |
| Shortcut → first character, 20 activations     | 5 cold keys unacknowledged; no finite p95 |             20/20; 70.44 ms p95 | Pass (≤150 ms)                                            |
| Idle CPU per full 600 seconds                  |                           0.41–0.48 CPU-s |                 0.17–0.19 CPU-s | Pass: every observation ≤0.20 CPU-s                       |
| 4K scrolling, % of one CPU core                |                            136.68% median | 49.53% median; **50.34% worst** | **Fail:** every trial must be ≤50%                        |
| 4K optical change cadence, median of five p95s |                                  44.71 ms |                        19.88 ms | No observed regression; physical smoothness owner-pending |

An independent reviewer recalculated every matched performance gate from the raw receipts, including each PSS delta and each idle process-tree tick interval. The reviewer upheld the 4K failure; this is not release sign-off.

## Memory, timing and motion evidence

The [launch receipts](measurements/combined/launch.json) identify the same first task row in both arms ([installed glyphs](measurements/combined/desktop-glyph.png), [native glyphs](measurements/combined/native-glyph.png)). The 10-second [capture snapshots](measurements/combined/capture.json) started independently of first-character acknowledgement, 10,000.061–10,000.102 ms after foreground detection. The PSS increases for the five installed runs were 58.68, 59.16, 57.87, 57.87 and 60.00 MB; native 0.23, 0.25, 0.26, 0.27 and 0.27 MB. Each is a paired difference, not a subtraction of the medians in the component table.

All ten [idle observations](measurements/combined/idle.json) cover full 600-second periods. Desktop used 0.41, 0.41, 0.44, 0.46 and 0.48 CPU-seconds; native used 0.18, 0.18, 0.19, 0.17 and 0.19. See the [initial sanity pair](measurements/combined/sanity.json) separately.

| Median decimal MB | Desktop main (launch) | Native main (launch) | Desktop main (capture run) | Native main (capture run) | Desktop + capture | Native + capture |
| ----------------- | --------------------: | -------------------: | -------------------------: | ------------------------: | ----------------: | ---------------: |
| Anonymous         |                162.10 |                 9.40 |                     161.51 |                      9.40 |            207.41 |             9.44 |
| File              |                170.06 |                35.99 |                     170.72 |                     36.10 |            183.65 |            36.11 |
| Shared memory     |                  5.77 |                 1.92 |                       5.25 |                      1.92 |              5.26 |             2.11 |
| Total             |                337.64 |                47.31 |                     337.60 |                     47.43 |            396.28 |            47.66 |

[4K scroll receipts](measurements/combined/scroll.json): the five native CPU trials used **50.3435**, 48.9558, 49.9193, 49.5349 and 49.3965% of one core. The five installed trials used 136.4822, 136.6763, 136.6879, 136.8474 and 135.9436%. Every trial received 300 wheel pulses over five seconds. All 250 ms bins contained visible changes (≥7 on installed, ≥13 on native). Neither the 66.89 → 30.23 ms worst observed gap nor a faster optical observer is a physical frame-time measurement. Next experiment: test Slint's GPU renderer (FemtoVG or Skia) against the same 4K, memory and launch gates, not just scrolling.

## Historical checks on the earlier stacked branch

On the combined product revision, the two atomic storage tests passed: a lost-reply replay across midnight and a renamed tag returned the original task and supported undo; a late insertion failure left no new tag or receipt. Discovered-owner native capture returned identical data through the CLI and HTTP API. A conflicting native edit retained its initial revision. The production renderer passed all three receipt/draft cases: lost reply and one confirmed replay with one persisted task and tag; a committed response delayed until a later presentation; and recovered draft requiring explicit submit. Only a confirmed receipt clears the submitted draft; only a still-current presentation may hide and arm retirement. The independent reviewer signed these results and the complete cargo-deny pass. Regenerated notices SHA-256 `e806f63a443854c580027c8b2fe20f335fe46627332adf449d1723696b2f268d`.

The [named-control, keyboard/AT-SPI, IME/RTL, HiDPI and screenshot evidence](ui/README.md) used the prior `e97bfe0` executable; its Slint UI source is unchanged in the combined build. Visual design, physical 4K smoothness, spoken Orca, NVDA and VoiceOver remain owner checks.
