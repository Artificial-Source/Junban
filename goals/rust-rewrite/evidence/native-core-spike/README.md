# Native core spike: live updates and a shared view model

Draft, not for merge. It answers one question: can the native window stay a thin drawing layer over a
toolkit-free Rust store that follows the owner's live change feed? Answer: yes, with no measurable cost
against the pilot (`native-pilot-final` 33136cf5).

## What was built

- **Typed client = the server's own DTOs.** `junban-server` now re-exports the request and response types
  and gained the missing serde direction (`Deserialize` on responses, `Serialize` on requests). They are the
  source of `openapi/junban-v1.json`, so the client cannot drift from the API, and `junban-view` →
  `junban-cli` → `junban-server` is already linked, so there are no new crates and no generator. The generated
  OpenAPI document is byte-identical (checked with `generate-openapi` against the committed file).
  Generating from the document was rejected: it is OpenAPI 3.1 (common Rust generators target 3.0), it adds
  build tooling to a 962-package lock, and it would duplicate types the server already has.
  Cost: `deny_unknown_fields` on a shared DTO would break an older client against a newer owner; none is
  affected today, and the live feed decodes a minimal envelope so an unknown event only triggers a reload.
- **`junban-cli/src/live.rs`**: `LiveEvents`, a cancel-safe state machine for `/api/v1/sync-state` and
  `/api/v1/events` with the web client's rules: sample, open with `since` and `Last-Event-ID`, skip stale
  revisions, reconnect from the last applied revision (1 s doubling to 30 s), one reset on 409
  `event_reset_required`, resync on `sync.resync_required` or a gap, terminal stop on 401/403 or protocol
  errors. No polling: it awaits the socket, and the owner's 15 s keepalive is the only periodic traffic.
  `session.rs` gained exact writes for any method (`write_exact`) with a public three-way failure
  (`Local` / `Rejected` / `Ambiguous`), and the pilot's one-off `capture_task` was removed.
- **`crates/junban-view`** (no Slint): `Store` is a sans-I/O reducer (`Intent`, owner replies and `LiveUpdate`
  in; `Update`s and owner requests out). `run` drives it against a `Session`.
  - per-task and per-capture pending state; no global busy flag, so commands are never dropped;
  - rows are diffed by task id into `Insert` / `Remove` / `Set`, so a window keeps focus and scroll;
  - own receipts and stream events reload coalesced (one in flight, one trailing);
  - a lost reply keeps the exact request bytes and operation ID, so repeating the draft replays it instead of
    adding a duplicate; the stream also confirms it by operation ID;
  - undo stack from receipts; conflict and not-found reload and drop a conflicting undo;
  - a changed history (restore) clears undo and replays.
- **`crates/junban-native`**: `workspace.rs` is gone. `main.rs` sends `Intent`s and applies `Update`s to one
  `VecModel<TaskRow>` with `insert`/`remove`/`set_row_data`. The pilot's current design (tag chips, project
  colours, overdue section, dismissable locked capture, centred capture window, required `--data-dir`) is kept.
  Settings use `AppSettingsResponse` instead of hand-copied structs.

## Proof

Headless (`cargo test`): 13 `junban-view` tests (row diff convergence, replay, refused replay, stream
confirmation, parallel tasks, route-vs-OpenAPI contract, and a real in-process owner with a second session
playing the CLI: live update in place, stale rename, undo, lost capture reply), 5 live-feed tests, and the
`live_events` and `discovery_session` integration tests; `junban-native` tests (capture dismissal, disabled
control) still pass.

Headed, private Xvfb + Openbox (`check-live.py`, AT-SPI only): 30 tasks, the list scrolled and Task 20
focused, then the CLI renames Task 19 and 20, completes Task 23, adds a task and completes a task above.
Every change appeared; the focused row stayed focused and did not move (`live-spike.txt`). The same script
against the pilot times out waiting for the rename (`live-pilot-control.txt`).

## Measurements (`measurements/`, exclusive host, light persona with 240 tasks, private X11)

| | pilot | spike |
|---|---|---|
| First real task painted (official launch script, 1 pair) | 116.1 ms | 114.4 ms |
| Main window PSS, settled (launch script) | 42.35 MB | 42.87 MB |
| With Quick Capture opened | 42.73 MB | 43.28 MB |
| Main PSS, 3 alternating launches, 10 s settle | 42.46 / 42.46 / 41.74 MB | 42.80 / 42.31 / 42.47 MB |
| Idle CPU, 200 s windows, ×3 each | 0.07 / 0.06 / 0.06 s | 0.07 / 0.06 / 0.06 s |
| Idle CPU scaled to 600 s | 0.21 / 0.18 / 0.18 s | 0.21 / 0.18 / 0.18 s |
| Threads | 10 | 10 |

The installed desktop in the same run: about 314 MB and 2.8 s to the first task. The CPU gate is 0.2 CPU-s per
600 s; both binaries sit at the clock's one-tick resolution around it, equally, so the live stream adds no
measurable idle cost. One launch pair is a sanity check, not the five-pair gate run.

## Not covered

- No midnight rollover refresh (Today does not move to the next day by itself).
- The web client's 5-minute expiry of unconfirmed writes is not ported; the store keeps the 32 newest.
- A save whose reply is lost and whose commit predates the stream's first sample stays "not confirmed"
  until the same draft is sent again (the replay then confirms it without a duplicate).
- Tab cannot walk past the bottom edge of the virtualised Today list: rows outside the viewport do not
  exist, so keyboard users cannot reach them. This is a pilot limitation the spike did not touch.
- Windows, macOS and Linux ARM builds were not run; CI runs at merge time.

## Go / no-go

Go. The store is testable without a window, the live feed converges against the real owner, replay and undo
work, the binder keeps focus and scroll, and memory, first task and idle CPU match the pilot.
