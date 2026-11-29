# Installed desktop probes

Use a release installer built from fresh assets after the release-graph gate. These are out-of-process probes, never shipped as resources. Never use your own profile. On the overnight workstation prefix every build, installation, launch or measurement with `/home/xn3/.cache/junban-overnight/bin/junban-heavy` (set `JUNBAN_HEAVY_MEM=8G` before it for measurement). The harness itself does not acquire that lock, so CI and an already-locked pipeline can call it without deadlocking.

On Debian/Ubuntu install `xvfb xauth xdotool openbox dbus-x11 at-spi2-core python3-gi gir1.2-atspi-2.0 python3-dbus dunst imagemagick`, the installer and its declared dependencies. For an isolated prefix rather than a system-wide install, use a disposable dpkg root retaining the complete relative layout, database and scripts; do not just extract or run a Cargo binary. The probe checks the package database and compares installed file contents with the actual deb. Run outside builds in a quiet graphical environment:

```sh
bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 scripts/desktop-qa/linux.py lifecycle \
  --binary /usr/bin/junban-desktop --artifact /absolute/Junban.deb --revision "$SOURCE_SHA" --output /absolute/results/lifecycle.json
bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 scripts/desktop-qa/linux.py measure \
  --binary /usr/bin/junban-desktop --artifact /absolute/Junban.deb --revision "$SOURCE_SHA" --output /absolute/results/memory.json
```

For an unprivileged same-host install, `bash scripts/desktop-qa/install-prefix.sh /absolute/Junban.deb /private/new/root` checks host dependencies then uses a separate dpkg database. Include `/usr/sbin` in `PATH` for dpkg. Pass `/private/new/root/usr/bin/junban-desktop` to the probe. Do not weaken shared system directories or execute package scripts outside their dpkg root.

`weak-placement` takes the same arguments as `lifecycle`; run it only in an isolated, deliberately weakened installation where the installed plugin host has group/other write permission. It does not modify the install itself. It checks the workspace and Extensions warnings, task creation, exported JSON and host absence at the checkpoint; separately pre-enable a plugin to prove denial of an actual launch (package/trust coverage).

`wayland` uses the same isolated session wrapper but starts a headless GNOME compositor and requires `gnome-shell` with virtual monitor support. It requires a real Wayland socket with no X11 fallback, observes capture before main and the disabled global shortcut control. It is not evidence of a physical login or an unlocked user's banner.

The X11 wrapper creates private HOME, XDG paths, Xvfb, Openbox, a11y bus and session bus. The status-notifier client activates the **exported native menu**; it is not a screenshot or observation of a real panel. The XDG login test reads and executes the OS-registered command rather than simulating a user login. No HTTP request stands in for a keyboard, picker, native download or renderer observation. Screenshots contain synthetic tasks and only the product window; immutable reference images are not rewritten or uploaded. Do not publish complete backup files or personal profiles.

The performance probe creates one fixed task through the installed UI, Quits, and copies only the closed seed profile for each of five process launches. Observe the main window **and** the accessibility control for that task; measure from immediately before exec-spawn using monotonic time. Input is validated by actually adding a second task and reading its committed row. Record PSS at first observation and after ten seconds of settlement. The product supervisor is a child subreaper exclusive to that launch; its own memory and the driver/display/DBus processes are excluded, but every product descendant (including WebKit helpers adopted after reparenting) is included. Missing smaps is a failure, never zero or Rust-only RSS. OS file pages remain warm; WebKit cache is fresh per run. `0` = completed, `2` = measured median above 150,000,000 bytes, other nonzero = incomplete/failed. This is **not** the independent five-sample `scripts/bench-hosted-server.py` protocol.

The physical-seat gate is the same command with `seat-session.sh` in place of `x11-session.sh`. Run only on a consenting user's real Hyprland seat. It uses the real display/GPU/audio, a private HOME, profile and session bus, and targets only the installed process's Wayland window. It never captures the seat, clipboard or other window contents. Geometry and output scale are recorded, not assumed. Xvfb figures are CI diagnostics, not the physical-seat gate.

`calibrate` records only one launch with no budget verdict. For the GPU-less isolation comparison, use the *same deb* in two fresh X11 sessions, once normally and once with `--diagnostic-no-compositing`. That switch requests `WEBKIT_DISABLE_COMPOSITING_MODE=1` only for the diagnostic; it does not change the application or assert the backend honored the request. `blank.py --output /absolute/reference.json` inside X11 runs a separate 1200×800 Python/GTK + system WebKit static reference, not Junban, and accepts the same diagnostic switch. Do not mix reference/diagnostic samples into a median. Family-level `/proc/*/smaps` PSS is rounded per VMA; authoritative totals use `smaps_rollup`. Generic anonymous pages are not labeled JS heap. Private/Shared Clean/Dirty are residency counters, not extra bytes to add to PSS; VRAM and system-wide compositor/audio are not PSS.

On macOS/Windows package jobs, while a synthetic task is actually present on the initial screen, run `python scripts/desktop-qa/native-observe.py --pid PID --binary ABS_INSTALLED_EXE --artifact INSTALLER --revision SHA --task-title TITLE --output native.json`. This checks process identity and reads the actual native accessibility tree (AX / WebView2 UIA); it neither types into macOS nor requests TCC permission. Exit 3 with an `absent` record means no witness; do not convert to a readiness pass.

Use `python3 scripts/desktop-qa/matrix.py --record TARGET=report.json ... --output native-matrix.json` to generate a five-target coverage index. Missing targets and manual checks remain absent. Rows with different installer hashes are deliberately not combined.

## Separate human/native witnesses

Record target, installer and binary SHA-256, OS/WebView, mechanism, observation, and any failed step. A workflow invocation, HTTP receipt or screenshot of settings alone is not one of these witnesses:

- On **unlocked GNOME Shell**, enable the native channel and create a due reminder for a synthetic task; test both foreground and close-to-tray. Record Shell version, DND state, monotonic delivery and later timestamps and screenshots of the same banner remaining on screen after submission returns (before its finite expiration). With DND blocking presentation, record that limitation, not success. Do not expose other notifications or user identifiers. An Xvfb daemon, nested compositor or unit test is a stand-in.
- On native Wayland, verify Keyboard settings explain the unavailable global shortcut, bind/run the installed `--quick-capture` command, and submit before opening main. On an actual login, observe lack of visible main, then recover through the tray/Dock and Quit.
- On systems with real mic and OS consent, use Settings → Voice, grant/deny/cancel, then create a text task. Record which prompts appeared and which input worked, without capturing audio. A denied synthetic session never establishes successful device access.
- Compare synthetic light/dark main, capture and Hosted screenshots against the pinned archive **locally**, record specific differences, focus and errors. Never upload private screenshots. Capture is not proof of visual parity.

Focused harness checks: `PYTHONDONTWRITEBYTECODE=1 /usr/bin/python3 -m unittest discover -s tests/desktop -v`.
