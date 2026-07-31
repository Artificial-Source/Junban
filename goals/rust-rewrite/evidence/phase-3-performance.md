# Phase 3 hosted temporal performance evidence

**Status: not accepted.** This report records the final measured Phase 3 run without suppressing its failed latency gates. The Phase 3 review-ledger row remains open; it was not updated because the complete evidence set did not pass.

## Reproducibility

- Checkout: `dd1bd00ff3d7a0f4b8d9a4557dcb10917a583d12` (working tree dirty only for this evidence/harness change)
- Rust: `rustc 1.93.0 (254b59607 2026-01-19)`
- Server: locked release build, `target/release/junban-server`, SHA-256 `698fc2c625af45d5ccc33351912a0741701263d99d127eedba3520e0a25e0620`, 9,004,792 bytes
- Seeder: locked release build with `scale-bench`, SHA-256 `e318833e5a30e777d779cf9b1d644d4f7462058f2001b902ee44d0a896811049`
- Host: Linux 7.0.0-28-generic, x86_64, Intel i9-10850K (20 logical CPUs)
- Isolation: one transient systemd user service per sample with `MemoryAccounting=yes`; the Python driver and pre-start Rust seeder are outside the service cgroup.
- Frozen limits: 24 MiB warm cgroup memory and 32 MiB cgroup peak.

The complete raw, per-sample records are recorded beside this report:

- [`phase-3-hosted-memory.json`](phase-3-hosted-memory.json) — five-sample frozen Phase 1 hosted workload
- [`phase-3-temporal-bench.json`](phase-3-temporal-bench.json) — five-sample `junban-phase3-temporal-v1` workload

Both commands ran from this checkout with `--web-dir dist`. The Rust binaries above were rebuilt with `cargo build --locked --release`; frontend rebuild was unavailable on this host because `node` was not installed, so the existing repository `dist/` artifact was used only to satisfy the server's web-root requirement. The measured APIs are server-side authenticated HTTP/SSE routes.

## Frozen hosted-memory protocol: pass

`junban-phase1-hosted-server-v1` completed all five samples and passed its memory gate.

| Metric | Values (MiB) | Median | Maximum |
|---|---:|---:|---:|
| Idle cgroup current | 3.74, 3.91, 4.49, 4.04, 4.34 | 4.04 | 4.49 |
| Warm cgroup current | 7.78, 8.26, 7.94, 7.63, 7.89 | 7.89 | 8.26 |
| Warm cgroup peak | 7.82, 8.30, 8.21, 7.93, 8.17 | 8.17 | 8.30 |

The 7.89 MiB warm median and 8.30 MiB maximum peak are within the frozen 24/32 MiB limits. The run exercised the production server process, which starts the process-global reminder coordinator, but it intentionally preserves the frozen Phase 1 HTTP workload unchanged.

## Temporal protocol: memory pass, latency fail

`junban-phase3-temporal-v1` used five fresh 10,000-task profiles (`junban-phase2-scale-v1`) and then drove all temporal setup and measurements through authenticated APIs. Its 250 recurring sources produce 500 affected tasks (source plus generated occurrence), preserving the fixed affected-task ceiling of 500.

### Memory

| Metric | Values (MiB) | Median | Maximum |
|---|---:|---:|---:|
| Idle cgroup current | 2.88, 3.12, 3.16, 2.23, 3.10 | 3.10 | 3.16 |
| Warm cgroup current | 18.36, 22.24, 20.28, 19.23, 16.19 | 19.23 | 22.24 |
| Warm cgroup peak | 21.80, 25.00, 21.87, 21.07, 18.40 | 21.80 | 25.00 |

The temporal memory evidence passes the 24 MiB warm and 32 MiB peak limits.

### Scheduler wake/sleep observation

Every sample opened a real authenticated reminder SSE stream before reminders existed, received its initial sequence-0 state, and observed a 250 ms quiet idle window. It then scheduled 20 live near-future reminders, observed sequence 1 after 1,891.8–1,942.8 ms, leased and claimed all 20 rows, settled every claim, drained one already-queued post-settlement wake, and then observed another 250 ms quiet window. This is an actual idle → due wake → idle sequence; the dynamic due instant is deliberately not a simulated clock.

### Temporal operation results

Values are pooled across the five actual requests per operation.

| Operation | p50 (ms) | p95 (ms) | Gate | Result |
|---|---:|---:|---:|---|
| Calendar, 42 days | 18.75 | 62.34 | <= 100 | pass |
| Timeblocks, 42 days | 0.96 | 1.19 | <= 100 | pass |
| Stats, 366 days | 278.35 | 345.56 | <= 150 | **fail** |
| Nudges | 280.92 | 336.47 | <= 100 | **fail** |
| One recurring completion | 1.83 | 2.23 | <= 100 | pass |
| One exact recurrence reversal | 2.06 | 2.77 | <= 100 | pass |
| 250-source / 500-affected recurring completion | 69.76 | 79.24 | <= 1,000 | pass |
| 250-source / 500-affected exact reversal | 162.02 | 196.84 | <= 1,000 | pass |
| Reminder lease + 20-row claim | 1.77 | 2.43 | <= 50 | pass |
| Daily planning (no predeclared gate) | 288.02 | 387.26 | — | measured |
| Weekly review (no predeclared gate) | 285.64 | 375.41 | — | measured |
| Time slots (one day, no predeclared gate) | 0.49 | 0.70 | — | measured |

## Failure disposition

The report is `authoritative_failed` solely because the Stats and Nudges p95 gates failed. This is not a memory regression: all five memory samples are within the frozen ceilings.

The measured cause is the current analysis read path, not a harness timeout or synthetic value. `TaskService::daily_plan`, `weekly_review`, `stats`, and `nudges` each call `load_analysis_tasks`; that helper collects the complete sorted task query up to `MAX_ANALYSIS_TASK_READ`. At the intended 10,000-task scale, the full-query materialization and the subsequent domain analysis are present in every failed request. The raw report retains the five values and host details needed for a focused profile.

Required follow-up before Phase 3 can close: profile and reduce the full analysis-read cost without relaxing the published gates or changing the deterministic workload, rerun the same release five-sample temporal command on an idle host, and update the ledger only if the new raw report passes. No product-performance change is included in this evidence-only change.
