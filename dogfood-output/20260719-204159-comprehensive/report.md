# Comprehensive Dogfood Report: ASF Junban

| Field               | Value                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Date**            | 2026-07-19 to 2026-07-20                                                                                                        |
| **Target**          | Isolated local Junban browser/server, Tauri dev shell, CLI, MCP, SQLite, and Markdown runtimes                                  |
| **Browser session** | `junban-comprehensive` plus isolated Playwright contexts                                                                        |
| **Scope**           | Fault recovery, native lifecycle, multi-client consistency, portability, temporal behavior, plugins, AI/tool calling, and voice |

## Summary

| Severity  | Count |
| --------- | ----: |
| Critical  |     0 |
| High      |     2 |
| Medium    |     5 |
| Low       |     0 |
| **Total** | **7** |

Core durability, exact storage migration, native lifecycle, plugin containment, and configured AI tool calling worked. All seven findings below were remediated in the integrated dogfood wave. On 2026-07-22, targeted regressions, the complete-backup three-backend matrix, production build, broad `pnpm check` (4,517 passed, 5 skipped), V8 coverage over the same 4,517 tests, complete-backup plus accessibility Playwright coverage (23 passed), the full 36-test smoke suite, packaged-runtime persistence, Rust checks, and high/critical production/development dependency audits passed. Specialist review found and closed one future-dated restored-receipt authority denial-of-service (`ADV-BACKUP-001`) and one near-cap backup-memory amplification (`DB-001`) before closure.

## Environment and isolation

- Ubuntu 24.04 Wayland host with X11 compatibility, WebKitGTK 4.1, Rust/Cargo 1.93, Tauri 2.11, Node 22.22.0, and pnpm 10.29.1.
- PipeWire/PulseAudio exposes a default source and sink.
- Mutable test roots, databases, Markdown vaults, plugin directories, browser contexts, ports, runtime credentials, and XDG roots were isolated from repository development and packaged user data.
- No hosted AI provider credential was available. Successful AI tool calling used an isolated deterministic Ollama-compatible local mock; no private audio or real provider credential was transmitted.

## Coverage matrix

| Surface                                        | Status                                                        | Result / blocker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Network and authentication recovery            | Complete                                                      | Lost create/complete/delete responses replayed without duplication; delete replay survived restart; offline and SQLite-lock retries recovered. Token rotation exposed ISSUE-001.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Native Tauri lifecycle and notifications       | Complete with environment constraints                         | Main-window close preserved the process and backend; full restart restored tasks; foreground and hidden-window reminders durably reported `native+toast+sound`; a forced updater failure retried successfully. A locked GNOME session blocked global Quick Capture/tray input and visual OS-banner capture. Evidence: [`native/results.json`](native/results.json).                                                                                                                                                                                                                                                                                                                                      |
| Multi-tab/browser/CLI/MCP consistency          | Complete                                                      | Two tabs converged on reload; independent stale field edits did not overwrite one another; duplicate completion remained idempotent; CLI and MCP mutations appeared in the browser; stale mutation after MCP deletion produced an actionable not-found error. CLI JSON exposed ISSUE-002. Evidence: [`multi-client/results.json`](multi-client/results.json).                                                                                                                                                                                                                                                                                                                                            |
| Backup, import/export, SQLite/Markdown         | Complete                                                      | Basic Settings JSON import restored six simple tasks and invalid schema was safe, but a richer exact Settings JSON round trip exposed ISSUE-007. Dedicated Markdown-to-SQLite migration passed twice: the rich run exactly preserved 4 hierarchical/recurring/reminder tasks, project/tag joins, app setting, template, section, comment, relation, 2 reminder occurrences, and a delivery lease with matching checksum and SQLite integrity `ok`. Evidence: [`portability/results.json`](portability/results.json), [`portability/rich-json-roundtrip-results.json`](portability/rich-json-roundtrip-results.json), and [`portability/rich-migration-real.json`](portability/rich-migration-real.json). |
| Timezones, midnight, DST, recurrence/reminders | Complete                                                      | Midnight rollover refreshed Today without reload and retained overdue work; DST recurrence preserved 09:00/08:45 wall times; the picker rejected a missing spring time and exposed both fall offsets; overdue snooze moved from `max(now, remindAt)`. Timed local-calendar grouping exposed ISSUE-003 and month-end recurrence exposed ISSUE-004.                                                                                                                                                                                                                                                                                                                                                        |
| Plugins                                        | Complete                                                      | Built-in permission approval and disable/revocation worked. Community mode required explicit acknowledgment. A plugin that registered a command and then threw during activation stayed disabled, leaked no command, and did not terminate the server in two runs. Evidence: [`extensions/plugin-browser-results-run1.json`](extensions/plugin-browser-results-run1.json) and [`extensions/plugin-browser-results-run2.json`](extensions/plugin-browser-results-run2.json).                                                                                                                                                                                                                              |
| AI and tool calling                            | Complete with local provider                                  | Configured local-compatible chat executed `create_task` exactly once and showed the assistant confirmation with no browser errors. Provider outage displayed Connection error and Retry without duplicate mutation. Evidence: [`extensions/ai-tool-browser-results.json`](extensions/ai-tool-browser-results.json) and [`extensions/ai-voice-failure-results.json`](extensions/ai-voice-failure-results.json).                                                                                                                                                                                                                                                                                           |
| Voice                                          | Complete for deterministic browser failure/interruption paths | Permission denial returned the button to idle but exposed ISSUE-005. Explicit Stop did not cancel live recognition; a late transcript was submitted after stop in repeated runs, exposing ISSUE-006. Physical microphone transcription and audible TTS quality remained environment-dependent.                                                                                                                                                                                                                                                                                                                                                                                                           |

## Findings ledger

| ID        | Severity | Status | Finding                                                                                                            |
| --------- | -------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| ISSUE-001 | Medium   | Fixed  | Token rotation now offers actionable Server Connection recovery from Welcome without persisting onboarding completion. |
| ISSUE-002 | Medium   | Fixed  | Node structured logs now use stderr, preserving one machine-readable CLI JSON document on stdout.                 |
| ISSUE-003 | Medium   | Fixed  | Shared browser/process-local calendar-day classification handles floating dates and instants without ISO truncation. |
| ISSUE-004 | Medium   | Fixed  | Monthly recurrence preserves its original day anchor and clamps short months to their last valid day.             |
| ISSUE-005 | Medium   | Fixed  | Permission denial now provides visible accessible retry guidance.                                                 |
| ISSUE-006 | High     | Fixed  | Generation fencing and abort prevent late transcripts from crossing the stop/unmount boundary or auto-sending.   |
| ISSUE-007 | High     | Fixed  | Settings now separates lossy Task transfer from strict complete backup and restore.                                |

## Issues

### ISSUE-001: Rotating a protected server token sends an already-onboarded user back through onboarding

| Field        | Value                                                                            |
| ------------ | -------------------------------------------------------------------------------- |
| **Severity** | Medium                                                                           |
| **Category** | Functional / UX / authentication recovery                                        |
| **Surface**  | Browser connected to protected standalone server                                 |
| **Evidence** | [`network/issue-001-token-rotation.json`](network/issue-001-token-rotation.json) |

After a completed browser profile is connected with token A, restarting the same isolated server/database with token B makes the onboarding-marker read return 401. Reloading shows **Welcome to Junban** as if setup had never completed. The ordinary **Settings** button is behind an inert, `aria-hidden` surface, and the initial onboarding error state has no **Open Server Connection settings** action. Recovery requires replaying appearance, feature-preset, and AI onboarding until finish-step authenticated writes fail, after which the connection-recovery action finally appears.

No task data was lost, and finish-step recovery works. An already-onboarded profile should instead receive an immediate keyboard-reachable Server Connection recovery action when its authoritative onboarding/settings read is unauthorized.

**Reproduction**

1. Complete onboarding against a protected isolated server using token A and create persisted data.
2. Restart the same database with token B; verify token A returns 401 and token B returns 200.
3. Reload the existing browser profile.
4. Observe the initial Welcome flow with **Get Started** and **Retry settings**, but no reachable connection settings.

![Token rotation recovery state](screenshots/token-rotated-unauthorized.png)

### ISSUE-002: CLI `--json` output is not valid JSON because bootstrap logs are written to stdout

| Field        | Value                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Severity** | Medium                                                                                                                                                                                                                 |
| **Category** | Public CLI contract / automation                                                                                                                                                                                       |
| **Surface**  | `junban add/list/done --json` against SQLite                                                                                                                                                                           |
| **Evidence** | [`multi-client/cli-add-raw.log`](multi-client/cli-add-raw.log), [`multi-client/cli-list-json-raw.log`](multi-client/cli-list-json-raw.log), [`multi-client/cli-done-json-raw.log`](multi-client/cli-done-json-raw.log) |

The documented `--json` mode eventually prints the requested task JSON, but bootstrap, migration, provider, and tool-registry log objects are emitted to stdout first. The byte stream contains multiple top-level JSON documents and fails standard parsing with `Extra data`. This reproduced independently for `add --json`, `list --json`, and `done --json`; six bootstrap log objects preceded the command payload in repeated runs.

Commands still mutate/query correctly and stderr is available, but the advertised machine-readable stdout contract is broken.

**Reproduction**

1. Run `junban add "CLI shared task" --json` against an isolated SQLite database and redirect stdout.
2. Parse the captured file with a standard JSON parser.
3. Observe parser failure before the command result because bootstrap JSON log lines precede it.

### ISSUE-003: A timed task due today can disappear from Today when its UTC date differs from its local date

| Field        | Value                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Severity** | Medium                                                                                                                                                                                     |
| **Category** | Functional / timezone correctness                                                                                                                                                          |
| **Surface**  | Browser Today and Upcoming views                                                                                                                                                           |
| **Evidence** | [`temporal/browser-temporal-results-run1.json`](temporal/browser-temporal-results-run1.json), [`temporal/browser-temporal-results-run2.json`](temporal/browser-temporal-results-run2.json) |

At a fixed browser time of June 18, 2025 in `America/Los_Angeles`, a timed task due at `2025-06-19T00:00:00.000Z` renders locally as **June 18 at 5:00 PM**. It is absent from **Today** and appears under **Upcoming** because classification compares the `YYYY-MM-DD` prefix of the UTC ISO string. The same instant correctly remains outside Today in `Asia/Tokyo`, where it is June 19 at 9:00 AM.

The issue reproduced in independent Playwright runs. Midnight rollover itself worked without reload, so the defect is UTC/local date classification rather than stale-day state.

![Local-today task misplaced in Upcoming](temporal/timezone-la-upcoming-misgroup.png)

### ISSUE-004: Monthly recurrence at month end skips February and drifts to early March

| Field        | Value                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Severity** | Medium                                                                                                                                                                                           |
| **Category** | Functional / recurrence correctness                                                                                                                                                              |
| **Surface**  | Task completion and generated recurrence                                                                                                                                                         |
| **Evidence** | [`temporal/month-end-recurrence-results.json`](temporal/month-end-recurrence-results.json), [`temporal/month-end-recurrence-results-run2.json`](temporal/month-end-recurrence-results-run2.json) |

Completing monthly tasks due January 30 and January 31, 2027 generated next occurrences on March 2 and March 3 respectively. February received no occurrence and the day-of-month drifted. The same two-case result reproduced against a second fresh isolated SQLite server. This is JavaScript date-overflow behavior rather than an explicit end-of-month or skip policy, and conflicts with the documented simplified meaning of monthly recurrence as every month on the same date.

**Reproduction**

1. Create a monthly task due January 30 or January 31, 2027.
2. Complete it through the supported task operation.
3. Inspect the generated occurrence: January 30 produces March 2; January 31 produces March 3.

### ISSUE-005: Browser speech-recognition permission denial is silent

| Field        | Value                                                                                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Severity** | Medium                                                                                                                                                                                             |
| **Category** | Functional / recovery UX / accessibility                                                                                                                                                           |
| **Surface**  | AI Chat push-to-talk using Browser STT                                                                                                                                                             |
| **Evidence** | [`extensions/ai-voice-failure-results-run1.json`](extensions/ai-voice-failure-results-run1.json), [`extensions/ai-voice-failure-results-run2.json`](extensions/ai-voice-failure-results-run2.json) |

When browser speech recognition reports `not-allowed`, the microphone button returns from listening to idle but no status, alert, or permission guidance is presented. A keyboard or screen-reader user receives no explanation that input failed or how to recover. The result reproduced twice with deterministic Web Speech permission denial: `voiceFailureFeedback` remained empty while the button silently returned to idle.

**Reproduction**

1. Open AI Chat with Browser STT and deny speech/microphone permission.
2. Activate **Voice input (push to talk)**.
3. Observe the control return to idle without transcript, error, permission instruction, or `role=alert` feedback.

### ISSUE-006: Stop listening does not cancel browser recognition and a late transcript can be sent

| Field        | Value                                                                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Severity** | High                                                                                                                                                                                                       |
| **Category** | Privacy / user intent / voice interruption                                                                                                                                                                 |
| **Surface**  | AI Chat push-to-talk using Browser STT with auto-send enabled                                                                                                                                              |
| **Evidence** | [`extensions/voice-interruption-results-run1.json`](extensions/voice-interruption-results-run1.json), [`extensions/voice-interruption-results-run2.json`](extensions/voice-interruption-results-run2.json) |

While Browser STT is listening, activating **Stop listening** immediately changes the control back to idle but does not call the active recognition object's `stop()` or `abort()`. A later recognition result is still accepted. With the default auto-send behavior, the late transcript is submitted as a user message to the configured AI after the user explicitly stopped listening.

The deterministic reproduction passed multiple times: `returnedToIdle` was true, `stopCalled` was false at the explicit stop boundary, and `lateTranscriptSent` was true. The screenshot shows repeated late messages from repeated confirmation runs. This is high severity because the UI communicates that capture has stopped while recognized speech can still cross the AI-provider boundary.

**Reproduction**

1. Open AI Chat with Browser STT and auto-send enabled.
2. Activate push-to-talk and confirm the control says **Stop listening**.
3. Activate **Stop listening** before a recognition result arrives.
4. Deliver a late recognition result from the still-active session.
5. Observe the transcript appear as a sent user message despite the explicit stop.

![Late transcript sent after explicit stop](extensions/voice-interruption-late-transcript.png)

### ISSUE-007: Settings JSON is not a full backup and silently drops supported Junban data on import

| Field        | Value                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Severity** | High                                                                                                                                                                                                                                                                                                                                                                                         |
| **Category** | Backup / data loss / misleading contract                                                                                                                                                                                                                                                                                                                                                     |
| **Surface**  | Settings > Data > Export JSON, followed by Junban JSON import                                                                                                                                                                                                                                                                                                                                |
| **Evidence** | [`portability/rich-json-roundtrip-results.json`](portability/rich-json-roundtrip-results.json), [`portability/rich-json-roundtrip-results-run2.json`](portability/rich-json-roundtrip-results-run2.json), [`portability/rich-markdown-source-snapshot.json`](portability/rich-markdown-source-snapshot.json), [`portability/rich-migration-real.json`](portability/rich-migration-real.json) |

The JSON exporter serializes full task objects plus projects and tags, and canonical documentation calls structured JSON a **full backup**. The Junban JSON importer accepts that file and reports every task imported with no error, but maps only a subset of each task and does not represent several other exported or supported records.

Two independent empty-target runs of the same four-task rich export each reported `imported: 4, errors: []` and preserved titles, descriptions, status, priorities, due dates, project/tag names, and recurrence. Both silently discarded:

- parent/child hierarchy and section assignment;
- reminder intent, deadline, estimate, someday state, and dread level;
- comments, task relations, sections, templates, app settings, reminder occurrences, and delivery leases.

The exact Markdown-to-SQLite migration is not affected: its rich run matched source/destination inventories and checksums, retained all represented categories above, passed SQLite integrity and foreign-key checks, and left the source stable. The defect is specifically the user-facing Settings JSON backup/restore expectation. Either that round trip must become lossless for supported data or the UI/docs must stop presenting it as a full backup and provide an explicit complete backup path.

**Reproduction**

1. Create a project with a section, tagged parent/child tasks, recurrence, reminder, deadline, estimate, someday/dread fields, a comment, relation, template, and an app setting.
2. Export Settings JSON and import it into an empty Junban profile.
3. Observe a successful count and no import errors.
4. Inspect the restored records and fields listed above; they are absent.

## Passed behavior worth retaining

- Stable mutation identities prevented duplicate create/complete/delete results through dropped responses, complete outage, SQLite lock, and backend restart.
- Remote clients converged safely on reload; partial stale updates preserved unrelated fields; stale post-delete mutation produced visible recovery feedback.
- MCP stdout remained protocol-clean and shared the same durable data as browser and CLI.
- Settings import remained additive and safe for the subset it supports; malformed/invalid input did not mutate without explicit confirmation.
- Markdown-to-SQLite migration was non-destructive, checksum-consistent, refused an existing destination, and preserved a rich multi-category inventory exactly.
- Main-window close hid rather than destroyed the native process; restart persistence, foreground/background reminder delivery, and updater retry worked.
- DST recurrence preserved local wall time and DST ambiguity/nonexistence handling was explicit.
- CLI and MCP `today` reads agreed at a UTC/local-date boundary in America/Adak for a date-only local-today task: [parity result](temporal/adak-local-today-parity.json).
- Plugin permissions required user approval; disable removed the view; activation failure remained contained and leaked no registered command.
- Configured local-compatible AI tool calling created exactly one task; provider outage provided Retry and created no duplicate.

## Blocked or environment-dependent checks

- **Quick Capture global shortcut and tray interaction:** blocked because the active GNOME graphical session was locked and correctly withheld global input. Activation: rerun the isolated Tauri session while the user session is unlocked, then invoke the configured global shortcut, close/hide/reopen Quick Capture, and exercise the tray item.
- **Visual OS notification banner:** the locked compositor returned black screenshots. Durable native delivery acknowledgment was verified instead. Activation: rerun foreground/background reminders in an unlocked desktop session and capture the OS banner.
- **Hosted AI provider:** no supported hosted-provider credential was present. Activation: configure a disposable supported provider credential through Settings and repeat one non-sensitive chat/tool request while checking redacted logs and exact mutation count.
- **Physical microphone and audible TTS quality:** deterministic denial/interruption paths were exercised, but real speech/audio quality was not asserted in headless/locked automation. Activation: use an unlocked interactive browser/Tauri session, grant a disposable microphone, speak non-sensitive text, and verify transcript, interruption, output device, and TTS stop behavior.
- **Delivery after full application termination:** intentionally outside Junban's supported notification guarantee; only running/background-process behavior was assessed.

## Evidence index

- Network: `network/`
- Native: `native/`
- Multi-client: `multi-client/`
- Portability: `portability/`
- Temporal: `temporal/`
- Plugins, AI, and voice: `extensions/`
- Screenshots: `screenshots/` plus surface-local images
- Reproduction videos: `videos/`
- Integrity manifest and review ledger: [`artifacts.json`](artifacts.json)
