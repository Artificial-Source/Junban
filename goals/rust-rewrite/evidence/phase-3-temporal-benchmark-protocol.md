# Phase 3 temporal benchmark protocol

Protocol name: `junban-phase3-temporal-v1`

Harness: [`../../../scripts/bench-hosted-server.py`](../../../scripts/bench-hosted-server.py), `--mode temporal`

This protocol supplies the Phase 3 temporal workload and idle-scheduler delta required by the ExecPlan. It extends, but does not alter, the frozen [`phase-1-hosted-benchmark-protocol.md`](phase-1-hosted-benchmark-protocol.md): release binary, production `dist/`, fresh owner-only profile/token, loopback bind, one transient `systemd --user` cgroup, condition-polled startup/shutdown, and the same two-second idle settle window. The Python driver remains outside the measured cgroup.

## Prerequisites

```bash
pnpm build
cargo build --locked --release -p junban-server
```

Linux cgroup v2 and a working `systemd --user` session are required. The harness uses Python 3 standard library only.

## Fixture and workload

Each authoritative sample creates a fresh, relative-to-server-day fixture through authenticated public HTTP routes:

- 10,000 tasks distributed across a 366-day civil range, with due dates, selected UTC wall times, deadlines, priorities, and estimates;
- 500 future recurring sources spanning the supported recurrence grammar, kept outside Calendar's measured 42-day range so virtual expansion stays bounded;
- 42 time blocks and seven slots over the measured 42-day range, including one weekly recurring block and slot;
- 20 future reminder intents added only after the no-reminder idle snapshot.

The harness then records five reads each for Calendar day, week, and 42-day month grids; 366-day Stats; Sunday-week-start Weekly Review; 42-day time-block expansion; and the date-scoped time-slot route. It performs 20 individual recurring complete → exact-uncomplete pairs and one 500-source bulk complete → bulk exact-uncomplete flow. It verifies HTTP success, expected response shape, mutation envelopes, and receipt replay before timing is accepted.

The authoritative fixture is intentionally written through the release server's authenticated HTTP contract. It does not use direct SQLite writes, `junban-scale-seed`, or a development server.

## Declared budgets

| Operation                                         | Pooled p95 limit |
| ------------------------------------------------- | ---------------: |
| Calendar day/week/month                           |           100 ms |
| 42-day time blocks / date-scoped slots            |           100 ms |
| 366-day Stats                                     |           150 ms |
| Weekly Review                                     |           150 ms |
| Individual recurring complete/uncomplete          |           100 ms |
| Bulk complete/uncomplete of 500 recurring sources |         1,000 ms |
| Warm cgroup current / peak                        |      24 / 32 MiB |

The report includes raw samples, pooled p50/p95 values, response-shape validation, release binary metadata, startup, SQLite size, RSS/PSS, cgroup current/peak, and cleanup status. As with the existing harness modes, an authoritative budget failure exits non-zero.

## Idle scheduler delta

The scheduler delta is measured within the same seeded release process, avoiding a comparison that also charges unrelated fixture data:

1. start the release server and take the frozen-protocol idle snapshot after 2.0 seconds;
2. create the temporal fixture without reminders and, after another 2.0 seconds, snapshot `idle_without_pending_reminders`;
3. add 20 identical future reminder intents through the authenticated reminder route, wait 2.0 seconds, and snapshot `idle_scheduler_with_future_reminders`;
4. report scheduler delta as the latter minus the former for cgroup current, RSS, and PSS.

The pending reminders are seven days ahead, so the scheduler is sleeping rather than polling or delivering. The report retains the initial `idle_frozen_protocol` snapshot and frozen Phase 1 protocol/budgets for comparison. The delta is a Phase 3 scheduler measurement, not a replacement for the unchanged Phase 1 five-sample gate.

## Commands

Authoritative temporal evidence (three samples):

```bash
python3 scripts/bench-hosted-server.py \
  --mode temporal \
  --server target/release/junban-server \
  --web-dir dist \
  --output goals/rust-rewrite/evidence/phase-3-temporal-benchmark.json
# or: pnpm bench:temporal --output goals/rust-rewrite/evidence/phase-3-temporal-benchmark.json
```

Quick CI-like harness validation (one 100-task sample, 20 recurring sources, seven blocks, two slots):

```bash
python3 scripts/bench-hosted-server.py --mode temporal --quick
# or: pnpm bench:temporal:quick
```

Quick mode enforces the same ceilings when it runs but is not final evidence. The frozen comparable memory command remains:

```bash
pnpm bench:hosted-server --output goals/rust-rewrite/evidence/phase-3-hosted-memory.json
```
