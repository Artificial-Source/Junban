# Native desktop pilot: combined build

**Do not adopt this build.** In one of five 4K trials it used 50.34% of a CPU core, above the 50% limit. A lower median does not cancel the failed trial. The software renderer ran without a GPU. The stop thresholds for main memory and startup were not reached.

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

## Shared owner and tray correctness

On the combined product revision, the two atomic storage tests passed: a lost-reply replay across midnight and a renamed tag returned the original task and supported undo; a late insertion failure left no new tag or receipt. Discovered-owner native capture returned identical data through the CLI and HTTP API. A conflicting native edit retained its initial revision. The production renderer passed all three receipt/draft cases: lost reply and one confirmed replay with one persisted task and tag; a committed response delayed until a later presentation; and recovered draft requiring explicit submit. Only a confirmed receipt clears the submitted draft; only a still-current presentation may hide and arm retirement. The independent reviewer signed these results and the complete cargo-deny pass. Regenerated notices SHA-256 `e806f63a443854c580027c8b2fe20f335fe46627332adf449d1723696b2f268d`.

The [named-control, keyboard/AT-SPI, IME/RTL, HiDPI and screenshot evidence](ui/README.md) used the prior `e97bfe0` executable; its Slint UI source is unchanged in the combined build. Visual design, physical 4K smoothness, spoken Orca, NVDA and VoiceOver remain owner checks.
