# Native desktop implementation evidence

This report distinguishes renderer tests, installed native interaction and operating-system observations. An emulated IPC response, an HTTP write, or a signed updater payload does not prove a native interaction, OS login, or publisher signature respectively. No release is authorized by this report.

## Owner, authority and recovery

The serial foundation `8f95fc0615` gave the server binary, desktop, and API-only fallback one library-owned lifetime. Twelve fallback-owner tests, three focused owner/presenter tests, a concurrent host writer test and six real process lifecycle tests passed. The release server returned normal and corrupt-database recovery health and entry pages, then removed discovery on SIGTERM. An isolated Xvfb/D-Bus debug shell showed its embedded failure page with no listener; pressing Quit exited and, in a separate run, repairing the profile and pressing Retry started the owner. This was not a packaged application or OS-login test.

Authority `0f770dedfd` exercised fallback-port/authority behavior, host-policy migration and write ordering, recovery and restore fences, CLI and MCP over the real owner, and revocation on existing streams. Post-restore correction `fc0e8e507c` allows the exact owned main document to reload into a restart-only page while keeping hosted workspace, capture and data APIs closed. The named server regression `recovery_desktop_restores` passed on the integrated owner.

## Reminders and renderer

After integrating `1ea9fc58cd`, the locked Linux server/storage filters `native_reminders::tests`, `hosted_owner::tests`, `tests::stream_authority` and `reminder_ops::tests` passed (5 + 7 + 8 + 7). The reminder slice also tested a controlled-clock durable crash after backend acceptance but before acknowledgement. These establish claim/settlement and shutdown behavior; they do not establish that a notification remained visible on an unlocked GNOME desktop or that a computer physically resumed.

Renderer `817def4da7` passed 157 focused Vitest cases and four Chromium scenarios. Those scenarios exercised capture before main, retry after a lost tag/task response with one resulting durable task, theme/focus, settings readback and rejection, backup bytes, restore and hosted isolation. Native IPC was emulated where needed: those results are not evidence for a physical file picker, clipboard, hotkey, microphone prompt, autostart or update. With the integrated server contracts, `pnpm build`, `pnpm check:release-graph` and the focused desktop UI, reminder delivery and voice controller tests also passed (23 tests). The optimized graph had two renderer entries and 50 JavaScript files including dynamic imports; the static production entry was 747,585 bytes.

The capture window keeps the existing theme and input placeholder and adds explicit Retry and Hide actions. Hosted settings distinguish effective, retained and startup hosts, report runtime state and login registration, and mask the token. The native warning is persistent instead of relying on a transient toast. No private reference screenshots are published.

## Optimized Linux build and independent headless budget

At clean combined source `efa079b948f6962e76c1ef1593da73ff82360e76`, `pnpm desktop build --bundles deb -- --locked` produced a 48,862,030-byte amd64 deb with SHA-256 `cb094175064985da218061a974f88d57e149a732276643067f005d5d093a7577`. The archive contains `usr/bin/junban-desktop` (55,346,168 bytes) and its executable sibling `junban-plugin-host` (16,406,672 bytes), both root:root, mode 0755. Archive inspection is not an installation test. This candidate includes the installation-trust and supervisor gates but predates the GTK download correction.

The [five-sample headless report](phase-8-hosted-memory.json) (`dc84bbffb15ad4f5c162b59ce4d6ac9421067c474ea9c47026116938aa42ea48`) measured the optimized `junban-server` at the same source using `scripts/bench-hosted-server.py`. Median warm cgroup memory was 9.3008 MiB, maximum warm 11.5430 MiB, and maximum peak 11.6133 MiB. The independent 24/32 MiB gates passed. These are single-owner **hosted** cgroup results, not desktop RAM.

The complete frontend gate (`pnpm check`) passed: 690 tests in 136 files, both release-graph entries, generated contract comparison, runtime boundary, local voice assets, previous visual baselines, and plugin artifact verification. `cargo tree --offline --locked -p junban-desktop -e normal` included neither Wasmtime nor `junban-plugin-host`. The desktop and headless owners both construct the same AI supervisor; `startup_allocates_no_provider_client_or_runtime` and two dormant-plugin tests passed. Those tests check initial provider construction and plugin admission; they are not process-memory measurements.

## Installed trust and native WebKit behavior

The [Linux trust probe](phase-8-linux-install-trust.json) installed the corrected `a5d63521e1cd1752685b580f7e91a67004c76bbc` amd64 deb (SHA-256 `de1e6a1c61d88dcf3529a6746fb34c5e537ce35bd4a9d88f8433d0b13878a1af`) with `dpkg --root` under the current UID, using system libraries. It did not modify `/usr`. No plugin host ran while idle. Enabling the signed Pomodoro plugin started the installed sibling and returned its `25:00` contribution. Making the sibling directory group-writable prevented a replacement child on live re-enable and on reopening the profile. Setting the sibling to 0655 (no execute permission for its effective owner, despite other execute bits) also admitted no child. A task could still be created, read and exported. Restoring 0755 let the plugin run again without losing its desired state, package identity, grants or failure count. The probe verified the API and process state, not visible warning text.

A separate installed UI run on the **same deb** observed the weak-installation warning in both the workspace and Extensions, created a task and exported it without replacing an existing file. There was no plugin host at the process checkpoint, and Quit exited the owner.

The native Linux WebKit driver, on a debug binary and test page rather than an installed production renderer, saved a complete backup to `junban (1).junban-backup` without changing the existing file, restored those bytes, saw old discovery disappear, and used the visible Retry control after an induced restart failure. It observed a fresh visible main window, read back the restored task and quit via the tray. On a separate unlocked GNOME Shell 50.1 Wayland virtual monitor, the real notification daemon accepted foreground and tray reminders; AT-SPI observed each matching visible banner after backend acknowledgement. These were not witnessed OS login, physical microphone input, or installed-package GNOME observations.

## Scope of native claims

The package targets are Linux x64 deb, macOS Intel and ARM64 DMG, and Windows x64 and ARM64 per-user NSIS. Target names alone do not constitute evidence of install, trust, launch, update, restart, or display. No missing native evidence has been waived. Signed-update test keys are not production keys; no Developer ID, notarization or Authenticode signature is claimed.
