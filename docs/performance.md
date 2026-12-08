# Performance and memory

Performance is part of correctness for this rewrite. Phase 1 froze the hosted-server ceiling at 24 MiB maximum warm cgroup memory and 32 MiB peak; every later phase must preserve it.

## Baseline

On 2026-07-28, same-host optimized measurements with empty fresh SQLite data recorded:

| Process                      | Warm cgroup memory |
| ---------------------------- | -----------------: |
| Legacy Junban Tailnet server |         179.25 MiB |
| Kessai optimized Rust server |          13.45 MiB |

Methodology: [`../goals/rust-rewrite/evidence/baseline-memory.md`](../goals/rust-rewrite/evidence/baseline-memory.md).

Kessai is a feasibility comparator, not a Junban promise. Phase 1 established Junban's own numeric ceiling, workload protocol, variance and regression rules. Phase 9 must pass the same protocol and final ceiling.

## Phase 1 hosted-server harness

Protocol authority: [`../goals/rust-rewrite/evidence/phase-1-hosted-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-1-hosted-benchmark-protocol.md).

Harness: [`../scripts/bench-hosted-server.py`](../scripts/bench-hosted-server.py) (Python 3 stdlib, Linux cgroup v2 + `systemd --user`). Default `--mode phase1` preserves the frozen Phase 1 protocol.

The driver measures only an optimized `junban-server` inside a transient user service cgroup. Node, Vite, browsers, the seeder, and the benchmark process stay outside that cgroup.

For the shell examples, create a fresh private results directory outside the checkout: `results=$(mktemp -d)`. Use a new directory per run. The checked-in evidence is a historical record, not an output destination.

### Build artifacts

```bash
pnpm build
cargo build --locked --release -p junban-server
```

### Authoritative five-sample run

The benchmark also prints its raw JSON to standard output. These commands keep it out of shared terminal or CI logs; inspect the file in your private results directory.

```bash
python3 scripts/bench-hosted-server.py \
  --server target/release/junban-server \
  --web-dir dist \
  --output "$results/hosted.json" > /dev/null
```

Or:

```bash
pnpm run bench:hosted-server --output "$results/hosted.json" > /dev/null
```

Fixed protocol knobs (not CLI-configurable beyond `--mode` / `--quick`):

| Knob            | Authoritative | Quick | Notes                                                     |
| --------------- | ------------: | ----: | --------------------------------------------------------- |
| samples         |             5 |     1 | Independent fresh profiles                                |
| tasks           |           100 |    10 | Ordinary warm set; Phase 2 owns the 10_000-task fixture   |
| mutation cycles |            20 |     5 | replace → complete → uncomplete → delete                  |
| static / list   |         20/20 |   5/5 | Production shell reads + authenticated list               |
| settle          |          2.0s |  2.0s | Only fixed sleep; readiness/shutdown are condition-polled |

Phase 1 CLI accepts `--mode phase1` (default), `--server`, `--web-dir`, `--output`, `--quick`, and `--self-check`.

Each sample records host/toolchain/commit/binary identity, startup time, idle/warm cgroup memory, RSS/PSS, process count, SQLite size, latency and cleanup. The summary includes the frozen ceilings and the budget verdict. A quick run is not authoritative.

### Quick dry-run (not evidence)

```bash
python3 scripts/bench-hosted-server.py --quick
pnpm bench:hosted-server:quick
```

Quick mode uses 1 sample, 10 tasks, and 5 mutation cycles. Do not freeze it as the Phase 1 budget.

## Phase 2 scale harness (`junban-phase2-scale-v1`)

Frozen protocol: [`../goals/rust-rewrite/evidence/phase-2-context-map.md`](../goals/rust-rewrite/evidence/phase-2-context-map.md) (Ten-thousand-task protocol).

A development-only Rust seeder (`junban-scale-seed`, Cargo feature `scale-bench` on `junban-storage`) writes exactly N deterministic tasks into a fresh profile **before** server start. It is not linked into `junban-server` release artifacts and does not run inside the measured cgroup. Seed duration is recorded separately from server latency.

### Build artifacts

```bash
pnpm build
cargo build --locked --release -p junban-server
cargo build --locked --release -p junban-storage --features scale-bench --bin junban-scale-seed
```

### Authoritative three-sample run

```bash
python3 scripts/bench-hosted-server.py \
  --mode scale \
  --server target/release/junban-server \
  --seeder target/release/junban-scale-seed \
  --web-dir dist \
  --output "$results/scale.json"
```

Or:

```bash
pnpm run bench:scale --output "$results/scale.json"
```

| Knob              | Authoritative | Quick | Notes                                                         |
| ----------------- | ------------: | ----: | ------------------------------------------------------------- |
| samples           |             3 |     1 | Independent fresh profiles                                    |
| tasks             |        10_000 |   500 | Pre-seeded; never created through the measured HTTP path      |
| page limit        |           100 |   100 | Stable cursors; harness never lists all tasks in one response |
| settle            |          2.0s |  2.0s | Same condition-polled readiness/shutdown as Phase 1           |
| list/view p95     |        ≤75 ms |  n/a* | Unfiltered first page, Inbox/Today/Project                    |
| search/filter p95 |       ≤100 ms |  n/a* | Hit/miss search, tag+priority, due range, project+section     |
| single mut p95    |        ≤75 ms |  n/a* | 50 patches, 50 complete/uncomplete pairs                      |
| bulk/reorder p95  |       ≤150 ms |  n/a* | Twenty 25-task bulk mutations and twenty 25-task reorders     |
| memory            |   24 / 32 MiB |  same | Warm cgroup current / peak, one Rust process, no Node marker  |

\* Quick mode still enforces the same numeric budgets when it runs; it is not authoritative evidence.

Each scale sample also executes one near-cap pending-descendant completion plus undo and one near-cap subtree delete plus full-closure undo. Fail closed on non-2xx, malformed JSON, ordering/count errors, or operation receipt/replay mismatch.

The authoritative Phase 2 run is checked in at [`../goals/rust-rewrite/evidence/phase-2-scale-bench.json`](../goals/rust-rewrite/evidence/phase-2-scale-bench.json). Across three fresh 10,000-task profiles it measured 14.25–15.11 MiB warm cgroup memory (15.14 MiB maximum peak); every latency class passed its frozen p95 budget. The same-commit five-sample Phase 1 workload result is [`../goals/rust-rewrite/evidence/phase-2-hosted-memory.json`](../goals/rust-rewrite/evidence/phase-2-hosted-memory.json), with 6.89 MiB median / 7.17 MiB maximum warm and 7.64 MiB maximum peak.

### Quick scale smoke (not evidence)

```bash
python3 scripts/bench-hosted-server.py --mode scale --quick
pnpm bench:scale:quick
```

### Protocol self-check

```bash
python3 scripts/bench-hosted-server.py --self-check
pnpm bench:self-check
```

## Phase 3 temporal harness (`junban-phase3-temporal-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-3-temporal-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-3-temporal-benchmark-protocol.md).

`--mode temporal` extends the same cgroup harness; it does not add a second runner or runtime dependency. The existing development-only `junban-scale-seed --temporal-fixture` seeds a deterministic 10,000-task SQLite profile outside the measured cgroup before each server starts. The release server is the only measured process.

```bash
pnpm build
cargo build --locked --release -p junban-server
cargo build --locked --release -p junban-storage --features scale-bench --bin junban-scale-seed
python3 scripts/bench-hosted-server.py \
  --mode temporal \
  --server target/release/junban-server \
  --seeder target/release/junban-scale-seed \
  --web-dir dist \
  --output "$results/temporal.json"
```

Or use `pnpm run bench:temporal --output "$results/temporal.json"`.

Each of five fresh profiles records raw startup, idle/warm cgroup current/peak, RSS/PSS, SQLite size, every HTTP latency, response count, user-event revision delta, and scheduler observations. The workload uses Calendar (42 days), block/slot reads, daily/weekly planning, 366-day Stats, Nudges, exact recurring complete/uncomplete, a 250-source recurring bulk completion plus exact reversal (500 affected tasks, the frozen ceiling), and the reminder lifecycle: idle scheduler → SSE due wake → fenced lease → 20 claims → settlements → empty claim/idle.

Pooled p95 budgets are Calendar and timeblocking ≤100 ms, Stats ≤150 ms, single recurrence ≤100 ms, each 500-affected bulk direction ≤1,000 ms, Nudges ≤100 ms, and lease + 20-row claim ≤50 ms. Every run fails closed if any latency budget or the frozen 24 MiB warm / 32 MiB peak memory ceiling fails.

### Quick temporal smoke (not evidence)

```bash
python3 scripts/bench-hosted-server.py --mode temporal --quick
pnpm bench:temporal:quick
```

Quick mode uses one 500-task profile, 25 recurring sources (50 affected tasks), and five reminder claims. It enforces the same ceilings but is not authoritative evidence.

The 2026-07-31 authoritative rerun recorded 16.1523 MiB median / 16.5586 MiB maximum warm cgroup memory and an 18.1953 MiB maximum peak. It passed every frozen budget, including Stats p95 24.995 ms (150 ms budget) and Nudges p95 24.868 ms (100 ms budget); see the protocol for the complete result and scheduler evidence.

## Phase 4 data harness (`junban-phase4-data-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-4-data-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-4-data-benchmark-protocol.md).

`--mode phase4` extends the same cgroup harness for streamed JSON export, complete backup, restore cutover, and post-restore warm memory. The seeder writes a deterministic profile outside the measured cgroup; the release server is the only measured process. Driver-side artifact I/O streams to/from temporary files without buffering export/backup payloads in Python.

```bash
pnpm build
cargo build --locked --release -p junban-server
cargo build --locked --release -p junban-storage --features scale-bench --bin junban-scale-seed
python3 scripts/bench-hosted-server.py \
  --mode phase4 \
  --server target/release/junban-server \
  --seeder target/release/junban-scale-seed \
  --web-dir dist \
  --output "$results/data.json"
```

Or use `pnpm run bench:phase4 --output "$results/data.json"`.

| Knob       |                                   Authoritative | Quick | Notes                                           |
| ---------- | ----------------------------------------------: | ----: | ----------------------------------------------- |
| samples    |                                               3 |     1 | Independent fresh profiles                      |
| tasks      |                                          10_000 |   500 | Pre-seeded outside the cgroup                   |
| settle     |                                            2.0s |  2.0s | Same condition-polled readiness/shutdown        |
| operations | export JSON, backup, restore, post-restore warm |  same | Streamed HTTP; restore restarts in a new cgroup |
| memory     |                                     24 / 32 MiB |  same | Post-restore warm current / sample peak         |

Throughput and per-operation latency are recorded. Overall `budget_passed` is integrity (exact task counts, valid backup envelope, `restart_required`, cleanup) plus the frozen memory ceilings — not an invented throughput gate.

The accepted three-sample 10,000-task run exported JSON at 506.48 ms p50 / 510.13 ms p95, created complete backups at 199.17 / 223.88 ms, and restored at 1,136.45 / 1,146.49 ms. Post-restore warm memory was 6.6562 MiB median / 6.8516 MiB maximum and the maximum operation peak was 25.2617 MiB, passing the frozen 24/32 MiB ceilings. See `phase-4-data-bench.json`; the retained preceding failed run and its file-cache root cause are documented in the protocol.

### Quick Phase 4 smoke (not evidence)

```bash
python3 scripts/bench-hosted-server.py --mode phase4 --quick
pnpm bench:phase4:quick
```

## Cross-surface conformance

Use `pnpm run conformance --output "$results/conformance.json"` for the current revision. It checks resulting state, revisions, export/backup contents and the current schema across authenticated HTTP, attached CLI, temporary-owner CLI and persistent MCP. An authoritative report needs a clean checkout and matching optimized server, CLI, MCP and web assets.

For a historical reproduction only, use `--phase5` or `--phase6` with matching historical binaries and static assets. The corresponding package scripts retain the published protocol names and distinct historical destinations.

## Phase 5 automation harness (`junban-phase5-automation-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-5-automation-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-5-automation-benchmark-protocol.md). Cross-surface state parity is measured separately by [`../scripts/check-phase5-conformance.py`](../scripts/check-phase5-conformance.py) under the frozen conformance protocol.

The harness runs optimized binaries in transient cgroup-v2 user services. It measures:

- **CLI startup:** 20 one-shot `task list` reads against a running `junban-server` with 100 tasks, and 10 reads that each start a temporary owner on a fresh, empty profile.
- **MCP operations:** three sessions attached to an external server. Each session makes 50 `create_task` calls and 50 `get_task` reads by exact ID. The harness measures create and read latency separately.
- **MCP idle memory:** three settled samples with `junban-mcp` attached to an external server and three with `junban-mcp` hosting the owner in-process.

```bash
cargo build --locked --release -p junban-server -p junban-cli -p junban-mcp
pnpm run conformance --output "$results/conformance.json"
python3 scripts/check-phase5-automation-budget.py \
  --output "$results/automation-raw.json"
```

`--quick` is a development smoke only. Authoritative mode requires Linux cgroup v2, `systemd --user`, a clean tracked worktree, optimized binaries built from that tree, and no environment-carried operator token.

The frozen ceilings are active-owner CLI p95 ≤150 ms, no-owner CLI p95 ≤350 ms, persistent MCP create/get p95 ≤100/75 ms, and attached or local-owner MCP warm current ≤24 MiB / peak ≤32 MiB. Owner post-workload growth normally stays within max(15%, 1 MiB). If a state-creating workload exceeds that relative check, the protocol permits an explicit `--accept-explained-owner-delta durable-sqlite-state-growth` only after the harness retains the raw failure, runs a matched idle-host control, proves the absolute 24/32 MiB ceilings still pass, and attributes the bounded delta to durable SQLite/file-cache growth. The raw assertion remains visible; the decision never waives an absolute ceiling.

If, and only if, the raw run fails solely for that explained delta and all required predicates pass, record the explicit decision:

```bash
python3 scripts/check-phase5-automation-budget.py \
  --accept-explained-owner-delta durable-sqlite-state-growth \
  --output "$results/automation.json"
```

The accepted Phase 5 run measured 22.092 ms active-owner CLI p95, 62.535 ms no-owner CLI p95, 3.729/0.320 ms MCP create/get p95, 20.4648/20.9922 MiB attached MCP maximum warm/peak, and 21.9805/22.7227 MiB local-owner MCP maximum warm/peak.

### Quick Phase 5 smoke (not evidence)

```bash
python3 scripts/check-phase5-conformance.py --self-check
python3 scripts/check-phase5-automation-budget.py --quick --output "$results/automation-quick.json"
```

## Phase 6 schema-v6 conformance rerun (`junban-phase6-conformance-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-6-conformance-protocol.md`](../goals/rust-rewrite/evidence/phase-6-conformance-protocol.md). This is the same frozen 17-revision Phase 5 corpus and four-surface comparison, using matching Phase 6 optimized binaries and requiring schema version 6. It does not regenerate or weaken `phase-5-conformance.json`.

```bash
# In the matching historical checkout, with that revision's optimized binaries and web assets:
python3 scripts/check-phase5-conformance.py --phase6 --authoritative \
  --output "$results/historical-schema6.json"
```

Do not use the historical mode with current binaries. Authoritative mode requires a clean tracked worktree and optimized binaries built from it.

## Phase 6 disabled matched parent/head release

Protocol authority: [`../goals/rust-rewrite/evidence/phase-6-disabled-matched-release-protocol.md`](../goals/rust-rewrite/evidence/phase-6-disabled-matched-release-protocol.md).

Harness: [`../scripts/check-phase6-disabled-matched-release.py`](../scripts/check-phase6-disabled-matched-release.py). Builds or accepts optimized Phase 5 parent-base (`351c842`) and exact-head `junban-server` plus matching `dist/` trees, then runs five interleaved Phase 1 health/UI/idle samples per side in cgroup-v2 user units.

```bash
python3 scripts/check-phase6-disabled-matched-release.py --self-check
python3 scripts/check-phase6-disabled-matched-release.py --build \
  --output "$results/disabled-matched.json"
pnpm bench:phase6-disabled-matched:quick
```

Acceptance requires head maximum warm ≤24 MiB, head maximum peak ≤32 MiB, head median warm growth versus parent ≤ max(15%, 1 MiB), zero resident Node, and a disabled initial-UI/Phase 1 request proof with no AI/provider/model/media paths. Authoritative status also requires an idle host and a clean worktree. Contended-host numbers may be retained as preliminary only. In-process zero AI client construction is **not** claimed by this external harness; see the protocol’s separate claim section.

Retained JSON/narrative: [`../goals/rust-rewrite/evidence/phase-6-disabled-matched-release.json`](../goals/rust-rewrite/evidence/phase-6-disabled-matched-release.json), [`../goals/rust-rewrite/evidence/phase-6-disabled-matched-release.md`](../goals/rust-rewrite/evidence/phase-6-disabled-matched-release.md).

## Phase 6 enabled local-mock release evidence (`junban-phase6-enabled-local-mock-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-6-enabled-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-6-enabled-benchmark-protocol.md). Measures the exact optimized `junban-server` against a standalone OpenAI-compatible TLS fixture outside the server cgroup. The production `api.openai.com` origin is preserved via an ephemeral CA (`SSL_CERT_FILE`) and a benchmark-only `LD_PRELOAD` resolver/connect shim; no privileged bind, system trust, `/etc/hosts`, proxy, or shipped binary change is used. Authoritative acceptance requires an idle host and is not claimed from contended preliminary runs.

```bash
python3 scripts/check-phase6-enabled-benchmark.py --self-check
cargo build --locked --release -p junban-server
pnpm build
python3 scripts/check-phase6-enabled-benchmark.py \
  --build \
  --authoritative \
  --idle-host-confirmed \
  --output "$results/enabled.json"
```

Or use `pnpm bench:phase6-enabled:self-check` for the interception preflight. Do not retain contended-host result JSON as accepted evidence.

## Phase 7 SDK matched release (`junban-phase7-sdk-matched-release-v1`)

Protocol authority: [`../goals/rust-rewrite/evidence/phase-7-sdk-matched-release-protocol.md`](../goals/rust-rewrite/evidence/phase-7-sdk-matched-release-protocol.md). Harness: [`../scripts/check-phase7-sdk-matched-release.py`](../scripts/check-phase7-sdk-matched-release.py).

The harness builds optimized `junban-server` binaries into separate default and `--no-default-features` target roots, proves the SDK marker exists only in default and Wasmtime exists in neither Cargo tree/binary, then runs five interleaved copies of the exact frozen Phase 1 workload through `bench-hosted-server.py`. It records current/peak cgroup memory, RSS/PSS, one-process tree, binary size/hash, startup, latency, cleanup, and host cleanliness.

```bash
python3 scripts/check-phase7-sdk-matched-release.py --self-check
pnpm build # creates dist/ before host cleanliness sampling
# Preliminary smoke only:
python3 scripts/check-phase7-sdk-matched-release.py --quick --output "$results/sdk-quick.json"
# Clean parent-run candidate only:
python3 scripts/check-phase7-sdk-matched-release.py --idle-host-confirmed --output "$results/sdk-matched.json"
```

The accepted Wave 1 report measured 9.5312 MiB maximum warm current and 9.5820 MiB maximum peak, within the unchanged default 24/32-MiB gate and below feature-off at the median.

## Phase 7 Slice 2E active-plugin calibration

The non-shipped optimized harness constructs the real plugin supervisor with real `AppService`/SQLite and the real sibling host. Linux cgroup-v2 authority uses one fresh leaf per sample, `memory.swap.max=0`, exact file-byte reclaim with `swappiness=0`, one representative invocation per loaded runtime before the ready marker, five samples, and full-lifecycle `memory.peak`. Same-run harness baseline is normalized onto the accepted Wave 1 default-server maxima. Scale 1 is gated; scale 4/16 memory is informational while its functional load/admission/cleanup behavior remains required.

The clean zero-swap campaign at exact `e196313b5a463681254a2401ebc9787f99e97e13` is GitHub Actions run `31629776892`; immutable raw JSON is attached to release/tag `phase7-slice2e-calibration-e196313` with SHA-256 `75b5336589f67fb9106cbda4a7d720517434ab75224b660015dfe646623500e5`. It disproved the Wave 0 projected active gates. Applying the original profile-specific 25%/minimum-headroom rule freezes amended scale-1 current/peak gates:

| Profile               |        Corrected normalized max |     Amended current / peak gate |
| --------------------- | ------------------------------: | ------------------------------: |
| Rust                  |  73,342,976 / 105,062,400 bytes |  91,678,720 / 131,328,000 bytes |
| TypeScript standalone | 553,934,848 / 645,459,968 bytes | 692,418,560 / 806,824,960 bytes |

These active-only gates do not change the ordinary no-plugin 24-MiB current / 32-MiB peak ceiling. Exact amended-head run `31634972732` attempt 1 passed at `67a7f89e1b72676b7ab0d36b050358f16d401da4`, measuring normalized Rust 73,666,560/105,299,968 bytes and TypeScript 528,908,288/651,735,040 bytes current/peak. Immutable raw JSON is release/tag `phase7-slice2e-calibration-67a7f89`, SHA-256 `9fb264569f47c10b3338728707aa94a9c47d11bd1d70acf6b7cffd4174aa6982`; focused final recheck reported no material finding. The [integrated closure below](#phase-7-wave-5-integrated-closure) records the subsequent default, Rust, and TypeScript measurements on the product.

## Phase 7 Wave 5 integrated closure

The Wave 5 collector rebuilds the clean candidate in place, builds the exact frozen Phase 6 base in an isolated detached worktree, then records separate five-sample default, Rust, and TypeScript product reports. Linux cgroup-v2 samples require zero swap and successful exact file-only reclaim; report validation independently recomputes raw aggregates, process composition, cleanup, identities, and the unchanged frozen budgets.

```bash
# Diagnostic smoke; output must be outside the checkout.
pnpm run bench:phase7-wave5:quick --output-dir "$results/plugins-quick"
pnpm run check:phase7-wave5-preliminary-evidence "$results/plugins-quick"

# Closure collection and validation require a clean candidate and nonquick reports.
pnpm run bench:phase7-wave5 --output-dir "$results/plugins"
pnpm run check:phase7-wave5-evidence "$results/plugins"
```

Quick or dirty reports are preliminary only and can never satisfy the closure checker. The Linux/macOS/Windows exact-reference matrix exercises optimized product APIs and runtime cleanup but intentionally makes no Linux cgroup-memory claim.

The accepted clean-candidate campaign at `7ac35e3588a0521671de19ac16bfa4ffc4ddd9f7` is GitHub Actions run `31770557554`. All five samples per report had zero swap, exact file-only reclaim, no runtime Node process, and complete cleanup. The independent evidence checker accepted:

| Profile    |                   Maximum warm/current |      Maximum peak |      Frozen current / peak gate |
| ---------- | -------------------------------------: | ----------------: | ------------------------------: |
| Default    | 5,541,888 bytes; 5,484,544-byte median |   8,220,672 bytes |   25,165,824 / 33,554,432 bytes |
| Rust       |                       29,319,168 bytes |  32,632,832 bytes |  91,678,720 / 131,328,000 bytes |
| TypeScript |                      611,205,120 bytes | 715,870,208 bytes | 692,418,560 / 806,824,960 bytes |

Machine-readable authorities are [`phase-7-default-benchmark.json`](../goals/rust-rewrite/evidence/phase-7-default-benchmark.json), [`phase-7-rust-benchmark.json`](../goals/rust-rewrite/evidence/phase-7-rust-benchmark.json), and [`phase-7-typescript-benchmark.json`](../goals/rust-rewrite/evidence/phase-7-typescript-benchmark.json). The full accepted scope, product dogfood, cross-platform matrices, reviews, and limitations are recorded in the [Phase 7 outcome](../goals/rust-rewrite/evidence/phase-7-outcome.md).

## Desktop main-window memory

The desktop target is approximately **250,000,000 bytes** (238 MiB) of summed proportional set size (PSS) with the authenticated main workspace visible and settled. It covers the whole Junban tree, not just the Rust process. A [blank GTK/WebKit window on the reference machine](../goals/rust-rewrite/evidence/phase-8-desktop.md#physical-seat-memory-authenticated-main-capture-unopened) measured 224–335 MB depending on compositing. The independent five-sample hosted-server ceiling remains 24 MiB warm cgroup memory and 32 MiB peak.

Measure five independent launches of the same installed, optimized Linux package with a fixed dataset, viewport, scale, compositor, WebKitGTK version and cache policy. Keep the driver and build jobs out of the measurement. Record monotonic time from process spawn to first authenticated render with initial data; validate that checkpoint with a working input. Record PSS there and after a deterministic task add/read and settle interval. For each checkpoint retain `/proc/<pid>/smaps_rollup` PSS and process identity for the desktop owner and all attributable WebKit content, network and GPU helpers, including reparented ones. Convert the reported KiB to bytes before summing. Record sample bytes, median and range; do not substitute summed RSS, tray-only memory, or a browser-free run. Capture stays unopened for both checkpoints.

Launch time is split into three stages, each timed from spawn: the owner's runtime record, the mapped main frame and the first task row. After each of these first-ever (cold) launches Quits, a warm launch reopens the same profile with its WebKit caches and state, as a daily launch does, and records the same stages. Stages are stamped by native probes (2 ms) and accessibility events, not by a slow poll, so differences of a few milliseconds are visible. Compare startup changes per stage, cold and warm, with alternating launches of the two builds in one private session, and run a base-against-base control to see the noise.

## Matched product surface measurements

The [measured base/product comparison](../goals/rust-rewrite/evidence/product-measurements/summary.md)
includes the transfer, DOM, discovery and hosted cgroup deltas and links to their raw samples.

Compare the accepted desktop base with the clean composed product revision. Check out both exact
revisions and use the repository's pinned Node, pnpm, and Rust toolchains. Build each checkout
independently with `pnpm install --frozen-lockfile`, `pnpm build`, and
`cargo build --locked --release -p junban-server -p junban-mcp -p junban-cli -p junban-plugin-host`. Run `pnpm check:release-graph` on
both release trees. Never substitute `build:qa` for a production measurement.

On Linux, run the paired collector from a checkout containing it, with Playwright Chromium
installed. Pass the base and candidate source directories; their release artifacts must be in
`dist/` and `target/release/`. Use an unused output path outside the source tree.

```bash
node scripts/measure-product-costs.mjs "$base" "$candidate" "$evidence/product-costs.json"
```

Use `--smoke` before the checkout arguments for one sample per side to exercise collector plumbing.
A same-checkout smoke is allowed; it never substitutes for the matched observation.

The collector alternates revisions across three fresh loopback owners each. It distinguishes:

- **Build graph:** Vite's `index.html` static import closure (HTML, scripts, CSS and manifest
  assets) versus dynamic-only reachable files. Sizes are exact uncompressed bytes and the sum of
  gzip level 9 per file, not a prediction of HTTP encoding. The standalone desktop capture entry
  is not the main entry. Voice workers, engines and binary artifacts are also counted separately;
  that inventory can overlap the dynamic closure and is not added to it.
- **Browser transfer and idle activity:** Chromium's completed encoded response bytes, with static
  and API traffic separated, for cold unauthenticated connection, cold authenticated Today (three
  tasks) and opening empty Quick Add on that same Today page without typing. Disable the HTTP
  cache for these checkpoints. Observe one second after the visible landmark and loaded fonts;
  report open event streams separately rather than summing an indefinitely open connection.
  Requests for lazy code, workers, provider/voice APIs and guest execution, plus direct owner
  children, are observations for that window, not proof that no in-process object was constructed.
- **Task row DOM:** Count rendered rows and elements in a 201-task project, first with 100 rows, then
  with 200 after the real `Load more tasks` control. Report row subtrees separately from the main
  and whole document totals.
- **MCP discovery:** A fresh optimized attached stdio process after `initialize`, after the first
  scoped `tools/list` and after each of ten more identical lists. Both sides use the same disposable
  read/write credential. Report Linux PID `VmRSS` and actual stdout JSON-RPC frame byte counts
  including line endings. PID RSS is not total host memory, and the hosted server is not included.

For **hosted memory**, run the separate frozen protocol in each artifact's own source checkout,
with no browser or MCP process. Do not use the quick workload for a budget verdict.

```bash
(cd "$base" && python3 scripts/bench-hosted-server.py --mode phase1 --output "$evidence/hosted-base.json")
(cd "$candidate" && python3 scripts/bench-hosted-server.py --mode phase1 --output "$evidence/hosted-candidate.json")
```

Keep raw harness output private. To project the raw results onto the fields needed for a public
matched comparison, run this for each raw JSON:

```bash
jq '{
  revision: .host.git_commit, dirty: .host.git_dirty,
  host: (.host | {os, cpu_model, cpu_count, rustc_version}),
  server: (.binary | {sha256, size_bytes}), protocol, evidence_status,
  samples: [.samples[] | {
    sample_index, cleanup_success,
    warm_bytes: .warm.cgroup_current_bytes, peak_bytes: .warm.cgroup_peak_bytes
  }],
  summary: (.summary | {warm_cgroup_mib, warm_cgroup_peak_mib, budget_passed})
}' "$raw_hosted_json"
```

Keep the five-sample warm median, maximum warm/current and maximum peak for each revision and the
pass/fail verdict. Exclude credentials, request bodies and local profile paths from published
evidence. Apply the frozen regression rule to median growth; the 24/32 MiB ceilings remain absolute.
Do not compare this cgroup figure to MCP PID RSS, browser RSS, or Linux desktop whole-tree PSS.
Run builds and measurements one at a time on an otherwise idle host; concurrent builds or
benchmark runs would make the memory and timing samples incomparable.

## Comparing everyday workflows

The synthetic personas exercise the shipped product; they are not user telemetry or a replacement for the frozen gates. Generate them once with the optimized server, its adjacent plugin host, and production web assets. Set `scratch` to a new private directory outside the checkout.

```bash
python3 scripts/optimization/personas.py --bin-dir "$base/target/release" \
  --dist "$base/dist" --output "$scratch/personas" --as-of "$(date -u +%F)" light heavy extreme
```

| Persona |  Open | Completed | Projects | Tags | Tasks on the measured board |
| ------- | ----: | --------: | -------: | ---: | --------------------------: |
| Light   |   200 |        40 |       10 |   15 |                          20 |
| Heavy   |  5000 |     20000 |       80 |  300 |                         250 |
| Extreme | 80000 |     20000 |      160 |  300 |                         800 |

The generator previews and applies seeded imports, records real completion receipts, and creates sections, notes, a recurring task and a reminder. Heavy and extreme enable the bundled Pomodoro plugin. Attachment references are metadata in Markdown notes, not binary uploads. Completion dates cluster around seed time: these fixtures test the cost of accumulated records, **not** the distribution of years of activity. The seed and anchor date reproduce the input; Junban assigns IDs and timestamps, so use the **same stopped profile** for both sides, not two independent generations. Each `manifest.json` identifies the published profile by content hashes. Its sibling `profile/` contains the SQLite data and installed packages, not the operator token.

Run the collector on Linux with Xvfb and the pinned Playwright Chromium and WebKit installed. Use a clean production build at each recorded revision. An existing results directory is rejected. No display belonging to the operator is used.

```bash
python3 scripts/optimization/journeys.py \
  --build "$(git -C "$base" rev-parse HEAD)" "$base/target/release" "$base/dist" \
  --build "$(git -C "$candidate" rev-parse HEAD)" "$candidate/target/release" "$candidate/dist" \
  --personas "$scratch/personas" --package-root "$candidate" --output "$scratch/paired"
python3 scripts/optimization/summarize.py "$scratch/paired"
# Byte counts are deterministic; collect the same manifest closure once per release.
node scripts/measure-product-costs.mjs --graph "$base/dist" "$scratch/before-graph.json"
node scripts/measure-product-costs.mjs --graph "$candidate/dist" "$scratch/after-graph.json"
```

Five pairs per persona and surface alternate build order. Each launch uses a disposable copy, fresh browser storage and a new owner; OS file pages are not evicted. For a preliminary baseline, supply only the first `--build`. The browser is ready before the server starts: the first usable view requires authenticated task data and a working focus target. Navigation, capture, search, board drag and 50 completions use real controls. Report these as driver-observed wall time (including actionability waits), not render CPU time. Linux WebKit runs headed on private Xvfb so Playwright uses **GTK**, not its headless WPE port.

If the Playwright GTK binary needs libraries not installed on the workstation, extract the matching verified distribution packages into a private prefix and set `JUNBAN_BENCH_WEBKIT_LIBS` to its library directory. This affects only the GTK child, not the product server or the system installation. Use identical library bytes for both arms.

The automation journey records wall latency for authenticated HTTP, one-shot CLI reads, and persistent MCP list/search plus a verified 25-task update. Recovery streams an export and a complete backup, creates a witness task, restores, restarts and checks the restored export and absence of the witness. These persona measurements use owner PID PSS, not the frozen default-server cgroup ceiling. The summary checks stopped-profile hashes, the owner's civil day and result identity, reduces repeated operations to one median per launch, and reports medians and ranges of both the observations and within-pair changes. Keep raw data private and report failed or incomplete runs separately.

## Measurement rules

- Optimized release binaries are authoritative. Development servers are not.
- Prefer cgroup memory when available; also record RSS/PSS/process tree as needed.
- Record OS, toolchain, commit, data size, and exact command with every measurement.
- No resident Node process is allowed in release runtime evidence.

## Default-path discipline

- Do not initialize AI provider clients, local voice engines, or Wasmtime during ordinary task-server startup.
- Plugin runtime stays unloaded when no plugin is active. Ordinary `junban-server` must not link Wasmtime; the accepted Wave 0 child-process placement evidence/ADR lives under `goals/rust-rewrite/evidence/phase-7-host-placement*`, and the superseded probe crate is deleted.
- Avoid eager dependency aggregation that quietly reintroduces idle cost.

## Phase expectations

| Phase | Evidence focus                                      |
| ----- | --------------------------------------------------- |
| 0     | Toolchain only; no runtime product binary yet       |
| 1     | First optimized hosted idle/warm/startup numbers    |
| 2+    | Workload latency, peak memory, regression vs budget |
| 8     | Desktop process-tree cold/warm and launch time      |
| 9     | Final ceiling and long-run checks                   |
