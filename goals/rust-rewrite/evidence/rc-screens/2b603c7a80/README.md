# Required R1 passed on `2b603c7a80`; late nudge remains LOW OPEN

**Tested source:** `2b603c7a80f48ad9b3985ce9b253ff171540231f`. **Linux installer:** `Junban_0.1.0_amd64.deb`, SHA-256 `1fd8f36a4658a318842f6107b91ff4c619152e95ebfbef6f763324e4605ceced`. This archive reports RcLand’s run on that source, not the builder’s trial or results from the [superseded `f1f1f5e4b7` run](../f1f1f5e4b7/README.md).

## Previously unexecuted checks

At 1440×900 the tests selected each launcher in the Today main region rather than accidentally matching the sidebar as well. The test report records two independent passes per dialog:

- **Plan My Day:** name/focus/shell isolation/keyboard controls passed at `axe.spec.ts:427`; the open-dialog axe scan passed at `:485`.
- **End of Day:** the dialog behavior passed at `:442`; the open-dialog axe scan passed at `:495`.
- **Weekly Review:** the dialog behavior passed at `:455`; the open-dialog axe scan passed at `:503`.

None of the three scans reported a serious or critical violation.

The separate **Provider** keyboard journey also passed. Once the Dark theme was active, Tab reached Provider in Settings → AI; ArrowDown and Enter selected the **OpenAI** draft and exposed its capabilities. The recorded configuration was 1440×900, forced colors and reduced motion. No credential or live provider call is claimed. See the [seven affected results](affected-checks.json) and [Provider viewport](provider-priority.png).

All 125 approved visual/axe cases and four additional renderer checks passed. One dated README capture was intentionally skipped; it was not a golden or a pass.

## Joined workflow coverage

The [named results](cases.csv) contain **296 passes, no failures and one intentional skip**. These include all [38 restored browser workflows](restored-workflows.json) and [56 restored Rust cases](rust-parity-cases.txt). The cold command palette, saved Inbox bindings, initial project shortcut, and real Tab to Restore with the nudge already visible all passed. The [hosted keyboard CSV](hosted-keyboard.csv) records 246 primary screen/theme combinations plus six supplemental observations. Earlier standalone Rust/CLI suites, repair components and the three-entry literal native capture were not rerun by this protocol.

All [264 installed screen/theme combinations](installed-keyboard.csv) completed. The native 390px requests clamped to 800px; the hosted 390px observations were actual 390px viewports. Install passively focused Review permissions before Enter, and changing the timeline from five to three days showed the same first three dates in every native configuration. Both Board drags survived Quit/reopen; keyboard Move and the two timed Quick Capture saves passed with clean private-session teardown. All 82 installed payload files matched.

The native link probe copied a credential-free root fragment to the private clipboard and followed it from another task to the original. The [installed client receipt](installed-clients.json) records 26 matching read-only CLI/MCP names, an unchanged 75-tool MCP list through signed timer activation, and a denied write after credential revocation in the official SDK. The [stage receipts](receipts.json) record exit 0 for the joined runner, installed-catalog and native-link probes. The required-pass marker matched the complete source SHA.

## LOW OPEN: late nudge after Restore already has focus

At 320×240, with forced colors and reduced motion, the [already-mounted nudge](keyboard-toast-mounted.png) left the Restore label visible and its center hit-testable. In the [delayed real-response case](keyboard-delayed-real-nudge.png), Restore received focus at 127.4 ms and the nudge arrived at 492.5 ms. The button occupied y=132–176, while the reduced scrollport ended at y=144. At both 950 ms and 2.1 s the button still had focus, but its label center did not hit the button. Geometry exited 1 only for this ordering; it is the acknowledged **LOW OPEN**, not an unexpected gate failure. See the [three timing traces](short-focus.json).

The [106-row inventory](inventory.csv) records what was and was not observed on this source. Physical shortcuts, login, suspend notifications, microphone, audible playback and screen-reader speech remain **pending owner session**. This verdict covers R1 only.
