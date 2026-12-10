# Renderer validation

All scenarios use the release hosted server and production web assets, not a Vite server or a visual fixture. The base server SHA-256 was `8f39be4721eed527ec91c86a45a8c81b021e12a322a25ceb1efe50c2008fd1d3`, with the adjacent plugin host `2473a22ece71586e1b17063b78b2c1b451463caad366182bad03e742f24d7db4` and production `index.html` `5e3bf2ad25de744c7fe01378780cadb4d6afc5878e3edd5de38c150a90be4faa`. The browser input was the stopped heavy persona: 5,000 open / 20,000 completed tasks, 80 projects, 300 tags, 250 board cards. Its manifest SHA-256 was `0f014bb5065867d30966126c0e14ff4ff9d10057581108df21637e4e943d8d74`; the fixture verified the copied database SHA-256 `21bd7ebf1032bff25d6a3f6ee5ef6fd16509f805bf79ebc2d471eb24771141b0` before starting each owner. The small control used a fresh disposable profile, not a second heavy dataset.

## Reproduce

From the repository root with the release binaries and production assets in place:

```sh
pnpm test src/ui/components/SearchModal.test.tsx src/ui/ai/chat/ToolProposalCard.test.tsx src/ui/views/Board.keyboard.test.tsx
JUNBAN_PRODUCT_WEBKIT=1 pnpm test:e2e product-recovery.spec.ts --project=functional --project=product-webkit
# Use the same spec, not different expectations, for the generated workload:
JUNBAN_HEAVY_PERSONA="$personas/heavy" JUNBAN_PRODUCT_WEBKIT=1 pnpm test:e2e product-recovery.spec.ts --project=functional --project=product-webkit
```

On the overnight host these jobs used `junban-heavy`, a private scratch directory and an isolated Xvfb display. `check.sh` in the raw evidence runs the Playwright projects headed, with one worker and no retries. The pinned Desktop Safari device uses Meta even when the Playwright runner is on Linux. Separate evidence is necessary for WebKitGTK; passing a Chromium job does not establish that Safari/WebKit worked.

## Observations

- **Real renderer defect:** on `d5537aa487`, Clear retained the visible text `Unmatched invoice` on both Enter and Space; Enter on Retry never returned the expected task. Three regressions failed. The independent replan-card suite (including keyboard rejection for an incomplete destructive preview) passed. With the same search tests against an isolated checkout of renderer fix `557f268034d2fa66a9d829ab1452edf7f0f82bec`, all four Search tests passed, including returning focus to the textbox. No `src/` product files are changed in this branch.
- TypeScript (`tsc -b --pretty false`) passed; targeted oxlint and Prettier checks passed. Impeccable's static detector returned `[]` on the changed test/config paths; no styling changed. Browser axe assertions use the existing WCAG tags and serious/critical cutoff; no masks, snapshots or thresholds were updated.
- **Real board defect:** after cancelling a card drag, dropping unrelated text on another lane requested a move for the previously dragged card. The focused board suite failed 1/4 on the base and passed 4/4 on renderer fix `daf173f53d14d694adf50071db39ab945e26f884`. This component test isolates drag lifetimes; the real drag/Undo/persistence assertions below exercise native events in both engines.
- **Initial investigation:** Chromium passed 4/4 small and 3/4 heavy. The heavy two-tab test saw the original heading/local draft but no conflict prompt after clicking Save in tab two. Both initial WebKit runs failed **before navigation**, missing `libavif.so.16`. The private runner config then launched the exact installed GTK MiniBrowser with the host's extracted distro libraries; this was host setup, not a product skip.

## Release browser results, before the transport fix

| Journey                                                      | Chromium, small       | WebKitGTK, small      | Chromium, heavy  | WebKitGTK, heavy |
| ------------------------------------------------------------ | --------------------- | --------------------- | ---------------- | ---------------- |
| Conflicting edits, priority preservation and reload          | Pass without Pomodoro | Pass without Pomodoro | **Fail at Save** | **Fail at Save** |
| Keyboard capture → Undo → Redo → search/axe                  | Pass                  | Pass                  | Pass             | Pass             |
| Cross-lane drag → Undo → reload                              | Pass                  | Pass                  | Pass             | Pass             |
| Browser offline → current search → Retry → open correct task | Pass                  | Pass                  | Pass             | Pass             |

These are the `small2`/`heavy2` runs. **No heavy pass is claimed.** Both heavy traces show two same-origin tabs, each with HTTP 200 on the task, reminder-wake and plugin-contribution event streams. The writer's task PATCH had no send, wait, receive or HTTP status recorded before teardown. The writer did not report a successful save. This is consistent with the [HTTP/1.1 browser limit on SSE connections across tabs](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events#receiving_events_from_the_server), not evidence that the server rejected an applied edit. No timeout, feature flag or per-origin browser limit was changed to turn this green.

The permanent CI case enables signed reference Pomodoro even on small data. It checks the plugin's real controls, a third-party change visible in both editors, the writer's persisted save, conflict resolution and both fields after reload. It does **not** require a particular stream count or protocol. The transport owner verifies the correction, including the heavy two-engine rerun and multi-tab/reconnect behavior.

Raw receipts in `/home/xn3/.cache/junban-overnight/TestUi/`:

| File                              | SHA-256                                                            |
| --------------------------------- | ------------------------------------------------------------------ |
| `unit-base.log`                   | `706af3b1fedc1a004fe5872815261907e862a920fa1860780df2fc496e451439` |
| `unit-fixed.log`                  | `ae01a6eef79ea4fce206f947e4215ac4f795b685487802b669c0298107962617` |
| `board-base.log`                  | `95a1eed03d9c9f3fa0e5e964fbeaa87cbf04fd2488119366087dfdab6cc5a353` |
| `board-fixed.log`                 | `3d6a7e47518bdda7d3e93d815a1b9312c49ef7a7f210acfed3861d4c3c7b733e` |
| `heavy2.log`                      | `f84908f5803dfbfed13e0f5150bc422d202f344246217a17f1b808eaef986177` |
| `small2.log`                      | `61cd94daba3f255cd1cff2687bff79d329616a60dffe82656afeb338f38a03a3` |
| `red-two-tabs/functional.zip`     | `6b0cbad4d07ba1980f966f0ed57940f624d4539452b10048a2cfc85d1a2b0ecd` |
| `red-two-tabs/product-webkit.zip` | `5e6d06972474046c1563981e203345026818320ae98ca8cb766ab4f0571581c0` |

**Final standalone reproduction (`f44f3b8ce8`):** with signed Pomodoro on both small and heavy profiles, all four targeted engine/profile combinations were red on the unfixed release. Both small runs and heavy Chromium stalled earlier: the first tab's Start enabled, but the second tab's remained disabled. Heavy WebKitGTK reached the competing edit and never confirmed the writer's save. The unchanged one-tab Pomodoro cold-link/action journey passed with the shared setup helper (1/1 Chromium). The red test remains enabled.

SHA-256 of final traces under `results-{small,heavy}/product-recovery-resolving-29cf3-y-and-the-other-tab-s-title-{functional,product-webkit}/trace.zip`: small Chromium `2b8aebc8beaa771b4716654bd7a7710eb64eb30b35b8156303eb605efe14b7a4`, small WebKitGTK `251c57ec4b2934ce8759dd00e87f4365c63c403eb28c162c0c09dcef8d3aa30d`, heavy Chromium `dca38291d9e53f1360ffa650f92fb118526d35b88be41d3b8a7a61734f61e55c`, heavy WebKitGTK `b00412cff074c4b9636443e35c20c23649f46917c9708ffa22c386370605914a`.
