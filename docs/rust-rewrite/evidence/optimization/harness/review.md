# Installed desktop and gate collector review

The collector measures an installed release; it does not change Junban or claim a speedup. The persona idle workload and the `desktop-qa/linux.py` row from `gates.py` both use private Xvfb. Neither is the authoritative desktop RAM gate: that requires five alternating baseline/final launch pairs on the private GPU, verified painted pixels, and final median settled process-tree PSS at or below **250,000,000 bytes**. Do not pool the workloads or display backends.

Collector source: `9823d537afa5aa6ca9bef6a13a85055778c61633` on `opt-harness`. The `d5537aa487` below identifies the measured product, not the observer. Eight focused self-tests and the original hosted/automation protocol self-checks passed; run `python3 -B -m unittest discover -s scripts/optimization -p '*_test.py'` with private scratch in `TMPDIR`.

| AdvisorPerf finding on `580979c809`                                                                    | Disposition                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The probe verified installed bytes but took their source revision from the caller.                     | Fixed in `6f6a39ccb7`. Both commands now require a separate build-owner receipt in the existing `candidate-inputs.json` format (`source`, `sha256.installer`). A stale source or changed installer fails before sampling; the installed payload is checked again in the private session. This is an unsigned build receipt, not publisher authentication. |
| A missing plugin runtime, a different task row or a civil-day rollover could masquerade as lower cost. | Fixed in `6f6a39ccb7`. Compare first rendered task, main geometry and system-local owner day across launches; reject the install-trust warning and wrong runtime composition. Heavy/extreme require exactly one installed sibling plugin host at settlement and end of idle; light requires none.                                                         |
| Unit tests are not end-to-end evidence.                                                                | The smoke uses actual release binaries, a real dpkg transaction and user-visible controls; one pair can establish operability, never a gain. The observer records voluntary switches as a proxy and leaves unavailable kernel/perf wakeup counts null.                                                                                                    |

The advisor accepted the provenance and matched-workload design at `6f6a39ccb7`. An alternative was to measure only the frozen task-only RAM workload; retaining both protocols distinguishes realistic enabled-feature cost from the no-plugin baseline. We retain ordered pairs rather than pooling independent arms; see [NIST on paired comparisons](https://www.itl.nist.gov/div898/handbook/prc/section3/prc311.htm). The optional [`sched_wakeup` filter](https://docs.kernel.org/trace/events.html) counts wakees rather than treating waker context as the target. It records counts, not system-wide traces.

## Baseline plumbing check (not performance evidence)

The private Xvfb test used the same optimized `d5537aa48752b25c89774869b9fbe8e07ff9fa73` package on both sides. The installed executable was `7e5d11bb7b9612654fb689736e569a399ed033f645b051a618783e54d5c5d3b5` (SHA-256); the package was `e2d3b6bd7da4475533f769effb3f56e933f24a40e153b4b8e42aa5ff48aca407`. Both launches observed the same light-persona Today row at 1200×800. WebKitGTK was 2.52.6; Xvfb's GLX renderer was llvmpipe (LLVM 21.1.8). No physical display, GPU memory or hardware wakeup measurement is implied.

| One light launch per arm | Observed Today (ms) | Settled tree PSS (MB) | Tray restore (ms) | Capture usable (ms) | 2 s CPU (ms) | Voluntary switches* | PSS drift (bytes) |
| ------------------------ | ------------------: | --------------------: | ----------------: | ------------------: | -----------: | ------------------: | ----------------: |
| A                        |            2,754.83 |                371.53 |             71.40 |              514.22 |            0 |                  64 |          −360,448 |
| B                        |            2,675.49 |                369.95 |             70.73 |              520.70 |           10 |                  64 |          −220,160 |

\* Surviving endpoint TIDs only; the native scheduler wakeup counts were unavailable, **not zero**. Two seconds is only a wiring check for the full 600-second idle. The installed owner, WebKit network and content processes were all present. Final capture submission/readback and private-session teardown succeeded. Raw: `~/.cache/junban-overnight/OptHarness/desktop-smoke/desktop.json`, SHA-256 `89191d01c3a87a52c1515ec2fab413e611764a2a2ce986be918751b481f39a21`. Different values for the identical package are not a speedup.

One additional quick launch loaded the **heavy persona** (5,000 pending, 20,000 completed). Its installed plugin host stayed present in the measured tree across the two-second idle. The Today/input and capture save/readback observations completed: 3,882.79 ms to observed Today, 414,216,192 B settled tree PSS, 170.85 ms tray restore and 807.01 ms capture open. This single launch is not a comparison. Raw: `~/.cache/junban-overnight/OptHarness/desktop-heavy-smoke/desktop.json`, SHA-256 `08e2e2e279189f097c32eedda903ae100119fd04b9cead3ee4025bbb749e9072`. All four private install prefixes from the two persona smokes and the gate invocation were removed.

All six frozen quick drivers completed on the same revision and produced raw reports. The orchestrator returned **1**, correctly rejecting two observed budget misses even though all six individual quick drivers exited zero. These are not authoritative samples:

| Gate       | Quick result        | Observation                                                                         |
| ---------- | ------------------- | ----------------------------------------------------------------------------------- |
| Hosted     | Over budget         | 27,123,712 B warm **> 25,165,824 B**; 27,160,576 B peak < 33,554,432 B              |
| Scale      | Within budgets      | 9,703,424 B maximum warm and peak                                                   |
| Temporal   | Within budgets      | 8,609,792 B maximum warm; 9,445,376 B peak                                          |
| Data       | Within budgets      | 6,455,296 B restored warm; 12,361,728 B maximum peak                                |
| Automation | Within budgets      | Attached CLI p95 46.33 ms, no-owner CLI p95 115.00 ms; raw owner-delta check passed |
| Desktop    | Over target on Xvfb | 320,788,480 B settled **> 250,000,000 B**; no physical-seat result                  |

Raw gate report index with individual SHA-256 digests: `~/.cache/junban-overnight/OptHarness/gates-smoke/summary.json`, SHA-256 `37534d23685096a5ad807df9ea41ed9c876385480ef66ed9599ab4e7352b4c62`. The matching copied artifact inventory is `~/.cache/junban-overnight/OptHarness/gate-inputs.sha256`, SHA-256 `e145a7b03c34d376d2ff39f75a5d6543fe43fc5bda121fe6e8ebf144754eaeaf`. AdvisorPerf reviewed the raw desktop A/A and six gate reports and signed off on **collector validity and fail-closed handling**, not on the product meeting either exceeded budget.

The Phase 1 miss above predates the supplemental `memory.stat` observation; its cause is not established. AdvisorPerf signed off on `9823d537af`: a future over-budget checkpoint records available `anon`, `file` and `kernel` [cgroup charges](https://docs.kernel.org/admin-guide/cgroup-v2.html) **after** collecting the frozen sample. Those bytes describe the checkpoint, not the composition at a historical peak. No heap estimate, prewarming, retry or budget waiver is implied.

## Repeating the measurements

From a checkout containing these probes on the overnight host, set the variables below. The build owner supplies `RECEIPT` (not the observer). Use a new output directory for every invocation.

```bash
r="$HOME/.cache/junban-overnight"; h="$r/OptHarness"
export TMPDIR="$h/t" PATH="$r/RcCaptureGui/wm:$PATH"
install -d -m 700 "$TMPDIR"
rev=d5537aa48752b25c89774869b9fbe8e07ff9fa73
arm=(--arm "$rev" "$r/OptDesktop/base.deb" "$r/OptDesktop/base-inputs.json")

# Same-package, one-pair plumbing check; never a performance comparison.
JUNBAN_HEAVY_MEM=8G "$r/bin/junban-heavy" python3 -B scripts/optimization/desktop.py \
  --quick "${arm[@]}" "${arm[@]}" --persona "$r/OptLead/personas/light" --output "$h/desktop-smoke"

# Five matched pairs, one untouched ten-minute interval per launch.
JUNBAN_HEAVY_MEM=8G "$r/bin/junban-heavy" python3 -B scripts/optimization/desktop.py \
  "${arm[@]}" --arm "$CANDIDATE_SHA" "$CANDIDATE_DEB" "$RECEIPT" \
  --samples 5 --persona "$r/OptLead/personas/heavy" --output "$h/desktop-heavy-ab"

# Run the five hosted/automation gates plus the Xvfb desktop diagnostic.
# The clean checkout supplies production dist/ and target/release binaries.
# Omit --quick for full counts. Private-GPU acceptance remains separate.
"$r/bin/junban-heavy" python3 -B scripts/optimization/gates.py --quick \
  --repo "$h/base" --revision "$rev" --deb "$r/OptDesktop/base.deb" \
  --build-receipt "$r/OptDesktop/base-inputs.json" --output "$h/gates-smoke"
```

A gate exits nonzero on a budget miss **or** a missing witness or failed teardown. Inspect `summary.json` and the gate's private log; don't accept a completed driver invocation as a budget pass. Paired results are in `desktop.md` (median and range) and `desktop.json` (launch-level metrics, identities, availability and endpoint churn). No raw evidence belongs in shared logs.
