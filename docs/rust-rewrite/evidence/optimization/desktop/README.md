# Installed Linux desktop

**Opening Quick Capture saved 87.1 MB of process-tree PSS** at the median paired difference, with main still open. Use WebKitGTK's existing low-memory main-window compositing policy for this text-entry window too, before loading its first document. Do not merge its separate web context with main: GTK download policy is context-wide. The change did **not** meet the 250 MB main-only target or establish a latency improvement.

| Installed checkpoint                               |   Base median [min–max] | Candidate median [min–max] | Paired change median [min–max] |
| -------------------------------------------------- | ----------------------: | -------------------------: | -----------------------------: |
| Spawn → authenticated task observed, ms            |     2,404 [2,376–2,508] |        2,472 [2,366–2,715] |                  +96 [−38–207] |
| PSS at first observed task, MB                     |     270.2 [266.9–276.2] |        271.4 [267.5–277.7] |                +0.6 [−3.9–8.1] |
| Main PSS after 10 seconds, MB                      |     258.8 [256.3–260.8] |        257.4 [255.4–260.4] |                +0.7 [−5.0–1.6] |
| Tray restore → observed task, ms                   |           426 [382–439] |              424 [423–428] |                    −3 [−14–46] |
| First tray capture → observed entry, ms            |           584 [565–651] |              597 [564–608] |                    +6 [−54–34] |
| Reopen capture → observed entry, ms                |           342 [297–353] |              340 [333–350] |                    −2 [−19–43] |
| Main + visible capture, 10 seconds after entry, MB | **397.1 [393.8–400.5]** |    **310.0 [304.0–312.9]** |     **−87.1 [−92.2 to −86.5]** |

Five fresh launches per arm ran in one compositor, with order AB, BA, AB, BA, AB. Before the capture checkpoint, the first pair also completed a 600-second main-only idle; all five paired capture differences exceeded 86 MB. The target is evaluated at ten seconds, not at ten minutes. The 600-second endpoints were **248.38 / 248.84 MB**, with minute samples (including the start) ranging from 241.09–260.79 / 248.10–255.78 MB. These are one idle interval per arm, not five-pair idle evidence. Between the base settle and first minute, owner file PSS fell 17.88 MB while its anonymous PSS fell only 0.07 MB. Comparing measurements across sessions would be misleading. Main launch times varied in both directions; the main navigation and media-stream policy are unchanged. Check cold launch again on the composite rather than interpreting the median as a speedup.

One separate baseline/candidate launch pair per realistic, stopped persona provided a scale check, **not another performance estimate or a replacement gate**. In each, the same authenticated task control was observed on both arms. The heavy and extreme runs also verified the installed sibling plugin-host process and its PID at both main and capture checkpoints.

| Open + completed         | Spawn → observed task, base / candidate | Settled main MB | With capture MB |
| ------------------------ | --------------------------------------: | --------------: | --------------: |
| Light: 200 + 40          |                           2.66 / 2.72 s |   304.1 / 302.9 |   430.8 / 341.7 |
| Heavy: 5,000 + 20,000    |                           3.13 / 3.09 s |   352.0 / 365.5 |   481.6 / 400.7 |
| Extreme: 80,000 + 20,000 |                           3.84 / 3.76 s |   332.9 / 334.7 |   476.5 / 390.0 |

On the extreme profile the native owner record appeared after 0.80 s on both arms. Observing the native frame alone (1.05 / 1.18 s) would materially understate startup to usable data. In block 1 of the five-pair ordinary workload, the capture content process had 14.41 MB PSS in named graphics-surface/device mappings before the change; that family was absent afterwards. This is a subset of Linux PSS, not an estimate of the rest of the savings or of GPU VRAM.

All five pairs of window-only 680×140 Quick Capture frames passed Playwright's image comparator at the product visual threshold of 0.2, even requiring zero above-threshold pixels. They were not bit-identical: 4,950 of 95,200 pixels differed, 4,787 by only one channel level at most, with the largest difference 34/255. The heading, field, submit button and status hint were present at their original positions. No golden images were rewritten.

**Private X11 input check.** Five alternating pairs launched a hidden installed owner. Each submitted one task via the installed `--quick-capture` command, opened capture again via Ctrl+Shift+Space, typed another draft, pressed Escape, reopened via tray, and submitted with Enter without refocusing the input. Both windows were centered at (380, 430), 680×140, on the private 1440×1000 display. Both committed rows were visible in main, and the real CLI returned exactly those two titles on all ten launches.

| Xvfb checkpoint (not the GPU budget)                               | Base median [range] | Candidate median [range] |
| ------------------------------------------------------------------ | ------------------: | -----------------------: |
| Installed command → editable capture, ms                           |       679 [635–706] |            606 [600–625] |
| Hotkey → editable capture, ms                                      |        101 [49–102] |              49 [48–101] |
| Tray opens first main → saved row, ms                              | 2,154 [2,146–2,214] |      2,173 [2,121–2,208] |
| Visible main after used capture has been hidden for 10 seconds, MB | 490.4 [489.4–491.6] |      399.9 [397.0–400.1] |

All five X11 command observations were faster (median paired difference −77 ms), but this is a software-display measurement with 50 ms readiness polling. Do not generalize it into a physical-GPU latency claim. The hidden-capture memory difference was −90.6 MB at the paired median.

## What was measured

Both ordinary amd64 releases were built from `d5537aa48752b25c89774869b9fbe8e07ff9fa73` with the pinned tools (`pnpm install --frozen-lockfile`; `pnpm desktop build --bundles deb -- --locked`) and installed using [`install-prefix.sh`](../../../../../scripts/desktop-qa/install-prefix.sh) into separate 0700 prefixes. The candidate changes only the Linux capture view's pre-navigation setup; the renderer files and plugin-host executable were byte-identical across the two installations. No QA renderer, production signing key or system-wide installation was used.

| Build          | deb SHA-256                                                        | Installed desktop SHA-256                                          |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Base           | `e2d3b6bd7da4475533f769effb3f56e933f24a40e153b4b8e42aa5ff48aca407` | `7e5d11bb7b9612654fb689736e569a399ed033f645b051a618783e54d5c5d3b5` |
| Capture policy | `e38e5b61e1637b2b5dac6d125c128730692b2f3843b952ec82da10ab398da1f4` | `f18746f35541482dc81e6f902bf6813a7a6451d4f8ee11be29dd6a8b479efce2` |

The [frozen protocol](../../../../../docs/performance.md#desktop-main-window-memory) counts the complete authenticated main window with capture **unopened**, not an idle Rust PID. In a private GPU-backed headless GNOME Shell 50.1 session (Ubuntu 26.04.1, Linux 7.0.0-44-generic, WebKitGTK 2.52.6), use one stopped two-task SQLite seed, fresh WebKit cache/state per launch, a 1200×800 workspace and a ten-second settle. Start the clock at process spawn and stop on observation of the authenticated task control. This is **process-cold, OS-page-cache warm**. All PSS figures are decimal MB from `smaps_rollup` (KiB × 1,024); the existing child subreaper includes adopted helpers and excludes observer, compositor, bus and driver. They are not VRAM, summed RSS or physical-seat measurements. No display was unlocked and no monitor was captured.

The capture-specific checkpoint is separate: hide and restore main through the exported tray menu, activate Quick Capture, observe its editable field, then settle ten seconds with capture open. Tray timings include menu lookup and accessibility observation. A shown control is not a physical keypress. On private X11, the complementary journey uses the installed `--quick-capture` command and actual hotkey/typing, preserving the distinction from native Wayland. In both cases the tray watcher is a client of the application's real exported menu, not a real panel.

## Idle CPU and wake activity

In the base arm of block 1, the visible, capture-unopened tree accumulated **0.18 CPU seconds in 600.000 seconds** (0.030% of one core). `/proc` CPU ticks include departed threads within each surviving process; the tree's identities stayed stable. Minute snapshots of per-thread context switches are a proxy, not a `sched_wakeup` event count: the machine denied access to the `sched:sched_wakeup` tracepoint, and we did not change its kernel settings. Counts below omit thread lifetimes not present at both ends of an interval. No battery-power or physical CPU wake measurement is claimed.

Of **3.66 voluntary switches/s** across the tree, `blocking-1` contributed **2.00/s**: owner PID 307308 (start tick 18322946), TID 307316 (start tick 18322951), counter 27 → 1,227. `cargo tree --locked -p junban-desktop -i blocking --target x86_64-unknown-linux-gnu -e normal` resolves `blocking 1.7.0` only through `zbus 5.19.0` and `tauri-plugin-single-instance 2.5.5`. This matches the dependency's [reported 500 ms idle-worker timeout regression](https://github.com/smol-rs/blocking/issues/83). The [upstream fix](https://github.com/smol-rs/blocking/pull/84) had not shipped. Recheck this thread on the first fixed release; no fork, downgrade, singleton rewrite or change to `Cargo.lock` is justified by a demonstrated energy saving here.

## Package and compiler decisions

The base desktop binary was **56,339,448 bytes**, its sibling **16,483,296**, and the deb **49,552,840**. With the capture policy alone they were **56,338,936**, **16,483,296** and **49,552,898** respectively: not a download-size improvement. The base ELF has a 32.22 MB `.text`, 17.92 MB `.rodata` and no static symbol or debug-info section. The workspace already uses thin LTO, one codegen unit and symbol stripping. Do not switch to `panic = "abort"` to save unwind data: the [plugin driver](../../../../../crates/junban-server/src/plugin_host_process.rs) uses `catch_unwind` to turn worker panic into a terminal error and close the child instead of terminating the owner.

An actual `pnpm desktop bundle --bundles deb --config` trial with `bundle.linux.deb.compression` failed schema validation under the pinned Tauri CLI 2.12.6 (`compression` is an unexpected deb property). Its gzip control bundled successfully. No codec speed/size comparison is claimed; no dependency update or post-signing repack was introduced. These sizes include the base's voice payload, not the separate voice-removal change.

Fat LTO is not a per-package switch: [Cargo disallows `lto` and `panic` in package overrides](https://doc.rust-lang.org/cargo/reference/profiles.html#overrides). Changing the workspace release profile for the benefit of one shell would need matched evidence for the server, CLI, MCP and plugin host as well.

A separate installed release using `pnpm desktop build --bundles deb -- --locked --config 'profile.release.package.junban-desktop.opt-level="s"'` made the desktop executable **larger**, 62,413,232 versus 56,338,936 bytes, and the deb **larger**, 49,777,616 versus 49,552,898. Reject that size trade before running any runtime comparison. No release/debug profile, updater behavior, toolchain or package target was changed. The full signed-update matrix was not rerun for a rejected compiler flag.

## Checks and raw receipts

`cargo check --locked -p junban-desktop --all-features` passed in the dev profile. The release `shell::views::tests::workspace_uses_low_memory_compositing_and_keeps_voice` GTK test passed in private X11 (one passed, none failed); the installed keyboard and pixel checks above exercise the actual release windows. No physical seat, Windows/macOS GUI or hardware power measurement was used. All three disposable dpkg prefixes were removed.

Retained private inputs and data: `$HOME/.cache/junban-overnight/OptDesktop/`. `desktop-evidence.tar.gz` (SHA-256 `f63c507229a7306d0b12250351058425d623813367efc0f02363ec6462534b7a`) contains the build receipts, raw samples, compositor identity, private capture frames, comparison and scoped-check receipts. In particular:

| File                                                                        | SHA-256                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `matched.json` — per-launch smaps and minute-by-minute CPU/thread counters  | `6547dbb8e6820baa036ba0b8411d2f120d6d23066c4af6e2c2aea435e1225804` |
| `x11-input.json` — command/hotkey, post-capture tree and exact saved titles | `f4db94b72c6f804398ec7f84403fec6690e6fb2540b9fe7a82986ffc2ad97b8f` |

The composed branch needs its **own** final same-session base/candidate measurement after other builds stop. The scratch `final-gpu.sh` consumes independently pinned package receipts, installs both releases into new private prefixes and measures five alternating launches. It checks the two tasks in the pixels of all ten main-window-only captures as well as the authenticated accessibility controls; it cannot turn an over-budget median into a pass. See the [advisor review](review.md).

## Per-stage startup

[Startup stages](startup-stages.md) stamps spawn → owner record, mapped frame and first task with event-driven and native probes (the 50 ms polling above could not resolve better than about 100 ms), and attributes four proposed startup changes one at a time. None measurably helps.

## Startup placeholder

A themed window and a static placeholder while the workspace loads: first themed pixel about 130 ms sooner, the placeholder on screen at about 0.5 s instead of the sidebar at 1.0–2.5 s, nothing else moved. Owner approved on 11 December; see [startup-placeholder.md](startup-placeholder.md).
