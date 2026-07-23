# Unified Desktop Storage and Hosted Access Dogfood

Date: 2026-07-23  
Host: Linux 7.0.0-28-generic x86_64  
Runtime: Node 22.22.0, pnpm 10.29.1, Rust/Cargo 1.93.0, Tailscale 1.98.8  
Scope: packaged Tauri desktop, server-owned AppData SQLite cutover, hosted-access Settings, OS-login setting, and real Tailnet browser access

## Verdict

**Passed on Linux x64 after two integration/review defects were fixed.**

The packaged desktop and Tailnet browser used one running Node/Hono sidecar and one active AppData SQLite database. A task created through the desktop API appeared in the remote browser, and a task created in the remote browser appeared in the packaged desktop after reload. Hosted access stayed active when the main window was closed to the tray, stopped admitting the configured Tailnet host when disabled, and recovered after re-enable. Token rotation invalidated the old token immediately, preserved the new token across sidecar restart, and the remote Settings recovery accepted the replacement token without rerunning onboarding.

The independent **Launch Junban at login** control wrote the isolated Linux autostart registration with exact `--hidden` arguments. The test did not alter the user's installed Junban profile, repository development data, or production AppData.

## Native packaged flow

- Built the production frontend, target-native Node 22/ABI 127 desktop server, Rust release binary, and Linux DEB.
- Verified the staged artifact manifest and the final DEB's nested desktop-server resource.
- Launched the release Tauri binary against private isolated XDG data/config/cache roots.
- Confirmed `/api/health` and authenticated `/api/tasks` through the sidecar on `127.0.0.1:4822`.
- Confirmed the active database was the server-owned logical path `AppData/ASF Junban/server/junban.db`.
- Confirmed close-to-tray preserved both the app process and hosted endpoint; explicit process termination drained the sidecar and closed the listener.
- Confirmed a concurrent `pnpm share:host:start` attempt failed closed while the packaged process owned the AppData database.

## Legacy desktop cutover

A real historical sql.js image was generated through the browser migration path and placed in an isolated legacy AppData namespace before native launch. Packaged startup:

- preserved the seeded task and exact complete-backup inventory,
- published the server-owned SQLite database,
- retained a pre-cutover backup,
- published the cutover authority marker, and
- shut down cleanly.

Evidence: `native/cutover-result.txt` and `native/cutover-files.txt`.

## Hosted access and Tailnet

Using the packaged Settings UI:

1. Entered the exact MagicDNS hostname and enabled **Hosted web access**.
2. Ran the displayed operator-owned `tailscale serve --bg http://127.0.0.1:4822` command.
3. Connected from a fresh agent-browser session through Tailscale Serve.
4. Supplied the masked full-admin token through Server Connection.
5. Verified cross-client task visibility in both directions.
6. Closed the desktop window and verified the remote browser remained usable while Junban stayed in the tray.
7. Rotated the token and verified old-token HTTP 401, new-token HTTP 200, sidecar PID replacement, and persistent new authority.
8. Disabled hosted access and verified the Tailnet route no longer admitted the configured host; re-enabled and verified HTTP 200 recovery.
9. Stopped the app and reset the temporary Tailscale Serve configuration during cleanup.

Screenshots in `tailnet/` show the remote initial state, connected state, both cross-client tasks, Server Connection recovery, and token-rotation recovery. No bearer token is retained in evidence.

## Finding ledger

### NATIVE-001 — Packaged sidecar readiness probe used the wrong health route

- Severity: high for packaged startup
- Reproduction: the sidecar emitted ready, but Rust probed `/health`; Junban's canonical route is `/api/health`, so packaged startup exhausted its retry budget and exited.
- Fix: `src-tauri/src/desktop_sidecar.rs` now probes `/api/health`; `tests/config/tauri-hardening.test.ts` asserts the canonical route; changelog wording was corrected.
- Retest: packaged launch, migration, tray lifetime, hosted toggle, token rotation, Tailnet access, DEB build, and manifest verification passed.
- Status: **fixed**

### UDS-ARC-001 — Recovery shell could strand explicit Quit

- Severity: medium
- Reproduction: packaged runtime admission failure rendered the recovery shell before the ordinary application path installed its native shutdown listener. Tray Quit could therefore wait indefinitely for renderer acknowledgment.
- Fix: Rust now records positive main-renderer shutdown readiness and uses a native sidecar-stop fallback before readiness. The renderer retains its listener across an ambiguous readiness response, blocks packaged runtime/application admission, and Recovery Retry positively reconfirms readiness before retrying storage—without adding another listener or importing direct services/sql.js.
- Retest: the composed ambiguous-readiness recovery test, native fallback policy tests, packaged-runtime tests, the full 4,694-test check, 36 clean Playwright smoke/accessibility scenarios, a production Tauri DEB rebuild, exact bundle verification, and an extracted-DEB startup/authenticated-health/shutdown pass succeeded.
- Status: **fixed**

No other material finding remained after the final architecture finding was remediated and revalidated.

## Automated validation

- Final `pnpm check`: 378 files passed; 4,694 tests passed; 5 skipped.
- `pnpm test:coverage` before the four final recovery-lifecycle tests were added: 4,690 passing tests; 77.42% statements, 68.04% branches, 78.11% functions, 79.61% lines.
- `pnpm test:e2e:smoke`: 36/36 passed, including 20 accessibility scenarios.
- `pnpm build`, desktop-server build/preparation/verification, staged smoke, packaged-runtime tests, and unified desktop-runtime acceptance passed.
- `cargo fmt --check`, `cargo check`, `cargo clippy -- -D warnings`, and `cargo test --all-targets`: passed (30 Rust tests).
- `pnpm tauri:build --bundles deb`: passed.
- Final DEB resource verification and extracted-DEB startup/authenticated-health/shutdown: passed.
- `pnpm rust:audit`: 0 vulnerabilities; 17 policy-reviewed warnings, policy expiry 2026-10-12.
- `pnpm audit --prod` and full `pnpm audit`: one known moderate advisory remains in the MCP SDK's unused Hono static-file dependency; Junban's MCP server is stdio-only and does not import or expose that handler.

## External matrix status

Linux x64 is the only native target executable on this host. The repository includes target-native GitHub release rows for Linux x64, macOS Intel, macOS ARM64, Windows x64, and Windows ARM64 preview. Their native Node/addon staging, packaged startup, autostart, bundle verification, and installer behavior remain externally verifiable only after a pushed commit triggers the GitHub matrix; this local report does not claim those remote rows ran.

## Cleanup

The agent-browser session was closed, the packaged app and sidecar were stopped, port 4822 was closed, the temporary Tailscale Serve mapping was reset, and isolated XDG/runtime roots were removed. Production and development databases were not touched.
