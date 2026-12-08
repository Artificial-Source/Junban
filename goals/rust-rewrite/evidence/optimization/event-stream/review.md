# Hosted event transport: design review

The original same-origin Chromium and WebKitGTK traces each contain six HTTP-200 SSE requests (two each for tasks, reminders and Pomodoro), and one task PATCH with no send time or response before teardown. The traces do not establish what the server received. The acceptance check is a visible save, persisted fields and convergence in the other editor, not a count of fetch calls.

On the unfixed release the final signed-Pomodoro reproduction (`f44f3b8ce8`) failed on all four small/heavy × Chromium/WebKitGTK combinations. The second tab's Start control never enabled on three; heavy WebKitGTK got far enough to stall on Save. A one-tab Pomodoro control passed. See TestUi's four trace hashes in `c13f3b3a69:goals/rust-rewrite/evidence/optimization/tests-ui/runs.md`.

**Connection budget.** `routes::events`, `routes_reminders::reminder_events` and `routes::plugin_contribution_events` were the renderer's three passive subscriptions. The standalone feeds retain their original authorization; the updated renderer no longer opens them. `ai_chat::AiSse` remains an independent, cancelable user-initiated response on each active chat (`MAX_ACTIVE_AI_RUNS = 4`). `routes::serve_static_asset` and `routes::staged_download` stream finite files; hosted transfers also have a one-staged-artifact limit. Cloud speech has separate admission (`MAX_ACTIVE_CLOUD_SPEECH = 4`) but returns a bounded finite payload from a time-limited provider request, not a passive subscription. Ordinary requests, transfers and AI setup can still transiently queue. The invariant is **passive indefinite occupancy does not grow with tab count**, not zero queueing on a busy or stalled network.

## Transport choice

| Candidate                                                      | Decision                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One multiplexed SSE per tab                                    | Rejected: it only moves the HTTP/1 limit to more tabs.                                                                                                                                                                                                                                                                                 |
| SharedWorker (or elected tab) distributes authenticated frames | Worker availability varies by port/version; even when available, independently scoped tabs need isolated authority, checkpoints and lag recovery. Keeping one stream _per bearer_ reintroduces the problem.                                                                                                                            |
| One WebSocket per tab                                          | HTTP upgrades do not need to occupy the ordinary HTTP request pool indefinitely, but require upgrade support, new server dependencies, admission and a new browser authentication handshake. The server cannot give an unbounded number of tabs their own long-lived connection.                                                       |
| Terminate HTTP/2 in front of Junban                            | Useful in deployments that negotiate it, not a fix for the shipped direct HTTP/1 loopback server or a desktop webview. Tailscale Serve proxies to a local backend; requiring a particular frontend ALPN or an upgrade-capable intermediary would make correctness depend on deployment.                                                |
| All tabs poll                                                  | Correct with finite authenticated reads, but a single idle tab would repeatedly wake the server and lose immediate push.                                                                                                                                                                                                               |
| **One origin-wide live-reader lock plus finite reads**         | One tab follows the existing three event sources in one authenticated response. Other tabs do not need any message or authority from the lock holder. They use their own bounded, authorized pages and try the nonblocking lock again. No locks, including insecure embedding contexts, means no indefinitely open workspace response. |

Safari reintroduced SharedWorker in [Safari 16](https://webkit.org/blog/13152/webkit-features-in-safari-16-0/#shared-workers). Upstream [WebKit preferences](https://github.com/WebKit/WebKit/blob/main/Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml) enable it for modern WebKit but not by default for every embedding; a Safari version is not a WebKitGTK runtime probe. The same preferences disable Web Locks in lockdown mode. Neither API is a prerequisite for receiving updates here.

For Tailnet hosting, [Serve's reverse proxy](https://github.com/tailscale/tailscale/blob/v1.102.2/ipn/ipnlocal/serve.go#L951-L987) preserves the incoming Host for a normal TCP target. Go's [HTTP reverse proxy](https://github.com/golang/go/blob/go1.26.0/src/net/http/httputil/reverseproxy.go#L679-L691) flushes `text/event-stream` immediately. The fix does not require opening another origin, forwarding a credential in a URL, changing a Tailscale configuration, or negotiating HTTP/2.

[MDN: SSE and the per-browser/domain HTTP/1 limit](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events#receiving_events_from_the_server) · [HTML: SharedWorker engine support](https://html.spec.whatwg.org/multipage/workers.html#shared-workers-introduction) · [WebKit: SharedWorkers across WebProcesses](https://webkit.org/blog/12522/release-notes-for-safari-technology-preview-142/) · [WebKit ports are separate products](https://docs.webkit.org/Ports/Introduction.html) · [WebKit: Web Locks in Safari 15.4](https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/) · [Web Locks and secure contexts](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) · [Tailscale Serve proxy targets](https://tailscale.com/docs/reference/tailscale-cli/serve).

## AdvisorPerf challenges before implementation

1. **AI bodies matter, not just locks.** Junban admits four active generation runs. Their real browser response bodies are in addition to the elected reader. Finished replays, setup, downloads and ordinary API calls are not immortal subscriptions. Six slots are a typical HTTP/1 browser limit, not a protocol guarantee. The multi-tab test exercises four distinct streaming chats, a real PATCH and explicit cancellation without ending a chat to make room for Save.
2. **Do not trust the leader.** No cross-tab data or credential relay. Every request authenticates and retains the existing host/credential/expiry cancellation fence, including finite pages. Plugin invalidations are operator/desktop-only; read-scoped callers may receive reminder wakes and workspace events but not plugin data. Each tab applies its own retained log in order. The process instance plus a separate sequence for each control source detects KV-only plugin changes, independent reminder wakes, and reset counters after a restart.
3. **Handle exit, denied locks and suspension.** The lock covers the actual live fetch and body consumption, not just header receipt. Unsubscribe/credential changes cancel the old reader. A follower has one finite page in flight, drains backlog, waits between up-to-date pages and wakes promptly on foreground/pageshow. An idle follower costs a finite read at most once per second (background timer throttling may extend the interval); this is a deliberate cost for independent authority and not having to trust or coordinate with a suspended tab.

## Verified browser outcomes

Candidate `20bc1b2acd77a9d9d557622376df69994c5c4894`, direct HTTP/1, private headed X11. Both profiles enabled the signed Pomodoro plugin. Nothing in the test ended a chat to make space for Save.

| Scenario                                                       | Chromium | WebKitGTK |
| -------------------------------------------------------------- | -------- | --------- |
| Small profile: original two-tab competing save and resolution  | Pass     | Pass      |
| Heavy profile: same unmodified two-tab test                    | Pass     | Pass      |
| Heavy: six tabs, four active AI responses, Save and resolution | Pass     | Pass      |
| Heavy: miss changes over owner restart, Web Locks available    | Pass     | Pass      |
| Heavy: same restart, Web Locks explicitly removed              | Pass     | Pass      |

In the two-tab test both Start controls became enabled, both editors received an external edit, and the writer's saved title and other editor's priority survived conflict resolution and reload. In the six-tab test the writer's real PATCH succeeded and an independent API read confirmed the title while four model responses remained open. A KV-only Pomodoro Skip appeared as Break in another tab. A subsequently conflicting edit preserved the remote title and local priority while all four chats were still active. The UI canceled one run; closing the first tab was followed by a new live reader on lock-capable engines and a surviving editor receiving a further committed edit. Only the external model was a fixture. Both restart variants delivered the missed task title and disabled plugin without reloading the tab; the WebKitGTK no-lock case exercised finite reads, not an emulated Web Lock.

| Receipt under `~/.cache/junban-overnight/EventStream/` | SHA-256                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `browser-small.log` (2/2)                              | `4966b7fe164e80e6d0ad5c975d1f6596e022628abe7e631d26bc1aa9a64247dc` |
| `browser-heavy.log` (8/8)                              | `a1378242a92701baf1238fd0cd705af59b4fd4bba967fad5ce378ff51f5ae9ad` |
| `target/release/junban-server`                         | `64965e6a595973f31012fe88cb0c2f24d2b64e002de37643b592f79ce9efa8f1` |

The candidate release web manifest (`dist/.vite/manifest.json`) SHA-256 was `3f3af195cd42cd2f0f04a822977c8af86f22464a2d57c6411869a294d92ac58e`. The client Vitest run passed 56/56. AdvisorPerf signed off on the reproduced HTTP/1 fix and functional evidence; this is not a CPU, wakeup, latency, memory or all-browser claim.

**Slow-link follow-up (`3e95795064`).** A follower now limits the header wait and body inactivity separately. A timeout after a successful 409 resample retries from the new checkpoint; a failed authoritative resample or another 409 before a valid response still stops. AdvisorPerf signed off after tracing cancellation and reviewing three failing baseline regressions and the passing 59-test client file. The tests simulate a 2 MiB page over 20 seconds, an interrupted page retried without partial delivery, and a header timeout after reset; they do not measure real network throughput. A longer total deadline would still starve slow readers, and a header deadline alone would not release a stalled response body. No advisor disagreements.

## Authority and frozen hosted memory

The corrected `tests::stream_authority::` filter executed **11/11** release tests, including credential revocation with buffered frames, reminder delivery without a workspace commit, scoped plugin control delivery, and contiguous multi-page replay. `authority-tests.log` SHA-256: `100cd669e71b6775a1298b9400139865b233e53467ad2eb0bd139d138e874fc0`. An earlier misnamed filter executed zero tests and is not evidence.

The unchanged hosted Phase 1 workload was run five times per arm with alternating order. **The base passed; the candidate failed the 24 MiB warm gate on its first launch.** The peak ceiling is 32 MiB. All launches count; neither medians nor the four later passing launches override the maximum.

| Build     | Warm cgroup median [min, max] (MiB) | Peak cgroup max (MiB) | Result          |
| --------- | ----------------------------------: | --------------------: | --------------- |
| `99fd840` |            9.7461 [9.4844, 10.4258] |               10.7617 | Pass            |
| `20bc1b2` |            9.9883 [9.5938, 27.2773] |               27.6094 | **Fail (warm)** |

On the first candidate launch the owner PSS was 18.4639 MiB. Post-checkpoint cgroup accounting reported 20,717,568 file bytes, 4,816,896 anonymous bytes and 1,142,784 kernel bytes. These counters do not establish why the first launch differed. The other four candidate warm values were 9.9883, 9.6719, 10.4102 and 9.5938 MiB. The isolated hosted cap is distinct from the browser idle comparison.

Raw Phase 1 reports under `~/.cache/junban-overnight/EventStream/`: `phase1-base.json` SHA-256 `dc2b07f06288eb82a4f96f2b1314b1bfa0b77b1f22cdc10defd2f499ad65a671`; `phase1-candidate.json` SHA-256 `d5e7e1a18c21f2e96e4fa3de9db4d9c8e352b60a6bb1c64bfde2159dbc7a066a`.

### Matched cold-file repeat

OptHarness repeated five alternating launches per arm from clean detached checkouts of the same two commits. Before each arm's **first** launch, eviction left zero resident pages across its 94 measured inputs: 0/25,192 base pages and 0/25,204 candidate pages. Both arms exceeded 24 MiB warm only on their first launch; both stayed below 32 MiB peak throughout.

| Build     | First warm (MiB) | Warm median (MiB) | Peak max (MiB) | First owner PSS (MiB) | First post-checkpoint cgroup file bytes |
| --------- | ---------------: | ----------------: | -------------: | --------------------: | --------------------------------------: |
| `99fd840` |          27.5273 |            9.7266 |        27.5273 |               18.9395 |                              20,860,928 |
| `20bc1b2` |          27.7266 |            9.7031 |        27.9180 |               18.6318 |                              20,738,048 |

The first-launch warm miss was **not candidate-only** under this matched condition. This does not establish cold-file charging as the sole cause, erase either miss, or confer final frozen-gate acceptance. No transport change is justified by this comparison alone. The one-tab interaction timings and composed browser regressions are separate tests.

Receipts under `~/.cache/junban-overnight/OptLead/event-cold-repeat/` (SHA-256): `base-result.json` `52880169e84a92f45b3280b4daa7610ae5e918c2b7280443e8490e9cba709b1f`; `candidate-result.json` `348e3129ab7d259adf7f7a9bd70b703e2028f34fa8cf34739e8db0da7859f37b`; `observations.jsonl` `d8a102779a7e6c4a603b3d9afda83b7b09365f5c976c95b11bca05c4d9e029d6`. The `base-cold-pages.json` and `candidate-cold-pages.json` files record before/after residency for every input.

## Ten-minute idle accounting

This comparison answers “what does one old tab cost versus six corrected tabs?” It is **not** a same-tab-count speedup, a whole-browser power measurement, or the frozen hosted cgroup gate. Six old tabs cannot serve as a functional steady-state control on the shipped HTTP/1 transport.

The paired collector uses the exact release owner and UI for `99fd840` and `20bc1b2`, headed Chromium on private X11, one worker, and a fresh disposable copy of the same heavy SQLite seed (`21bd7ebf1032bff25d6a3f6ee5ef6fd16509f805bf79ebc2d471eb24771141b0`). The single base tab must have three different live feeds; the candidate must have exactly one elected live reader and five independently authenticated finite readers. All six must have enabled Pomodoro controls. The collector brings the first tab forward, lets each arm settle for 30 seconds, and then leaves it untouched for 600 seconds. Order is base/candidate, candidate/base, base/candidate under one protected heavy lock.

CPU is the owner thread group's user and system time from `/proc/PID/stat`; 100% is one core. Runtime metadata, the executable and the process start ticks identify that exact owner. Per-thread voluntary and involuntary context switches are reported separately for matching TID/start-time pairs; threads created and destroyed between the two reads cannot be observed. Linux `sched_schedstats` was disabled: **actual wakeups are unavailable**, not inferred from requests or switches. The collector records started same-origin browser requests per tab, each continuing reader's lifetime, and owner RSS, PSS and private memory at 0, 1, …, 10 minutes. Browser and plugin-host processes are excluded.

**All six observations passed** in Chromium 159.0.8154.6. No live response ended or restarted during any window. No same-origin request failed. Each candidate run delivered 2,993–2,995 finite snapshot responses while the leader did not poll. Although the harness brought the lock holder forward, Chromium reported `document.visibilityState === "visible"` on every page in every arm. This measures idle users with unsuppressed readers, not browser-suspended tabs or the effect of a hidden-tab backoff.

| Owner or browser metric (median [min, max] across three runs) |           Base: one tab | Candidate: one leader + five followers |
| ------------------------------------------------------------- | ----------------------: | -------------------------------------: |
| Owner user + system CPU seconds over 600 s                    |       0.05 [0.05, 0.06] |                      0.92 [0.85, 1.02] |
| Owner CPU as % of one core                                    | 0.0083 [0.0083, 0.0100] |                0.1533 [0.1417, 0.1700] |
| Same-origin requests/min                                      |       2.20 [2.20, 2.30] |                302.68 [302.48, 302.68] |
| Of those, snapshot requests/min                               |                       0 |                299.48 [299.28, 299.48] |
| Voluntary thread switches over 600 s                          |          578 [571, 599] |                13,031 [13,030, 13,040] |
| Involuntary thread switches over 600 s                        |             15 [12, 19] |                         317 [226, 346] |
| Owner PSS at 10 min, MiB                                      | 29.813 [29.279, 29.857] |                30.457 [30.285, 31.436] |
| Owner PSS change over 10 min, MiB                             | +1.927 [+1.004, +2.082] |                +0.090 [+0.062, +0.117] |

The paired scenario differences were +0.1450 percentage points of one core [0.1317, 0.1617] and +300.48 requests/min [300.18, 300.48]. The request cost is real. Candidate private memory ended 64, 92 and 120 KiB above its starting values; minute-sampled private ranges (KiB) were 30,868–31,000, 31,084–31,176 and 32,056–32,228 respectively. From minute 5 to 10, candidate PSS changed by −0.051 to +0.066 MiB. No sustained minute-by-minute memory growth was detected over these windows; they cannot establish the absence of a long-term leak.

**Decision:** retain the existing cadence. Owner CPU stayed below 0.17% of one core, but an idle visible follower generated about one request per second. We discussed bounded exponential backoff after unchanged pages in genuinely hidden tabs with AdvisorPerf. It would need immediate resync on foreground, and a bound on hidden reminder and leader-failover delays. These runs did not measure that workload. As the advisor noted, comparing unequal tab counts measures two deployment scenarios, not isolated per-follower CPU, a one-tab regression, browser energy use, or a reason to change hidden polling.

Receipts: `~/.cache/junban-overnight/EventStream/paired-idle-results.JGInT1/`. `receipts.sha256` SHA-256 `ac7b739c8a12b432e29adea439ada3a14af90e6c41d10ab01b3ae5667e4ccf5b` covers all six before/after scheduler snapshots, per-tab counters, minute memory series, host conditions, runner logs and input identities. `summary.txt` SHA-256 `427c64fc0f0bb2c191534edd7ae995f67a266452acb603ce2e48e3c85e86161d`. Reproduce with `junban-heavy env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET GDK_BACKEND=x11 ~/.cache/junban-overnight/EventStream/paired-idle/run.sh`; it verifies the two release binary and web manifest hashes before launching either arm.

AdvisorPerf independently checked all six 600-second receipts and signed off on this scenario comparison for `20bc1b2`. No product change resulted. The sign-off is not a verdict on the separate frozen memory gate.
