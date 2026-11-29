# Native desktop implementation evidence

This report distinguishes renderer tests, installed native interaction and operating-system observations. An emulated IPC response, an HTTP write, or a signed updater payload does not prove a native interaction, OS login, or publisher signature respectively. No release is authorized by this report.

## Owner, authority and recovery

The serial foundation `8f95fc0615` gave the server binary, desktop, and API-only fallback one library-owned lifetime. Twelve fallback-owner tests, three focused owner/presenter tests, a concurrent host writer test and six real process lifecycle tests passed. The release server returned normal and corrupt-database recovery health and entry pages, then removed discovery on SIGTERM. An isolated Xvfb/D-Bus debug shell showed its embedded failure page with no listener; pressing Quit exited and, in a separate run, repairing the profile and pressing Retry started the owner. This was not a packaged application or OS-login test.

Authority `0f770dedfd` exercised fallback-port/authority behavior, host-policy migration and write ordering, recovery and restore fences, CLI and MCP over the real owner, and revocation on existing streams. Post-restore correction `fc0e8e507c` allows the exact owned main document to reload into a restart-only page while keeping hosted workspace, capture and data APIs closed. The named server regression `recovery_desktop_restores` passed on the integrated owner.

## Reminders and renderer

After integrating `1ea9fc58cd`, the locked Linux server/storage filters `native_reminders::tests`, `hosted_owner::tests`, `tests::stream_authority` and `reminder_ops::tests` passed (5 + 7 + 8 + 7). The reminder slice also tested a controlled-clock durable crash after backend acceptance but before acknowledgement. These establish claim/settlement and shutdown behavior; they do not establish that a notification remained visible on an unlocked GNOME desktop or that a computer physically resumed.

Renderer `817def4da7` passed 157 focused Vitest cases and four Chromium scenarios. Those scenarios exercised capture before main, retry after a lost tag/task response with one resulting durable task, theme/focus, settings readback and rejection, backup bytes, restore and hosted isolation. Native IPC was emulated where needed: those results are not evidence for a physical file picker, clipboard, hotkey, microphone prompt, autostart or update. With the integrated server contracts, `pnpm build`, `pnpm check:release-graph` and the focused desktop UI, reminder delivery and voice controller tests also passed (23 tests). The optimized graph had two renderer entries and 50 JavaScript files including dynamic imports; the static production entry was 747,585 bytes.

The capture window keeps the existing theme and input placeholder and adds explicit Retry and Hide actions. Hosted settings distinguish effective, retained and startup hosts, report runtime state and login registration, and mask the token. The native warning is persistent instead of relying on a transient toast. No private reference screenshots are published.

## Scope of native claims

The package targets are Linux x64 deb, macOS Intel and ARM64 DMG, and Windows x64 and ARM64 per-user NSIS. Target names alone do not constitute evidence of install, trust, launch, update, restart, or display. No missing native evidence has been waived. Signed-update test keys are not production keys; no Developer ID, notarization or Authenticode signature is claimed.
