# R1 passed on `aaba4a721f`

**Candidate:** `aaba4a721f2429fc21a2635af606c7be25768962`. **Legacy:** `5e2b2b5adc865f401843c5030285293c5fabccc5`. The CLI and MCP changed since the previous candidate. The restored workflows, complete hosted and private installed parity run, and installed-client checks all ran again and exited 0. No earlier user action or harness-only pass was counted as a new result.

## What changed for clients

The [installed client receipt](installed-clients.json) identifies the exact desktop, sibling host, CLI and MCP. Both full catalog digests matched the wire reference and remained unchanged after installing and enabling signed Pomodoro and executing its Reset command (the timer rendered `25:00`). A discovered MCP session offered 75 tools; a read-only credential offered exactly the same 26 names as `junban tools list --scope read`, without `create_task`. Plugin commands did not become agent tools.

The installed CLI edited an original task. The discovered MCP process read that UUID, listed six resources and exercised `plan-my-day`, `triage-inbox` and `weekly-review`. A separate official SDK 2.3.0 session read the same task and edited it. Revoking its scoped credential denied the next write with `authentication_required`; five stdout frames parsed as protocol messages. The MCP peers exited cleanly on EOF. Quitting the private installed owner released its lock and closed its listener.

## Screens and workflows

- [Hosted keyboard](hosted-keyboard.csv): 41 actions × six configurations = **246/246**. Six extra observations cover selected priority, short-window and persistent-history behavior. Light, Dark and Nord were selected in the product at 1440px and 390px. Forced colors and reduced motion were applied in the configurations shown. No horizontal overflow was observed.
- [Installed keyboard](installed-keyboard.csv): 44 actions × six configurations = **264/264**. Native Install immediately focused **Review permissions**. Enter and approval led to a working signed timer. Desktop windows were 1200px, or 800px when a requested 390px was clamped to the shipping minimum. Native OS high-contrast and animation settings are recorded separately from the Chromium emulation.
- [Package receipts](receipts.json): all 82 installed files matched `Junban_0.1.0_amd64.deb` (SHA-256 `fe4c4d2c4c8a2eea7bb89e8e86a4faa505c1b59fe0c81ebd6c07e7e9325e5e4b`). Independent nested-grip and article-padding drags persisted after Quit/reopen. Keyboard Move and two Quick Capture saves passed; actual metadata was read with the matched CLI. Both private display sessions exited 0 without `EPERM`.
- [Named cases](cases.csv): **325 passed, one skipped**. This includes 129 approved visual/axe/renderer checks, 34 focused browser workflows, five voice/network cases, 21 component checks, 13 owner/storage cases, 29 restored Chromium workflows, 46 restored Rust cases and 48 changed-client Rust checks. TypeScript typecheck passed. The skip is a dated README image, not a golden. A loopback chat reply verifies transport and persisted history, not vendor inference.
- [106-row inventory](inventory.csv) and [annotated ledger](../../rc-parity.md): each entry includes a legacy reference, current surface, named check or steps, expectation, observation, evidence SHA and disposition. Where a different release gate owns a check, no pass is inferred here.

## Remaining observations

At 320×240, an overdue nudge briefly overlapped the focused Restore label ([before](short-data-restore.png), [after expiry](short-data-after-nudge.png)). It did not move keyboard focus. Reserve short-window space for the toast or scroll the focused control clear. Impeccable again reported `ai-color-palette` at `src/ui/plugins/components/PluginBrowser.tsx:160,165`: use semantic theme colors for the two glyphs. These are nonblocking A3 items. Representative private captures: [390px forced-color Today](forced-colors-today.png), [installed Nord Calendar](1200-nord-calendar.png), [installed Dark About](800-dark-about.png).

Physical compositor shortcuts, login and suspend/resume notifications, real microphone, audible playback and screen-reader speech remain **pending owner session**. The [rerun instructions](../../../../../scripts/desktop-qa/parity/README.md) cover private hosted/installed screens and the changed CLI/MCP projection. R1 pass does not clear R2–R6 or authorize release.
