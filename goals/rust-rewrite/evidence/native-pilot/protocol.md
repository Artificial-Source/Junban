# Comparing Junban’s two desktop windows

This is a development experiment, not a new desktop release. Use disposable profiles and a private display. Never point the measurement driver at a live user session.

## Products and profile

Build `junban-native` in release mode, with the locked dependencies and Slint software renderer. The comparison is the installed `junban-desktop` from the unsigned Debian package built from `184e57d40509bb5a85507be59aacf91a703d542a` (the current desktop, not the earlier toolkit spike). `linux.installed` verifies the package database, package owner, version and byte-for-byte installed payload. Record the binary and package SHA-256. Neither product gets a special measurement mode.

Seed one light persona containing 200 pending and 40 completed tasks, 10 projects and 15 tags. Before each launch, copy the same database and verify its SHA-256. Give each copy fresh config, data, state and cache; the processes and their owner metadata must die with that launch. This is cold **process and application cache** startup, not cold kernel page cache. Alternate installed desktop, then native, within the same private X11/Openbox session for each comparison.

## Measurements

Use `scripts/desktop-qa/x11-session.sh` and `scripts/desktop-qa/native-pilot-measure.py` (`--help` lists the inputs). The tools require Python with Gdk, AT-SPI and Pillow, and `xwininfo`, `xdotool`, `xmessage` and Tesseract English data. Use five launches per product per gate. Report decimal MB (1,000,000 bytes), not MiB or RSS. Preserve raw samples, including failed activations; do not drop outliers.

- **Launch:** First calibrate a small high-contrast glyph from a genuine visible task for each arm: match a rendered screenshot via OCR against its actual task name in AT-SPI. Calibration launches are not timed. In each measured launch, start the clock just before spawning the application and stop when that reference patch appears in the private X root pixels. Report the observed upper bound including window lookup, region capture and sampling delay. A mapped blank window, a database row or a populated accessibility tree alone is insufficient.
- **Memory:** Ten seconds after real paint, read `smaps_rollup` for every living descendant of a dedicated subreaper (not the observer). Record PSS, anonymous, file and shared-memory PSS per PID and total. Confirm stable process identities across the sample, the expected owner PID, and both WebKit helper types on the current desktop. Measure again with both windows visible for ten seconds; subtract within each launch before taking the median.
- **Shortcut:** Activate a separate foreground X client, send the real system shortcut, wait for the capture window to become foreground, and send a printable key. Stop only when the editor contains that character through AT-SPI. Record capture owner PID, window ID, key dispatch time and observed text time. Clear the draft and hide, then repeat. Four activations per launch give 20 per arm; use nearest-rank p95. The first activation includes lazy window creation. A lost first key is a failed attempt, not a slow success.
- **Idle:** With Today loaded and settled, measure CPU ticks across the complete product tree for 600 seconds, including wait-accounted child CPU but not the external observer. Preserve process start identities when sampling. Do not extrapolate a shorter interval.
- **Scroll:** Use a private 3840×2160 display **and** a verified fullscreen client of those dimensions. Send identical five-second alternating wheel bursts through XTest; sample actual list pixels independently and report whole-product CPU as a fraction of one core, visible-change intervals and observer gaps. The optical intervals are not hardware presentation timestamps. If scrolling does not continue across the recorded intervals or the sampler cannot distinguish the distributions, mark frame comparison inconclusive, never pass. Real 4K smoothness remains an owner check.

For scrolling, compare the median of the five per-launch p95 optical frame gaps and retain the worst gap for each trial. Every 250 ms interval must show motion and every run must use the full 4K client. Treat an apparent difference within the observer's timing resolution as inconclusive. For idle and scroll CPU, report all five observations: a median must not hide a run above the ceiling.

The thresholds are ≤80 MB main, ≤10 MB added capture, ≤500 ms first-task median, ≤150 ms shortcut p95, ≤0.2 CPU-s/600 s idle, and ≤50% of one core for 4K scrolling with no frame regression. Stop rather than widening a threshold if settled median exceeds 120 MB, first-task median exceeds 1 s, or a required GPU renderer would exceed 120 MB.

## Non-automated decisions

Owner approval of light/dark screenshot pairs, real 4K interaction and audible NVDA, VoiceOver and Orca testing are separate from mechanical validation. An accessible role or a successful synthetic click is not proof of what a screen reader announces. No installer or adoption decision follows simply from a passing Linux measurement.
