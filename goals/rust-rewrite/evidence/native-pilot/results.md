# Native desktop pilot: measured results

The native pilot is **not shipped**. The experiment compares a Slint software-rendered Today and Quick Capture with the installed current desktop, using copies of the same 240-task profile. No production credentials, physical display or real user tasks were used. See the [protocol](protocol.md) for thresholds, measurement boundaries and stop rules.

| Gate                                                  |                                             Current desktop |                                                                                        Native pilot | Disposition                                                                |
| ----------------------------------------------------- | ----------------------------------------------------------: | --------------------------------------------------------------------------------------------------: | -------------------------------------------------------------------------- |
| Settled main-window PSS, median                       |                                                   332.65 MB |                                                                                            41.29 MB | Pass (≤80 MB)                                                              |
| Additional PSS with Quick Capture open, paired median |                                                   +59.67 MB |                                                                                            +0.33 MB | Pass (≤10 MB), identical foreground-to-snapshot deadline                   |
| First real task painted, median from process spawn    |                                                 2,824.07 ms |                                                                                           169.13 ms | Pass (≤500 ms)                                                             |
| Global shortcut → first typed character, p95          |          No finite p95: 5 of 20 first keys not acknowledged |                                                                         71.15 ms; 20 of 20 accepted | Pass (≤150 ms)                                                             |
| Idle CPU, five complete 600-second windows            |                          0.41, 0.41, 0.40, 0.45, 0.43 CPU-s |                                                                  0.18, 0.18, 0.19, 0.18, 0.18 CPU-s | Pass: every native trial ≤0.2 CPU-s                                        |
| 4K scrolling CPU and visible change intervals         | 135.76% median of one core; median p95 optical gap 44.78 ms |                                        49.80% median, 50.38% worst; median p95 optical gap 19.90 ms | **Fail:** one native trial exceeded 50%; physical smoothness owner-pending |
| Accessible controls and keyboard/AT-SPI actions       |       Existing React reference; no matched speech benchmark |           Ten snapshots, no unnamed actionable controls; keyboard and AT-SPI add/edit/complete/undo | Pass for Linux automation; real readers owner-pending                      |
| Text entry                                            |               Existing desktop reference; no new IME timing | Real IBus Cangjie candidate and commit without submit; mixed Hebrew/Latin text edited and persisted | Pass for observed private input flows                                      |
| Design                                                |         Real hosted Today and packaged Capture, both themes |                                                Matched [light/dark comparison plates](ui/README.md) | Owner-pending                                                              |

Neither the 120 MB main-window nor the 1 s first-task stop criterion tripped. These launch results do **not** establish scrolling, power use, visual parity or screen-reader quality.

The software renderer completed the 4K test. The GPU-memory stop rule did not trigger: no GPU renderer was used or shown to be necessary. The 50% scroll target still failed; it is not a stop threshold or permission to average away the worst trial.

## What was measured

- Current: the installed `junban` 0.1.0 amd64 Debian package rebuilt from `184e57d40509bb5a85507be59aacf91a703d542a`. Its package SHA-256 is `beaf5145b3a3c288e0840bace8b238e6ac99cfcaa6f84b4ff70c20cf001e23bb`; the installed executable is `7ad20c3cd0d5737ebdc9f785616f512f42602aebb4e5dc9bfb73142b7706f7e6`. **This is the frozen reference, not a claim about a later main or tray build.**
- Candidate: `e97bfe0b225bf59ab7c44fa0aee47eb71803fbef` including final UI `5281b353df15aa53e44bb73968786fa5f22510be`; locked release executable SHA-256 `363f2a9814b1641da7d51e49afa965f1395b29c8caaad1337dc7ddcc10e5e51e`. A preliminary narrow-list build was discarded before final comparison. The matching CLI is `b2411b4b57b59968c39516fd8b8571d9ff50ece332b5001a7cf7810da1ebd37f`.
- Host: Ubuntu 26.04.1 x86-64; Intel Core i9-10850K; Rust 1.100.0. Seed database SHA-256 `397dd7ec7d970a213d7716d89215e96082484c22e385cbdddea0a5cc31e1b006` (200 pending, 40 completed). Installed and native arms alternated five times. Each launch had a fresh copy and private app cache. System page cache was not flushed.
- Both launch witnesses identified **“Verify support coverage · work 000086”** in the first task row; compare the [desktop pixels](measurements/desktop-glyph.png) and [native pixels](measurements/native-glyph.png). Maximum pixel-poll gaps were 5.45 ms desktop and 0.69 ms native. Every main PSS snapshot covered the desktop process plus its WebKit network and web processes, or the single native process.
- For each arm, the first shortcut invocation of each launch was a cold capture-window presentation; three more reused it. In the current desktop's five first presentations the editor never acknowledged the immediately sent `a` within four seconds. We kept those failed trials. On native, all first keys arrived in the foreground capture editor from a different foreground application, under the product owner's PID. These are observed upper bounds, including AT-SPI verification.

| Median PSS (decimal MB) | Desktop main (launch) | Native main (launch) | Desktop main (repeat) | Native main (repeat) | Desktop + capture (repeat) | Native + capture (repeat) |
| ----------------------- | --------------------: | -------------------: | --------------------: | -------------------: | -------------------------: | ------------------------: |
| Anonymous               |                162.79 |                 9.41 |                161.88 |                 9.41 |                     207.86 |                      9.43 |
| File                    |                164.41 |                29.96 |                168.41 |                29.75 |                     182.10 |                     29.83 |
| Shared memory           |                  5.25 |                 1.92 |                  5.25 |                 1.92 |                       5.26 |                      2.11 |
| Total PSS               |                332.65 |                41.29 |                335.90 |                41.09 |                     395.40 |                     41.41 |

Columns are medians of their own observations; do not sum median components or subtract the total medians to obtain the paired increase. [Launch receipts](measurements/launch.json) retain each PID, snapshot, activation and paint time. Published receipts replace only the workstation-specific installed binary path and include the original source receipt digest.

The [capture-only repeat](measurements/capture.json) fixed an observer timing bias found in review. In the original launch run, the 10-second settle began **after** input confirmation, giving timed-out desktop cold captures an additional four seconds. The repeat starts the clock on first observing the foreground capture window, independent of its input outcome. All ten PSS samples began 10,000.061–10,000.095 ms later; all five baseline first keys still failed and all five native first keys arrived. Baseline paired deltas were 61.13, 58.10, 59.67, 59.79 and 58.85 MB; native 0.33, 0.39, 0.40, 0.32 and 0.31 MB. Only these repeat deltas score the incremental-memory gate; the original launch-run samples remain available for inspection.

The [idle receipts](measurements/idle.json) show complete 600-second wall intervals and process-tree ticks at 100 Hz. No CPU result was extrapolated from a shorter trial.

## Scrolling on the private 4K display

Every scored client was fullscreen at 3840×2160. The existing desktop’s Overdue section occupied 1,280 pixels horizontally; the corrected native Tasks list occupied 3,536 pixels. The lists are real product layouts, not equal-width benchmark panels. Every trial received 300 wheel pulses over five seconds. Every 250 ms interval contained at least six observed changes on the desktop and twelve on native.

| Each five-second trial               | Installed desktop                      | Native pilot                          |
| ------------------------------------ | -------------------------------------- | ------------------------------------- |
| Whole-product CPU, % of one core     | 135.88, 135.76, 135.49, 135.88, 134.88 | 48.92, 49.19, 49.93, 49.80, **50.38** |
| Per-trial p95 visible-change gap, ms | 46.12, 46.54, 41.88, 44.78, 44.78      | 21.50, 19.90, 19.42, 19.80, 19.94     |
| Worst gap in each trial, ms          | 52.06, 61.75, 48.36, 68.89, 60.15      | 23.91, 22.71, 21.97, 21.97, 22.66     |

Native showed more changes and shorter optical gaps under this driver. The observer itself sampled at different rates (per-trial p95 sampling gaps 17.62–18.59 ms desktop and 9.23–10.20 ms native). These are not physical screen presentation timestamps. See the [raw scroll traces, CPU, input timings and list bounds](measurements/scroll.json); real 4K smoothness still needs an owner check.

An independent reviewer recalculated the launch, memory, idle and 4K results from the receipts and upheld the 4K gate failure. That review covers the named Linux candidate and observed interactions, not deployment, physical frame timing, spoken screen-reader output or visual acceptance.
