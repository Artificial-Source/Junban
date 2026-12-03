# Release candidate rehearsal

**Frozen product:** `aaba4a721f2429fc21a2635af606c7be25768962`, stacked on `wave-4-product` at `788d58c4a0770e5996fb2b5311ccf58c4fe730cd`. The [Linux build receipt](rc-packaging/aaba4a721f/linux-local-inputs.json) identifies the production and QA manifests separately, Debian package, installed desktop and plugin host, CLI, MCP, hosted server and scale seeder. The local rehearsal uses the production assets, isolated profiles and an owner-only install prefix on Ubuntu 26.04.1 x86-64 with WebKitGTK 2.52.6. Installer SHA-256: `fe4c4d2c4c8a2eea7bb89e8e86a4faa505c1b59fe0c81ebd6c07e7e9325e5e4b`.

**[Stacked PR #38](https://github.com/Artificial-Source/Junban/pull/38)** is a review request with one named performance exception, not an all-green R4 gate or authorization to release.

## Why the candidate was frozen again

The [builder diagnostics](rc-performance/0562655743-builder/README.md) retain both the raw and durable-state measurements, the separate memory attribution and unchanged wire hashes. The fix branch's maximum of 13.4766 MiB warm in its raw run does not replace the integrated measurement.

[Earlier hardening runs](rc-hardening/19095e143b/README.md) found lost keyboard focus after plugin installation in WebKitGTK, and a disappearing manual support report on resize. Both were repaired and exercised. The [previous performance run](rc-performance/19095e143b/README.md) then found that all three local-owner MCP samples exceeded the absolute 24 MiB settled ceiling (maximum 27.1445 MiB). CLI and MCP were retaining separate resolved response schemas for tools with the same output. The [fix](https://github.com/Artificial-Source/Junban/commit/aaba4a721f2429fc21a2635af606c7be25768962) shares identical immutable schemas without merging different response modes or wrappers; its regression checks two distinct mutations. The historical failed measurement and results from the fix developer’s separate build are not observations on this candidate.

## Restored production workflows

On the frozen source, the [29 production Chromium workflows](rc-hardening/aaba4a721f/restored-workflows.json) passed with no retries, skips or unexpected results. [All 46 named Rust checks](rc-hardening/aaba4a721f/rust-parity-cases.txt) passed, including offline provider and speech authorization, quick entry and owner-side preferences/planning. The guarded driver also passed TypeScript checking. These checks do not claim physical consent, audio or live vendor calls.

The private hosted and installed parity runs checked 246 Chromium and 264 WebKitGTK layout/keyboard cells. The installed grip and card drags persisted across Quit/reopen; Quick Capture and teardown passed. There were 129 approved visual, axe and renderer passes and one intentionally skipped README capture, not a failed or replaced baseline. Separately, the matched installed CLI and MCP agreed on 26 read-only tools; the 75-tool digest stayed stable through a signed Pomodoro invocation. All three prompts, same-task access, revocation and final cleanup passed with the official SDK 2.3.0. Forty-eight additional named Rust checks passed. See the [candidate parity ledger](rc-parity.md) for row-level scope.

## Shared workspace, recovery and security

**R2:** The four [17-revision corpus runs](rc-conformance/aaba4a721f/corpus.json) agreed on digest `f953840d00548712f92c4f817ea993317b80577157fc1a33d0a03b8b338e846f`. In the [installed workspace](rc-conformance/aaba4a721f/installed-shared-workspace.json), Chromium created a task at revision 1, installed CLI edited it at 2, replay stayed at 2, and persistent MCP edited it at 3. Revocation denied the next write; MCP stdout contained five protocol frames. Installed GTK completed the same task at 4; both the still-open browser and the restarted one saw completion at 4. Both Quits released the listener and owner lock.

**R3:** In [two disposable profiles](rc-hardening/aaba4a721f/owner-recovery.json), owner death preserved eight acknowledged writes; the unacknowledged ninth was absent on reclaim, then replayed exactly once. MCP reconnected and subsequently failed closed on revocation. Stale import and truncated restore preserved the destination. Valid restore recovered all nine original IDs at revision 9 with a new epoch. Eight iterations took 8.63 ms; server RSS went from 22,604 to 23,560 KiB; open file descriptors stayed at 17. There was no surviving supervised process. This was a bounded crash/reclaim sample, not a long endurance trial.

The [installed X11 lifecycle](rc-hardening/aaba4a721f/linux-lifecycle.json) separately exercised tray close, Quit, registered hidden launch, capture, export, picker restore and visible restart. Executing a registered entry is not an OS login. [Seven server and three storage tests](rc-hardening/aaba4a721f/rust-hardening-cases.txt) covered scoped revocation, exact hosts, redaction, dormant plugins/AI and restore failure paths. Only digests of the private lifecycle captures are public.

## Performance gate: held on this freeze

The [frozen performance evidence](rc-performance/aaba4a721f/README.md) distinguishes a corrected absolute MCP budget from a still-failing relative owner budget. Across the raw and separate disposition runs, local-owner MCP maxima were 12.9922/13.5625 and 13.3477/13.8203 MiB warm/peak, below the 24/32 MiB limits. The independent hosted and seeded workloads passed. Five installed private-GPU launches had median settled process-tree PSS of 238.309 MB (237.603–239.212); this is not physical-session evidence.

The raw read-only CLI workload raised owner memory from 7.5938 to 8.9531 MiB: **+1.3593 MiB, over the 1.1391 MiB limit**, without changing SQLite or WAL bytes. File memory was unchanged. A separate write sample also exceeded its relative limit (+1.4179 MiB). The disposition run passed the CLI row (+0.7188 MiB) and attributed both of its write outliers to durable state, with two flat idle controls. Its `accepted: true` describes **that run only**. It cannot explain or waive the read-only outlier in the first run under the [frozen rule](../../../docs/performance.md). R4 is held on this evidence; R6 and publication do not follow from passing absolute ceilings.

The [attribution controls](rc-performance/aaba4a721f/owner-attribution/README.md) found no continuing anonymous growth beyond 4 KiB in the next 40 reads. The original residual was 1.0898 MiB; on separate units, unused per-CPU cgroup charges changed without equivalent mapped-page changes. Phase 5 showed the same kind of read-only raw failure. **Measurement artifact suspected; changing the protocol is the owner's decision.** No runtime fix, altered metric, repeated-until-green sample or waiver was used. R6 and a review request were separately authorized with this exception open before release.

## Package rehearsal

The [local R6 inspection](rc-packaging/aaba4a721f/linux-local-inspection.json) passed the production release-graph check, matched all 75 fresh assets and both ELF machine types/digests in the exact frozen deb, and passed seven provenance fixtures. This was an expanded-package inspection, not another installation. The [private installed witness](rc-screens/aaba4a721f/receipts.json) separately matched the 82 dpkg payload files.

## Findings reserved for the audit

- The [first recovery attempt](rc-hardening/19095e143b/owner-recovery-first-run.json) found that a single unindented blank line between tasks invalidates a marked Markdown export. No data loss was observed. The corrected stale-fingerprint fixture edits valid Markdown; it does **not** fix import. Audit A2 must accept inter-task blank lines, keep rejecting malformed content, and repeat the import and recovery transfer rows.
- In the [320×240 Data screen](rc-screens/19095e143b/README.md), the overdue toast temporarily covered part of the focused Restore a backup label. Audit A3 must keep that label visible without hiding the toast.
- Two glyph colors in `src/ui/plugins/components/PluginBrowser.tsx` (lines 160 and 165 at freeze) bypass the semantic theme tokens. Audit A3 owns the correction.

## Platform and release limits

Private Chromium, X11 and GPU Wayland observations are not observations from an unlocked physical seat. The [target-by-target list](../execplan.md#phase-8--thin-tauri-desktop-and-native-lifecycle) remains binding: Linux physical login, display/RAM and microphone; both Macs’ real login, shortcut, reminders, picker restore and microphone; and both Windows targets’ login, shortcut/notification delivery, physical window controls, microphone and private file-picker restore. Heard audio and screen-reader speech are not inferred. No owner exception is recorded. Do not unlock the seat. An RC review branch is not Phase 8/9 closure, a publisher signature or permission to release. No merge to a base branch, installer publication, production key, tag or release.
