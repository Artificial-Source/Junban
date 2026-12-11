# Quick Capture: first-key delivery on Linux

**Decision:** do not delay showing Quick Capture until its web editor is ready. That prevents post-focus loss but shifts the same typing to the previously focused application. Do not destroy a warm capture webview on idle: each recreation repeats the cold failure. Neither candidate changes the shipped runtime on this branch.

## Cause

On `6ef737b`, [`views.rs:217–225,336–348`](../../../../../src-tauri/src/shell/views.rs#L336) creates a blank Linux webview, starts asynchronous navigation, then presents the window. [`CaptureWindow.tsx:52–75,194–205`](../../../../../src/ui/desktop/CaptureWindow.tsx#L52) focuses the real input after mount. A diagnostic recorded **only timestamps, GTK focus and load milestones**, not key values. On X11 the first cold / recreated key reached the focused `WebKitWebView` **120 / 110 ms before** `capture.html` committed; native Wayland: **119 / 114 ms before**. The window manager and GTK had already delivered it; the destination document did not exist. DOM-start listeners and forcing GTK focus cannot recover it. No retaining or replaying keystrokes was accepted.

## Matched installed-release results

Each row is 20 activations per build. The shortcut started at a separate focused synthetic GTK entry. The NativePilot probe sent one character to the seat immediately after the OS reported capture foreground, then read both fields using AT-SPI. **Focus** is shortcut → visibly foreground (median / nearest-rank p95, ms): this is potential exposure to the previous app. **Typeable** is shortcut → first character observed by AT-SPI (p95, ms), an upper bound, not time-to-paint. A dash means it never appeared within four seconds. All 240 post-focus injections left the previous field empty.

| Display / case     | Lost: shipped → wait for editor | Focus: shipped → wait for editor | Typeable: shipped → wait for editor |
| ------------------ | ------------------------------: | -------------------------------: | ----------------------------------: |
| X11 warm           |                           0 → 0 |            31.9/34.9 → 21.0/25.0 |                         41.7 → 31.0 |
| X11 cold first     |                          20 → 0 |          62.5/78.0 → 301.7/322.0 |                           — → 461.4 |
| X11 recreated      |                          20 → 0 |          42.3/46.4 → 296.3/304.0 |                           — → 443.9 |
| Wayland warm       |                           0 → 0 |            65.6/67.3 → 66.0/67.6 |                         76.8 → 76.3 |
| Wayland cold first |                          20 → 0 |          90.3/92.5 → 336.5/345.3 |                           — → 488.4 |
| Wayland recreated  |                          20 → 0 |          80.4/84.2 → 333.8/341.9 |                           — → 484.8 |

Private Xvfb/Openbox used the registered global shortcut. Private headless Sway used a compositor binding for the installed `junban-desktop --quick-capture`, a persistent synthetic keyboard, no Xwayland or physical input. Every cold activation used a fresh owner, a copy of the same 240-task persona, and an open Today page. Warm used a resident hidden capture; recreated used the same `--hidden` owner without a main window, destroying the capture webview on hide to model the idle-release boundary. The timing runs had no logging instrumentation. No shortcut on either display can take input away from the current foreground app before compositor focus changes.

The hidden-until-ready experiment waited for DOM `load`, synchronously mounted the real editor, verified `document.activeElement`, then focused the widget and presented the window. WebKit's native `Finished` signal alone was too early (empty root, `readyState=interactive`). The cold/recreated p95 exposure increases of **244–258 ms** exceed the 100 ms limit. At shortcut+150 ms the cold/recreated test key previously disappeared; with the candidate it reached the previous application. An immediate key accompanying the shortcut went to the previous app with both builds. Warm shortcuts were unchanged in behavior.

## Reproduction

The deterministic opt-in [`type_on_capture_focus`](../../../../../scripts/desktop-qa/lifecycle.py) types an entire draft on first window focus **before locating the input**, then checks its exact text. The ordinary lifecycle still gates autofocus, save, reopen and durable readback. To enable the known failing cold case in the existing isolated installed-package journey:

```sh
JUNBAN_QA_FIRST_FOCUS=1 bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 scripts/desktop-qa/linux.py lifecycle \
  --binary "$PREFIX/usr/bin/junban-desktop" --artifact "$DEB" --revision "$SOURCE_SHA" --output "$OUT/lifecycle.json"
```

The measurements reused NativePilot's package verifier, foreground-first sequence, `editor_text` oracle, timeout and percentile. Scratch receipts and per-activation JSON: `~/.cache/junban-overnight/QuickKeys/`. From there (with `H=~/.cache/junban-overnight/bin/junban-heavy`):

```sh
for d in x11 wayland; do
  JUNBAN_HEAVY_MEM=8G "$H" env TRACE_RUN=1 ./session.sh "$d" before 1
  for arm in before after; do
    JUNBAN_HEAVY_MEM=8G "$H" ./session.sh "$d" "$arm" 20
    JUNBAN_HEAVY_MEM=8G "$H" env BOUNDARY=1 ./session.sh "$d" "$arm" 1
    JUNBAN_HEAVY_MEM=8G "$H" env OFFSET_MS=150 ./session.sh "$d" "$arm" 1
  done
done
python3 reduce.py
```

Installed .deb SHA-256 (ordinary / destroy fixture): shipped `beaf5145b3a3c288e0840bace8b238e6ac99cfcaa6f84b4ff70c20cf001e23bb` / `06da84f79f27e7622965ae9a6617d412367f1592ae5d600dc65c14f538ed1020`; hidden-until-ready `ef841e8b151806244cb761c8cb2d4106748973d2c9855b4fe83df084fba0f7af` / `145f14aa66bf0264d429131e585b48c8738a0c916c68a1ad8ebb351678ba7562`. The rejected implementation is retained only in scratch as `hidden-until-ready.patch`.

The private Wayland secondary process took **60.5–62.7 ms** from executable launch to the single-instance D-Bus callback (five launches per build). This contributes to the warm shortcut interval but is unchanged between builds and precedes the measured post-focus failure. There is no corresponding secondary process in the X11 shortcut path. The newer-main-during-load diagnostic confirmed main retained focus on X11; Sway did not confirm reactivation, so it establishes no Wayland supersession guarantee. Independent review checked the four before/after result files and all fixed-offset probes and agreed with rejecting delayed presentation.

## Bounded static-input experiment

The second candidate shipped the labeled, autofocus `#capture-draft` in the parsed HTML. `hydrateRoot` adopted the static tree; the component checked the input's object identity and initialized its draft from the live value rather than replacing the field. No JavaScript keyboard buffer, injected events, native focus changes or delayed presentation. The native executable was byte-identical to the original; the updated production web assets were packaged into a `.deb`, installed and verified (`803ad18eddb2b6d06ce392ca8c90bd6fef7f26fd94250a83610e45ce599b18fa`). Command: `JUNBAN_HEAVY_MEM=8G "$H" bash static-trial.sh` (`pnpm build`, `pnpm check:release-graph`, private dpkg install, `session.sh {x11,wayland} static 20`).

| Cold first open | Lost, shipped → static input | Shortcut→focus p50/p95, ms |               Typeable p95 |
| --------------- | ---------------------------: | -------------------------: | -------------------------: |
| X11             |                20/20 → 20/20 |      62.5/78.0 → 60.8/82.8 | Not observed in either arm |
| Wayland         |                20/20 → 20/20 |      90.3/92.5 → 88.4/92.8 | Not observed in either arm |

Exposure changed by less than 5 ms at p95, but **no first key was rescued**. Earlier HTML parsing cannot receive keys delivered before navigation commits. Do not ship either experiment; `type_on_capture_focus` remains an explicit known-failing opt-in. No Windows or macOS runtime files change.
