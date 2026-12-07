# What stays in memory after Junban is hidden?

**The installed Linux change saved 74.90 MB after three minutes hidden** (median paired difference; all five pairs saved at least 72.95 MB). The trade-off is the first Quick Capture after that wait: about **0.47 s instead of 0.10 s** from shortcut to observed typed text. Rapid repeats kept the same window. This result is for a capture-only session after a confirmed save, not a hidden main window.

| Production checkpoint                          | Previous release | Guarded release |
| ---------------------------------------------- | ---------------: | --------------: |
| Hidden process-tree PSS at +185 s, median (MB) |           264.15 |          187.81 |
| First shortcut after +185 s, p50 / p95 (ms)    |  100.88 / 102.21 | 471.57 / 482.19 |
| Immediate repeat shortcut, p50 / p95 (ms)      |  101.19 / 102.84 |   49.69 / 50.41 |

Five alternating baseline/candidate pairs ran the real three-minute timer (185 seconds before observation; no shortened timer or debug switch). Both arms used the private session and stopped light profile described below. Each launch made four rested and four immediate reactivations, giving 20 of each per arm. Timing includes the X11 shortcut, accessibility observation and a character typed into the autofocused field; p95 is nearest rank. Immediate reopens reused the same native window ID; their observed timings are not a claim that the change speeds up warm opens. Each original owner stayed alive, served nine distinct saved tasks on readback and quit cleanly. In a separate step after the first candidate sample, an unsent draft survived another 185 seconds hidden. The paired savings ranged from 72.95 to 76.34 MB; the difference of arm medians is not the median of paired differences.

[Individual installed-release observations](tray-capture-installed.csv). Candidate product source `f020ee88cad4b607973f49fbf71d0442db68bdf4` on top of `184e57d`; installed candidate deb SHA-256 `f5fcbdc0049106958b41ba864455edda2ad7f067ea3bf3a1618ebdd8f95e8ff7`, desktop ELF `44db093a2fbd4ed4988c8bb47d9917d83f6c26be0cf500b417dc7aa148e2a17f`. Neither this table nor the baseline was measured on the later advisory-bumped tree.

The independent performance reviewer reproduced the gate result from all ten per-PID records and signed off on the measured Linux build and its eligibility rules. The reviewer rejected the never-opened baseline as a surrogate for destruction, required a same-owner save/readback after recreation, and challenged draft recovery, concurrent reopen and downloads. The controlled test and the installed run below address those points. The alternative is retaining the window indefinitely: faster first entry after a long idle, at the measured memory cost.

A login start that never creates a window is not representative of a window closed to the tray. The earlier hidden window still owns a document; that can include unsaved work. The difference between these states is **headroom, not the amount safe eviction would actually return**.

The [individual baseline samples](tray-hidden-baseline.csv) contain exact byte counts and tray-menu reopen times.

## Installed release baseline

Five independent launches per row. Decimal MB, whole-product proportional set size (PSS), including WebKit children. The clock starts when the original owner is ready and both windows are hidden. Component medians are independent; they need not add up to the median total.

| State                                                            | Median at +10 s | Median at +30 s (range) | Anonymous / file / shared at +30 s |
| ---------------------------------------------------------------- | --------------: | ----------------------: | ---------------------------------: |
| Start `--hidden`, never open a window                            |           85.12 |     85.48 (85.12–87.38) |               26.93 / 58.56 / 0.00 |
| Open Today, wait for a real task, close through Openbox (Alt+F4) |          336.46 |  313.19 (298.86–318.13) |             143.43 / 164.91 / 5.77 |
| Start `--hidden`, use Quick Capture, submit and hide             |          264.40 |  261.75 (259.33–262.24) |              99.73 / 161.64 / 0.39 |

The never-opened process was the desktop owner alone. Both previously used states also retained `WebKitWebProcess` and `WebKitNetworkProcess`; swap PSS was zero. At +30 seconds, the median **within-block** differences from never opened were 225.98 MB for Today and 174.86 MB for capture. Do not subtract these values from a published desktop memory gate. In particular, file-backed mappings can remain in the owner even after a view is destroyed.

Restoring the existing **warm** view via the real tray menu took 102.64 ms median to observe the same visible task, or 22.18 ms median to type and observe a character in the capture input (five restores each). These are not cold recreation times or a global shortcut benchmark.

### Method

- Pristine product `184e57d40509bb5a85507be59aacf91a703d542a`, fresh optimized `pnpm desktop build --bundles deb -- --locked`, Rust 1.100.0, pnpm 12.23.0, local Node 26.0.0 (below CI's 26.13.1; the production asset build and release-graph check completed). Installed `junban` 0.1.0 with [`install-prefix.sh`](../../../../../scripts/desktop-qa/install-prefix.sh) in a private trusted dpkg root. No development server or system package change. Deb SHA-256 `beaf5145b3a3c288e0840bace8b238e6ac99cfcaa6f84b4ff70c20cf001e23bb`; installed desktop ELF `7ad20c3cd0d5737ebdc9f785616f512f42602aebb4e5dc9bfb73142b7706f7e6`. Each launch verified installed payload files against the deb.
- Each launch used a fresh copy of the same stopped [light persona](../../../../../docs/performance.md#comparing-everyday-workflows): seed 739, December 7, 2026, 200 open + 40 completed tasks, 10 projects and 15 tags. SQLite SHA-256 `397dd7ec7d970a213d7716d89215e96082484c22e385cbdddea0a5cc31e1b006`. No personal data. All five Today launches exposed the same authenticated task; search verified the captured task after reopening.
- Ubuntu 26.04, Linux 7.0.0-44, GTK 3.24.52, WebKitGTK 2.52.6. Every launch had a fresh private HOME, XDG, D-Bus, AT-SPI, Xvfb 1440×1000 at 96 DPI and Openbox. Both Wayland variables unset, `GDK_BACKEND=x11`; no physical display and no claim about VRAM. A private status-notifier watcher drove the installed tray menu. Five rotating blocks started with fresh/main/capture/fresh/main respectively. Shared heavy slot, 8 GiB scope, no file-cache flush. This is a matched within-host comparison, not the authoritative private GPU gate.
- The [subreaper](../../../../../scripts/desktop-qa/supervise.py) owns only Junban and its descendants (including reparented processes); it excludes the observer, tray host and display. Read `Pss`, `Pss_Anon`, `Pss_File`, `Pss_Shmem`, `SwapPss` from `/proc/PID/smaps_rollup`, multiply kB by 1024, reject changed PID/start-time inventory during the snapshot. Check profile owner PID before and after hiding, real keyboard input on reopening capture, clean tray Quit and removal of owner metadata.

## Controlled test: what does destruction actually return?

Before changing the product, a scratch-only experiment installed one optimized diagnostic deb (`06da84f79f27e7622965ae9a6617d412367f1592ae5d600dc65c14f538ed1020`). In the retained arm it performed the normal capture hide; in the experimental arm it called Tauri's `destroy()` at the same point. **Only** the synthetic, already-saved input was used. No renderer was killed. The probe and its switch are not shipped.

Five alternating retained/destroyed pairs, the same stopped light profile and X11 protocol, with no main window. Thirty seconds after the first confirmed save, whole-tree PSS was 255.95 MB retained and 176.13 MB destroyed. **Median within-pair saving: 79.78 MB (range 74.91–80.19)**, clearing the 50 MB threshold. The hidden state does not go back to its never-opened footprint. In each launch the same owner handled four more real shortcut → type → save cycles; all five distinct tasks were read back via UI search. [Exact memory and activation samples](tray-capture-causal.csv).

Shortcut → observed typed character, 20 activations per arm: retained **101.26/102.38 ms** p50/p95; immediate destruction **452.92/481.22 ms**. Thus immediate retirement would impose a noticeable delay on repeated entry. The product uses a three-minute uninterrupted grace period to keep rapid captures warm. Three minutes is a policy choice, not an inferred user frequency or an empirically optimal cutoff.

### What makes the Linux capture eligible?

Only a successful save response—including a confirmed replay of the original request—starts the clock. Escape, blur, a lost response, or closing an empty window does not. A new presentation cancels the old deadline; a response from an old presentation cannot hide the new one. At expiry the shell keeps the view if a main workspace has ever opened, a microphone grant or download is outstanding, the owner is stopping/restoring, or the recovery file cannot be proven absent. The capture renderer must still acknowledge that its input is empty and it has no save, retry or recovery pending. Failure to get that acknowledgement means **keep the view**. Reopening after retirement uses the same owner and the normal capture creation path.

### Main already opened, then hidden: keep capture warm

Retiring only Quick Capture while a hidden main window remained resident saved **46.65 MB** median within pairs (45.63–49.94 MB). **None of the five pairs reached the 50 MB threshold.** The shipped rule therefore keeps capture warm once the main window has opened, even after a confirmed save. This decision is about the measured saving, not a requirement to discard the main window or to prove every operation in it has finished.

Using the same light persona and private X11 observer, five alternating pairs ran one installed diagnostic deb based on the advisory reference (`447c2fa4ec9aa1e778dac19332b70ddc17bdbe44a934a70df77f12cbf7c52f74`). A scratch-only switch allowed a confirmed capture to retire after its normal three-minute grace with main hidden; the other arm kept it. The owner opened Today, the observer typed an unsaved main draft, closed main to the tray, submitted a capture and measured the whole tree at +185 seconds. Median PSS was 414.90 MB retained and 368.25 MB retired. After the checkpoint, both arms accepted another shortcut and save. The same main XID, original main WebKit PID/start time, unsaved field contents, original owner and both saved tasks were verified. [Individual pairs](tray-main-resident.csv). The diagnostic switch is not shipped.

### Why not evict the main window?

The 313.19 MB used-and-hidden main window is an opportunity, not a safe eviction rule. A blank-looking screen can still have off-screen form drafts, pending mutation receipts, an undo action, a voice session, or a prepared, in-flight or unpublished download. There is no single authoritative inventory for all of these. Recreating the renderer would discard its transient state; absence of a visible input is not evidence that no work would be lost. Keep the main window resident unless those lifetimes are accounted for end to end.

### Why leave other platforms unchanged?

The paired experiment measured Linux WebKitGTK, not WebView2 or WKWebView. Windows may preserve page state with [WebView2 `TrySuspend`](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_3#trysuspend), but it is asynchronous, best-effort, and requires an invisible controller. Tauri 2.13 exposes the native controller, not a cross-platform suspend operation. Without Windows measurements of suspension, resume and pending activations, this change neither calls it nor falls back to destruction. macOS likewise keeps its existing window lifetime; no measured WKWebView saving or reopen result is asserted.
