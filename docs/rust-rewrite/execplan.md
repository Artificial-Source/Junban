# Ground-up Rust Rewrite of Junban

This ExecPlan is the live authority for rebuilding Junban around a Rust application core while preserving the approved React interface. It follows [the planning and review standard](../planning-and-review.md) and must remain current as implementation proceeds.

**Status:** approved by the user on 2026-07-28 and expanded with an evidence-driven Phase 10 on 2026-07-29. Phases 0 through 7 are complete. Phase 7 delivers signed capability-limited portable plugins, the isolated on-demand host, operator contracts, preserved Extensions UI, three offline references, and accepted cross-platform/dogfood/performance evidence. All named Phase 7 findings are closed or explicitly disposed; the single-squash exact-head CI publication gate passed. Phases 8–10 remain open.

**Active measurement campaign (December 2026):** compare the same private, API-generated light, heavy, and extreme profiles across release hosted, desktop, CLI, and MCP surfaces. Retain only measured improvements that preserve visible behavior and the frozen gates. The offline Piper removal is separately approved. [Workload definitions and commands](../../docs/performance.md#comparing-everyday-workflows) describe the synthetic data and the limits of the evidence.

Two review corrections sit above the measured candidate: [slow-link followers](evidence/optimization/event-stream/review.md#verified-browser-outcomes) retry an interrupted read without discarding a successful reset, and [Voice settings](../../docs/ai-and-voice.md#local-speech-models-browser) reclaim retired offline downloads. Neither changes a release gate or the measured candidate's identity.

### Resumed investigation on `864593b`

[Thirty focused rounds](evidence/optimization/reliability/resume.md) revisit issues #137–143. Keep the original candidate `95ac2ce` intact for matched measurements. Isolate fixes on independent branches from the same main commit. Omit any change that fails its correctness or release checks. The phase boundaries and release holds remain in effect.

- [x] Reproduce the narrow-screen failures on main. All three passed on both builds with the reference text rendering.
- [x] Reproduce stream interruption and desktop QA cleanup failures with deterministic tests. Correct the response in #146 and limit QA fallback cleanup to verified children in #144.
- [x] Complete the matched release cohorts on 864593b and 95ac2ce. See [medians, ranges and holds](evidence/optimization/reliability/measurements.md). Keep #145 in draft.
- [x] Integrate #147, #148 and #149 with the earlier fixes on the dedicated verification branch at `d5e76b8`. The independent review found two stream failure paths, retested and corrected at `3582f6d`.
- [x] Resolve the new Linux D-Bus audit failures in #150 and standalone TypeScript guest tool failures in #151. Keep plugin signing and retained reference bytes separate.
- [x] Record the independent [combined source review](evidence/optimization/reliability/resume.md#final-integration) for `32df656`. A separate verification branch preserves the focused PRs.
- [x] Resolve the first run’s local font mismatch, correct the tracked screenshot write in #152 and verify the 12 unchanged visual comparisons. See the [round 30 findings](evidence/optimization/reliability/resume.md#validation-findings-in-round-30).
- [x] Verify the optimized revision `ca2cdf0`, full browser suite and [final release results](evidence/optimization/reliability/final.md). Test the separate opt-in README capture correction at `6b41ccc` against both sets of binaries. Full branch CI is still separate.
- [ ] Resolve [#153](https://github.com/Artificial-Source/Junban/issues/153) for heavy Chromium Upcoming latency, obtain delegated cgroup evidence in #139, and repeat the installed Linux upgrade path with #135. Keep reference signing with #128 and relative-date copy with #143. No phase or release sign-off.

### December 29 checkpoint on `864593b`

The starting revision is `864593b9cb5b6b01b3e611a6b0686f5ecd4dc583`. This work belongs to the active measurement campaign. Phases 8–10, the physical-session evidence, the existing performance holds and release approval remain open. PRs #57, #62, #92, #95, #128 and #130 are independent.

- [x] Pin the owner, renderer and tools together. Use separate worktrees for each change, and keep one untouched checkout for baseline tests, release builds and stopped synthetic profiles.
- [x] Reproduce and challenge bulk reversal, empty receipt and stream reset failures. Require failing regression tests before correction. Keep the same authority, public contracts, UI and release graph.
- [x] Profile the SQLite operations that dominate everyday workflows. Compare clean optimized builds on identical light, heavy and extreme inputs with five alternating pairs. Report failures separately. Only the original systemd protocol can clear the 24/32 MiB hosted gate.
- [x] Run local CI, browser, recovery and cross-surface checks on the [combined revision](evidence/optimization/reliability/resume.md#final-correctness-results). Record independent review, sanitized observations and remaining gaps before deciding which changes to retain.

The [investigation ledger](evidence/optimization/reliability/README.md) tracks evidence and remaining checks. [Draft #131](https://github.com/Artificial-Source/Junban/pull/131) contains the independently reviewed follower and task detail corrections (`48bb1f9`, `a34857b`). A Playwright run on the baseline server reproduced five stale or hidden discussion and relation states. The fifth case also exposed lost focus after the initial fix. The initial SQLite differential checks agreed for all 2,056 page comparisons and 24 event byte totals.

- [x] Run baseline storage and frontend checks, challenge the proposed fixes and isolate build contention. The storage suite passed 432 tests. The baseline frontend run timed out once under compilation load. All 35 panel tests passed on each revision without competing builds at the unchanged timeout.
- [x] Resolve the four Rust alerts and a yanked transitive release separately. [Draft #132](https://github.com/Artificial-Source/Junban/pull/132) updates the affected Rust lock entries and distribution witnesses at `8fab2fc`. CI supply-chain verification passed there. The first paired comparison with 95ac2ce uses identical original lockfiles. The final integrated comparison separately includes the reviewed dependency changes.
- [x] Follow up the storage review. [Draft #133](https://github.com/Artificial-Source/Junban/pull/133) at `ee7aa39` protects edits and deletions during reversal, preserves the recurring successor on Undo and removes it on Redo. All eight new cases failed before their respective corrections. All 48 selected tests passed. The database reviewer rechecked both findings.
- [x] Challenge temporal coverage. At `2f5fafb`, an explicit leap-year sequence and an exact randomized day assertion strengthen the monthly test. The temporary defect survived the original suite, failed the new example and was removed. The restored suite passed 24 tests. The same maintenance branch removes two obsolete lint exceptions at `46cdd36`.
- [x] Correct the inherited Linux update test selector without changing the product. [Draft #135](https://github.com/Artificial-Source/Junban/pull/135) at `5a23b66` passed 47 package-driver tests and release review. The [installed Linux trial](https://github.com/Artificial-Source/Junban/actions/runs/52443424499/job/162231895437) passed both recovery paths on this branch.
- [x] Challenge automation outcomes. [Draft #136](https://github.com/Artificial-Source/Junban/pull/136) combines `38df6b8` and `0c2f541`. Missing JSON now reaches the bounded recovery path. MCP preserves the requested URI and compares canonical IDs. Both tests failed before correction. The isolated CLI suite passed 19/19 and the stdio suite passed 20/20. Independent API review passed.
- [x] Start combined verification at [346e3da](https://github.com/Artificial-Source/Junban/commit/346e3dabbe0471e42686b930e56c46686b01e306). Include [Rust maintenance #134](https://github.com/Artificial-Source/Junban/pull/134) and the two candidate SQLite changes. Keep security pins and evidence independent. A workspace interruption after the 896-test frontend run required resuming locked builds and repeating the complete check.
- [x] Correct two integration findings. Keep focus in the discussion after remote removal at `5b4d5f7`. Prevent an unkeyed ambiguous host policy update from overwriting a later operator change at `ad088be`. Target [95ac2ce](https://github.com/Artificial-Source/Junban/commit/95ac2cee8c89f3d9b2e0c4bf4c4cdf454eeb95eb) for the original cohort. Start a fresh optimized build for the changed Rust code.
- [x] Build the server, host, CLI and MCP with the unchanged locked release profile. Publish the stopped 240, 25,000 and 100,000 task profiles once. At `95ac2ce` the final frontend check passed 898 tests and all repository checks. QA build, Rust format, plugin code generation, Clippy and 1,678 applicable locked tests passed. The isolated retry test also passed. Clean conformance matched all four surfaces, then owner recovery and the five browser witnesses passed.
- [x] Saved the requested pause checkpoint. The full Playwright run stopped after case 153 of 288 with four observed failures. See the [checkpoint](evidence/optimization/reliability/README.md#pause-checkpoint). The paired release comparisons were outstanding at the pause and are recorded above. Keep SQLite candidate `ac798b9` experimental and retain the hosted memory hold.
- [ ] Keep the exact-reference check open. It also failed on starting main. Standalone guest locks and reference signing are owned by #128. Preserve retained artifacts.

Revert each independent change on its own branch if its tests or measurements fail. Do not migrate a profile, change a threshold, or replace an approved screenshot for this work.

## Purpose and user-visible outcome

Junban will remain the same local-first task manager visually and functionally, but its shipped runtime will no longer depend on Node.js. The primary result is a small, fast native Rust server for Tailnet/web use. The same Rust domain and storage authority will also power the Tauri desktop app, native CLI, MCP server, AI orchestration, reminders, backup/restore, and portable plugin host.

A finished rewrite means:

- the approved React design is visibly unchanged;
- the Tailnet/web server, desktop app, CLI, and MCP surfaces work;
- one SQLite database is the sole live source of truth;
- Markdown is supported through import/export rather than a parallel live backend;
- all shipped backend and integration runtime code is Rust;
- Node/pnpm are development and frontend-build tools only;
- optional AI, voice, and plugins do not inflate the default runtime when unused;
- the legacy supported feature set is accounted for by an acceptance checklist;
- optimized builds demonstrate a large, repeatable reduction from the legacy memory baseline;
- every phase is validated, documented, reviewed, and committed before the next begins.

## Baseline and evidence

The retired implementation is private and archived as `Artificial-Source/Junban-legacy`; the local reference checkout is the sibling `Junban-legacy` directory at commit `5e2b2b5adc865f401843c5030285293c5fabccc5`. It is a visual and behavioral reference, not an implementation dependency.

On 2026-07-28, both servers were measured on the same Linux host with empty fresh SQLite data and optimized frontend assets:

| Process                      | Warm cgroup memory | Purpose                                     |
| ---------------------------- | -----------------: | ------------------------------------------- |
| Legacy Junban Tailnet server |         179.25 MiB | Rewrite baseline                            |
| Kessai optimized Rust server |          13.45 MiB | Feasibility comparator, not a Junban target |

The legacy server kept a launcher and a TypeScript/Node server process resident. Full methodology is in `evidence/baseline-memory.md`. Frontend migration evidence is in `evidence/frontend-preservation-map.md`; plugin runtime research is in `evidence/plugin-runtime-research.md`.

Phase 1's final five-sample optimized run measured 8.79 MiB median / 9.23 MiB maximum warm cgroup memory and 9.41 MiB maximum peak. The final hosted-server budget is frozen at 24 MiB maximum warm and 32 MiB peak under the exact Phase 1 protocol. Same-commit warm-median variance may not exceed the larger of 15% or 1 MiB without an idle-host rerun; per-phase median growth above the larger of 20% or 2 MiB requires measured explanation and explicit acceptance. Phase 9 must pass the same protocol and ceilings; explaining individual deltas cannot waive the final bounds. Every later phase records its memory delta, and an unexplained material regression blocks that phase. Final acceptance also requires no resident Node process.

## Product decisions already approved

1. The product remains named **Junban**. The fresh repository starts around `0.1.0`; “zero” is not a public codename.
2. The React interface and design are preserved. Rendering can be optimized, but visible changes require explicit approval.
3. Tailnet/web is the first priority. Desktop, CLI, and MCP are required completion surfaces.
4. Current supported product features are preserved, but old databases, API contracts, CLI output, MCP contracts, and plugins need not remain compatible.
5. SQLite is the only live database. Markdown is import/export compatibility.
6. AI and voice remain and should improve.
7. Plugins become sandboxed portable packages. Old plugins are not compatible.
8. Windows, macOS, and Linux remain supported.
9. The work proceeds in explicit, validated, cleanly committed phases. Replaced scaffolding is deleted.
10. The retired repository remains private and archived.
11. Implementation follows Google's code-health standard: make focused progress with simple, functional, maintainable code; do not pursue theoretical perfection or speculative abstraction.
12. Phases 2–10 proceed sequentially without pausing at phase boundaries. Phase 10 performs a final evidence-driven codebase, developer-experience and documentation audit before any separately approved release tag.
13. Turning daily backups back on makes a missing copy for today. Deleting the kept copies while daily backups stay enabled skips today, including after a restart. See the [backup guide](../../docs/backup-restore.md#automatic-daily-backups).
14. A busy refusal means the requested change did not run and is safe to retry. A later refusal must not hide a committed save or invite an unsafe replay. For restores, reserve room for the replacement before stopping the workspace.

## Scope

### In scope

- Rust domain model, application services, SQLite persistence, migrations, scheduler, and eventing
- Axum HTTP server and built React asset serving
- Tailnet-oriented loopback hosting, exact host allowlisting, authentication, token rotation, and multi-client consistency
- Exact React design preservation and frontend-only rendering optimizations
- Native CLI and MCP server over the same application semantics
- Rust AI provider clients, orchestration, tool execution, secret handling, and server-side voice adapters
- Browser-only voice and VAD code in the React frontend where the browser is the execution environment
- Wasmtime Component Model/WASI P2 plugin packages with Rust and TypeScript authoring paths
- Tauri v2 shell, tray lifecycle, Quick Capture, autostart, notifications, updater, and hosted-access controls
- Complete backup/restore plus task import/export including Markdown. [Automatic daily copies](../../docs/backup-restore.md#automatic-daily-backups) stay inside the profile; listing checks compatibility, while restore verifies the entire payload.
- Cross-platform packaging, accessibility, security, memory, performance, and release evidence

### Out of scope

- compatibility with legacy databases, backup envelopes, API payloads, command output, MCP tools, plugins, or updater lineage
- a second live Markdown database
- unrestricted native dynamic-library plugins
- a resident Node, Deno, or JavaScript plugin process
- native mobile apps, paid sync, collaboration, billing, or enterprise features from the legacy future roadmap
- native calendar OAuth integrations that were never shipped
- redesigning the interface without a separate explicit user decision
- copying legacy backend code merely to reduce initial effort

## Architecture

### Stable repository shape

Create crates only when their owning phase starts; do not generate empty crates for distant work.

```text
crates/
  junban-domain/       Pure entities, value objects, validation, recurrence and query rules
  junban-storage/      SQLite schema, migrations, repositories, backup primitives
  junban-app/          Use cases, transactions, idempotency, events, scheduler-facing ports
  junban-server/       Axum composition, auth, static UI serving, SSE, server binary
  junban-cli/          Native command-line client and local-owner coordination
  junban-mcp/          Native MCP stdio/HTTP adapter over application/client ports
  junban-ai/           Optional provider clients, orchestration and tool integration
  junban-plugin-sdk/   WIT contract/package types shared with plugin author tooling
  junban-plugin-host/  Optional Wasmtime runtime, created only after the measured spike
src/                   React frontend only
src-tauri/             Thin Rust desktop shell and native lifecycle integration
tests/                 Cross-surface and acceptance tests that do not belong beside a crate
docs/                  Canonical architecture, contributor, security and product docs, plus this plan and its evidence in docs/rust-rewrite/
```

`junban-domain` has no dependency on HTTP, SQLite, Tauri, Wasmtime, AI vendors, or frontend tooling. `junban-app` owns application semantics and transaction boundaries through explicit storage and event ports. HTTP, CLI, MCP, desktop, AI tools, and plugins must invoke these same use cases rather than reimplement rules.

Avoid creating a generic “shared” crate. A type belongs to the layer that owns its meaning. Public transport DTOs are not domain entities.

### One storage authority

At any moment, one process owns a profile's SQLite authority. A cross-platform owner lock and private runtime metadata prevent two Junban owners from starting over the same database.

- `junban-server` owns the database for hosted/headless use.
- The desktop app hosts the same server/application composition inside its Rust process; there is no Node sidecar.
- React uses one HTTP path in web and desktop builds.
- CLI and MCP prefer the active local server through its private endpoint metadata. Their phase will measure and choose a safe fallback for “no server running”: either starting the owner or temporarily acquiring ownership. They may never silently become a second owner.
- Explicit Quit closes listeners, scheduler, SQLite, and the owner lock in that order.

SQLite uses WAL mode, foreign keys, a bounded busy timeout, explicit transactions, and a single dedicated connection worker initially. Phase 1 measures this against a small pooled alternative before freezing the implementation. The invariant—not the helper crate—is frozen now: one writer authority, no connection held across arbitrary async work, and transaction completion before event publication.

### Domain and time semantics

Define distinct value types for:

- date-only local calendar values;
- UTC instants;
- local wall-clock times with an IANA timezone;
- recurrence rules with an original anchor;
- validated task/project/tag/section/plugin IDs;
- client-generated mutation identities.

A date-only value must never be shifted by timezone conversion. Timestamp recurrence preserves local wall time through DST and anchored monthly recurrence preserves the intended month-day behavior. These invariants receive property and timezone tests before Calendar or reminders are ported.

### Transactions, retries and events

Fresh contracts allow simplification, but ordinary reliability is not optional.

- Mutations accept a client-generated operation ID.
- A small durable receipt table prevents duplicate effects after network retries.
- Domain mutation, receipt, activity record, and durable outbox entries commit atomically.
- In-process consumers observe events only after commit.
- Multi-client updates use a revisioned event stream with reconnect/resync behavior; clients never rely on best-effort broadcasts as the source of truth.
- Reminder/plugin/AI side effects consume durable work and record completion so retries do not duplicate user-visible effects.

Do not copy the legacy backup replay and compatibility machinery. Implement only the guarantees required by the new contracts.

### HTTP and frontend contracts

The server exposes a versioned `/api/v1` JSON API with a consistent error envelope, request ID, error code, retryability, and field details. Streaming AI and live change notifications use bounded SSE; WebSockets are added only if a demonstrated bidirectional requirement cannot use HTTP plus SSE.

Rust request/response types are the contract source. Phase 1 evaluates and freezes an OpenAPI generation path, expected to be Rust schema derivation plus a checked-in OpenAPI document and generated TypeScript types/client. CI must fail on contract drift. Generated DTOs do not leak persistence rows into React.

The frontend keeps a fetch-only `src/ui/api` facade so components do not know transport details. There is no direct sql.js path or inline Vite backend.

### Hosted security

- Bind loopback by default.
- Require authentication on all non-health application endpoints.
- Permit only exact configured hostnames; no wildcard host trust.
- Store runtime metadata and local tokens in owner-only files or an OS secret facility.
- Support token rotation and bounded authentication lockout/rate limiting.
- Never invoke, install, or configure Tailscale. Display setup guidance only.
- Keep browser security headers, request/body limits, origin/host validation, redacted logging, and restore maintenance barriers.
- Define scoped automation credentials during the CLI/MCP phase rather than treating every client as full admin forever.

The public server security model receives a specialist review before Phase 1 closure.

### Optional subsystems and idle memory

AI provider clients, local voice engines, and Wasmtime are not initialized during ordinary task-server startup. Their configuration and dependencies live behind explicit feature/service boundaries and are loaded only when enabled.

The plugin phase compares:

1. lazy Wasmtime embedding in the owner process; and
2. an on-demand Rust `junban-plugin-host` process with private IPC.

The decision is based on default idle memory, first-call latency, steady plugin memory, crash isolation, capability enforcement, and cross-platform operability. No plugin enabled means no Wasmtime engine resident.

### Desktop composition

Tauri remains a thin native shell. It starts the same Rust server/application composition in-process and loads the same built React assets. Tauri commands are limited to native capabilities such as windows, tray, notifications, autostart, updater, secure secret access, and Quick Capture. Domain mutation does not bypass `junban-app` through ad hoc Tauri commands.

## Complete legacy feature acceptance inventory

The inventory is a verification checklist, not a mandate to preserve legacy implementation details. Each item receives a phase owner and at least one automated or manual acceptance case before final release.

### Tasks and organization — Phases 1–3

- create, read, edit, delete, complete, uncomplete and cancel tasks
- title, Markdown description, priority P1–P4, due date/time, deadline, someday flag
- estimated and actual minutes, dread level and default task settings
- projects, project icons/colors, archive behavior, sections and section ordering
- tags, assignment, filtering and labels management
- parent/subtask hierarchy, indent/outdent, inline subtasks and hierarchy-safe deletion
- task relations, comments and activity history
- drag/drop and explicit reorder
- bulk complete, delete, move, tag and update
- operation retry safety plus user-facing undo for supported mutations
- templates and template application
- natural-language quick entry and query parsing
- search, saved filters and advanced filtering
- recurring-task rule storage is established in Phase 2; occurrence generation and exact completion undo/reversal semantics ship in Phase 3

### Views and interaction design — Phases 1–4

- Inbox, Today, Upcoming, Someday, Completed and Cancelled
- project list and Kanban/board workflows
- Calendar day, week and month
- urgency/importance Matrix
- task page and task detail panel
- Filters & Labels and saved filter views
- productivity Stats
- sidebar, collapsed navigation, mobile drawer and bottom navigation
- Quick Add, global search, command palette and customizable keyboard shortcuts/chords
- desktop and mobile responsive behavior
- light, dark and Nord themes; accent colors; density/font preferences
- focus visibility, forced colors, reduced motion, contrast and screen-reader semantics
- drag/drop, virtualization where useful, loading skeletons, toasts and mutation feedback
- onboarding presets/theme/AI steps
- sound effects and completion animations

### Planning, motivation and time — Phases 3 and 7

- reminders, reminder recurrence, snooze/delivery tracking and notification settings
- daily planning and daily review
- weekly review and workload/capacity display
- Focus Mode
- Eat the Frog, Dopamine Menu and Task Jar
- Smart Nudges with configurable overdue, approaching-deadline, stale-task, empty-Today and overloaded-day rules; deferred first evaluation; periodic refresh; capacity input; and session-scoped dismissal
- timeblocking day/week layouts, 1–7 day columns, drag/create/move/resize
- TimeBlocks and TimeSlots, work hours, grid interval and default duration
- recurring blocks, replan unfinished work and current-block focus integration
- AI-assisted auto-scheduling when AI is enabled

Timeblocking becomes a first-party domain capability with the approved existing UI. The new plugin system may expose it through capabilities, but preserving the feature does not depend on arbitrary plugin-supplied React code.

### Data, settings and recovery — Phase 4

- one SQLite live database and forward schema migrations
- complete backup export, validation and atomic restore using a new format
- JSON, CSV and Markdown task export
- Markdown, plain-text, JSON and supported Todoist-style import where the legacy UI exposed it
- import preview and validation
- application, appearance, date/time, task default, sound, nudge and feature settings
- diagnostic/error log with secret and URL redaction
- hosted server setup, status, token rotation and exact hostname allowlist
- multi-client consistency and stale mutation recovery

### CLI, MCP and agent integration — Phase 5

- native task/project/tag/reminder and planning commands
- human output and strict machine-readable JSON modes
- discoverable shared tool catalog
- MCP tools, resources and prompts over persistent stdio and any approved HTTP transport
- exact ID handling, date/reminder rules and bounded errors
- one agent skill documenting when to use CLI versus MCP
- scoped credentials and no diagnostic text on machine stdout

Old command names and JSON/MCP schemas need not be preserved; the user workflow and feature reach must be.

### AI and voice — Phase 6

- optional AI chat with streaming responses
- persisted chat sessions, memories, custom instructions and daily briefing settings
- context injection from tasks/projects/schedule
- task, project, tag, reminder, planning and scheduling tools
- extraction, follow-up questions, priority suggestions, pattern/workload/organize/energy tools
- model discovery, timeouts, retries, cancellation and graceful provider failure
- OpenAI-compatible providers plus the shipped named providers: OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, DeepSeek, Gemini, Mistral, Kimi, DashScope, Groq and ZAI
- custom provider configuration and supported OAuth flows
- speech-to-text and text-to-speech abstractions
- browser, Groq, local and Inworld-style adapters where the legacy product exposed them
- push-to-talk, VAD, bidirectional voice mode and voice-call overlay
- cancellation that prevents late transcript/audio application
- API key and secret protection

Provider-specific support is verified against current official APIs during Phase 6; dead or superseded vendor contracts may be upgraded while preserving the user capability.

### Plugins — Phase 7

- portable package manifest, validation, hash/signature verification and compatibility range
- install, uninstall, enable, disable and failure containment
- manifest dependency IDs and semantic-version constraints; dependency-first activation; safe disable/removal rules for dependents; missing/incompatible dependency errors; and cycle detection
- explicit permissions and approval/revocation UI
- scoped task/project/settings/event/HTTP/logging capabilities
- plugin commands and event subscriptions
- isolated plugin settings and key-value storage
- declarative panels, views, status items and structured actions rendered by trusted React components
- registry browsing/search and package installation
- Rust SDK and a real TypeScript build template
- reference plugins such as Pomodoro and automation/import examples
- resource limits, crash containment and cross-platform hostile-plugin tests

Arbitrary plugin React execution is intentionally replaced by declarative host-rendered UI. This preserves extension surfaces without reintroducing an unrestricted JavaScript runtime.

### Desktop and native lifecycle — Phase 8

- Tauri packages for Linux x64, macOS Intel/ARM and Windows x64/ARM where the platform toolchain supports them
- one in-process Rust server and one AppData SQLite authority
- tray lifetime, explicit Quit and close-to-tray behavior
- launch at login and hidden startup
- global Quick Capture window/protocol
- native notifications and reminder handoff
- hosted-access controls using the same local server
- secure updater flow and recovery behavior
- package/resource verification and no Node runtime artifact

### Product posture and release — Phases 9–10

- no account, telemetry or mandatory cloud service
- local-first defaults and private data paths
- accessibility and keyboard-only acceptance
- cross-platform source and package documentation
- checksums, SBOM and provenance/attestation for releases
- clear OS-signing truth
- clean fresh `0.1.x` release history

## Phase graph and acceptance contracts

The dependency chain is `0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10`. Small independent documentation or test work may run in parallel within a phase, but implementation phases do not overlap across an uncommitted boundary.

### Phase 0 — Repository and toolchain foundation

**Outcome:** a public, coherent fresh repository whose empty workspace is reproducible and whose rules prevent old architecture from returning.

**Completion evidence:** local acceptance, architecture approval, exact-head GitHub checks on PR #1, and public repository configuration are recorded in the Phase 0 evidence and retrospective.

Work:

- finalize this plan and baseline evidence;
- establish Rust 2024 workspace policy, formatter, lints, dependency/audit policy and reproducible toolchain; retain one minimal `junban-domain` crate so standard Cargo workspace checks operate on a real long-lived target rather than temporary scaffolding;
- establish React/Vite/Tailwind test/build tooling with Node used only for development;
- add minimal CI for Rust, frontend, docs and repository invariants;
- add architecture, security, accessibility, performance and contributor documentation skeletons;
- add a check that release artifacts cannot contain or launch Node/backend JavaScript;
- configure the new GitHub repository and make it public only after this phase passes.

Acceptance:

- `cargo fmt --all -- --check`
- `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings`
- `cargo test --locked --workspace --all-features`
- frontend format, lint, typecheck, unit-test and production-build commands
- docs link/format checks and `git diff --check`
- CI passes on the exact commit
- architecture review approves boundaries
- one clean commit: `chore: establish Rust rewrite foundation`

No product feature is claimed in Phase 0.

### Phase 1 — Hosted vertical slice and first native memory proof

**Outcome:** an optimized Rust binary serves the React shell and supports a complete authenticated task loop over one fresh SQLite database: health, create, list, edit, complete/uncomplete and delete. The Today/Inbox shell matches approved screenshots for implemented states.

Work:

- implement the existing minimal `junban-domain` foundation and create `junban-storage`, `junban-app` and `junban-server` only;
- freeze task/project/tag ID and date/time value semantics;
- implement schema v1, migration runner, owner lock and private runtime metadata;
- evaluate dedicated single SQLite worker versus a minimal pool and record the decision;
- implement versioned API/error envelope, generated frontend types and contract drift gate;
- implement loopback default, exact Host checks and security headers for every response; keep static shell/assets unauthenticated for fragment bootstrap; require auth on every `/api/v1` route except health; use authenticated fetch-based SSE; enforce body limits;
- implement operation IDs/receipts and post-commit event revision;
- port only the visual shell, themes, fonts/assets, Sidebar, Today, Inbox, TaskItem and minimum editor;
- add deterministic seed and memory/startup benchmark harness.

Acceptance:

- fresh install and restart preserve tasks;
- duplicate operation ID cannot duplicate a task;
- auth/host/body limits fail closed;
- two browser clients converge after mutation and reconnect;
- optimized release process contains no resident Node and no backend JS resources;
- same-host idle/warm/startup measurements compare with the 179.25 MiB baseline;
- before Phase 2, record and approve the numeric final hosted-server memory ceiling, exact workload/protocol, variance and regression rule that Phase 9 must pass;
- all eight deterministic legacy-derived Today/Inbox desktop/mobile light/dark comparisons in `evidence/phase-1-visual-baseline/` pass at threshold 0.2 and maximum 1% differing pixels; axe and structural checks pass separately; intentional visible differences require explicit user approval;
- Rust unit/integration tests, frontend checks, Playwright task smoke and security review pass;
- decision records cover SQLite worker and contract generation;
- one clean commit: `feat: deliver Rust hosted task vertical slice`.

After evidence, freeze the first native memory regression budget instead of inventing it in advance.

### Phase 2 — Complete task and organization domain

**Outcome:** the Rust server and preserved UI provide complete day-to-day task management without AI, plugins or native desktop dependencies.

Work:

- all Phase 2 task fields, projects, sections, tags, templates, hierarchy, relations, comments and activity; persist validated recurrence rules without generating occurrences or exposing incomplete recurrence controls before Phase 3;
- bulk actions, ordering, drag/drop contracts and undoable mutations;
- natural-language quick entry and search/query/filter engine;
- saved filters and Inbox/Today/Upcoming/Someday/Completed/Cancelled/Project/Task views;
- Markdown description rendering and import parsing boundaries;
- command palette and relevant keyboard interactions;
- frontend DTO cleanup so components import no legacy domain/runtime modules.

Acceptance:

- feature checklist rows owned by Phase 2 are automated; recurrence acceptance in this phase is limited to parser/API/storage round-trip, while occurrence generation and exact reversal remain Phase 3 gates;
- parser golden tests and property tests cover dates, priorities and invalid input;
- hierarchy/reorder/bulk operations preserve invariants transactionally;
- 10,000-task list/search/filter/mutation benchmark records p50/p95 and peak memory;
- screenshots and accessibility pass across light/dark/Nord and desktop/mobile representative scenes;
- API-contract and frontend review pass;
- one clean commit: `feat: complete Rust task management`.

### Phase 3 — Calendar, recurrence, reminders and planning

**Outcome:** temporal behavior, planning rituals, motivation features and first-party timeblocking work from the Rust authority.

Work:

- recurrence engine with anchored month behavior and exact completion reversal;
- Calendar day/week/month and Matrix;
- reminders, scheduler leases, snooze, delivery state and browser/native delivery port;
- daily planning/review, weekly review, workload capacity and stats;
- Focus Mode, Eat the Frog, Dopamine Menu and Task Jar;
- Smart Nudges for overdue, approaching deadline, stale, empty-Today and overloaded-day conditions, including per-rule settings, configured capacity, deferred/periodic evaluation and session-scoped dismissal;
- first-party timeblocks/timeslots, day/week views, recurrence, DnD/resize and replan;
- revisioned multi-client updates for scheduler effects.

Acceptance:

- timezone matrix covers DST, date-only values, month end and representative world zones;
- crash/restart and duplicate-delivery tests prove reminder idempotency;
- recurrence complete/uncomplete round trips exactly;
- Calendar, Matrix, planning/review, focus, nudge and timeblocking visual/a11y scenes pass;
- deterministic nudge tests cover all five rules, disabled rules, capacity boundaries, refresh and dismissal semantics;
- seeded temporal benchmark and idle scheduler memory delta are recorded;
- architecture/reliability review passes;
- one clean commit: `feat: add Rust planning and temporal engine`.

### Phase 4 — Data portability, backup, settings and hosted operations

**Outcome:** users can configure, host, export, back up and restore the new Junban safely.

Work:

- settings model and UI integration;
- JSON/CSV/Markdown export and supported import/preview workflows;
- versioned complete-backup manifest, SQLite online backup, checksum validation and atomic restore;
- restore maintenance barrier and rollback on failed apply;
- hosted-access status, allowed hostnames, token rotation and setup guidance;
- diagnostics/error log redaction;
- performance-safe data limits and malicious-input handling.

Acceptance:

- restore round-trip reproduces all authoritative tables and rolls back on injected failure;
- malformed/future/oversized artifacts are rejected before mutation;
- import/export tests cover Unicode, line endings and path traversal attempts;
- active requests cannot cross the restore barrier;
- hosted access remains loopback-only and Junban never executes Tailscale;
- storage/database and security specialist review passes;
- backup throughput, restore peak memory and post-restore memory are recorded;
- one clean commit: `feat: add Rust backup and hosted operations`.

### Phase 5 — Native CLI, MCP and agent skill

**Outcome:** native command-line and MCP clients reach the Phase 1–4 feature set without opening a competing database authority.

Work:

- freeze active-owner discovery and no-server fallback after a cross-platform spike;
- native CLI with human and strict JSON output;
- shared typed tool catalog mapped to `junban-app` operations;
- MCP tools/resources/prompts and persistent stdio lifecycle;
- scoped automation credentials;
- agent skill and setup docs.

Acceptance:

- CLI/MCP/web conformance runs the same operation corpus and compares resulting state;
- structured stdout is parseable and diagnostics use stderr;
- active-owner races cannot create two authorities;
- abrupt client/MCP termination does not corrupt state or retain the owner lock;
- command startup time, idle MCP memory and repeated-operation latency are recorded;
- API-contract review passes;
- one clean commit: `feat: add native CLI and MCP surfaces`.

### Phase 6 — Optional Rust AI and voice

**Outcome:** the existing AI and voice user experience works through optional Rust provider services with no idle cost when disabled.

Work:

- provider-neutral streaming model, provider registry and secure settings;
- current official adapters for approved providers and model discovery;
- chat sessions, memory, custom instructions, daily briefing and context assembly;
- shared tool execution through application services;
- timeout/retry/cancel and late-result suppression;
- server-side STT/TTS adapters in Rust and browser-only VAD/speech integration in React;
- voice-call lifecycle, push-to-talk and privacy controls;
- AI auto-scheduling integration with Phase 3.

Acceptance:

- disabled AI/voice changes default idle memory only within noise and opens no provider/model resources;
- mock-provider contract suite covers streaming, tool calls, retry, timeout and cancellation;
- provider secret redaction and untrusted model-output boundaries pass security review;
- Stop prevents late transcript, tool or audio effects;
- AI/voice UI screenshot and accessibility checks pass;
- enabled-session memory and stream latency are recorded separately from default memory;
- one clean commit: `feat: add optional Rust AI and voice`.

### Phase 7 — Portable capability-limited plugins

**Outcome:** users can install signed/hash-verified portable plugins authored in Rust or TypeScript without a resident Node runtime or unrestricted native code.

Work:

- versioned Junban WIT world and package manifest;
- measured lazy in-process versus on-demand Rust host spike and ADR;
- capability linker, memory/CPU/time/concurrency/output/network/filesystem limits;
- exactly one on-demand sibling host whose one Engine owns at most 16 activation-fenced serialized plugin runtimes, with independent parent/child one-plugin/four-total admission and counted bounded dependency invokes;
- strict `current_exe()` sibling discovery, cleared environment and exact private protocol-v2/Junban-product-version handshake before component bytes, with no product executable override;
- SQLite/AppService-owned desired state, epochs, health, retry/backoff, dependency propagation, events and receipts; `Loaded` precedes required resync/catch-up and same-epoch activation CAS; ordinary plugin-local trap/timeout/resource failure retains its attempt epoch and replaces only its Store/instance; child/session-fatal loss covers the complete selected max-16 graph with either zero or exactly one `Failing`, never multiple, using one operation identity and exactly one AppService mutation/SQLite transaction/global revision/bounded `plugin.health_changed` event/durable receipt to fence every selected plugin once at a new epoch before replacement. A triggered fence has the exact one plugin-correlated `Failing` + `CompileLoad`/`ChildFatal`, exact transitive selected `SkippedDependent` + `DependencyFailed` entries, and all other `LoadedSibling` + `SessionLost` entries; a Hello/idle/uncorrelated session loss without authorized plugin identity is triggerless with zero failing/skipped entries and all selections `LoadedSibling` + `SessionLost`. The session ID is generated before connect and remains canonical receipt authority; empty selection stays `Dormant` with no session/fence; attributable source/package failure retains plugin-local/package or compile/load authority; request/results/affected IDs remain sorted, unique and complete, and a later retry increments once again and retains its retry epoch through activation;
- package verification, compatibility, lifecycle, settings, KV and event delivery;
- dependency graph validation with semantic-version constraints, dependency-first activation, dependent-aware disable/uninstall, missing/incompatible dependency failures and cycle rejection;
- declarative panels/views/status/actions rendered by trusted React components;
- registry/store and permission UX;
- Rust SDK, TypeScript `jco/componentize-js` template and reference plugins;
- hostile-plugin and crash-containment suite.

Acceptance:

- no enabled plugins means no Wasmtime engine resident;
- denied imports, network, filesystem, oversized output, CPU loop and memory growth fail closed;
- component imports cannot exceed the approved manifest;
- dependency activation order is deterministic; missing/incompatible dependencies and cycles fail before activation; disabling/removing a required dependency cannot leave an active dependent;
- ordinary plugin-local trap/timeout/resource failure is same-attempt, retains that plugin's current epoch and replaces only its Store/instance while siblings remain active; protocol/transport/EOF/exit/worker/session loss and compile/load timeout or failure requiring child reap use one fail-closed atomic triggered or triggerless graph fence before replacement;
- one PID loads the dependency graph; 16/17 runtime bounds and four/fifth/same-plugin/nested saturation pass; exact triggered compile/load failure/timeout and plugin-correlated fatal protocol/runtime fixtures prove exactly one `Failing`, exact transitive selected `SkippedDependent` + `DependencyFailed`, and every other selected entry `LoadedSibling` + `SessionLost`; exact triggerless connect/spawn failure, Hello failure, idle exit and uncorrelated EOF/transport/worker/process/control fixtures prove zero `Failing`, zero `SkippedDependent`, every selected entry `LoadedSibling` + `SessionLost`, pre-connect canonical receipt identity and one epoch advance even before component bytes; empty selection stays `Dormant` without session/fence and attributable source/package failures retain plugin-local/package or compile/load authority; both variants mix durable `starting`/`active` selections and prove exact before/after epochs, per-plugin failure progression, no old-epoch material transition, and exactly one operation/AppService mutation/SQLite transaction/global revision/bounded `plugin.health_changed` event/durable receipt for the complete graph fence—not N envelopes; request/results/`AffectedIds.plugin_ids` are sorted, unique, bounded to 16 and complete; focused Packet B request/receipt/open/backup/restore/replay tests accept zero or one `Failing`, reject multiple and reject wrong role/cause shapes; whole-graph CAS, transitions, affected IDs, event and receipt roll back together on mismatch; exact replay returns the one receipt, a changed request conflicts, and no new event/schema/OpenAPI shape or migration is introduced; retry-epoch activation plus stale-frame rejection, compile/load reap, discovery rejection, sibling survival and Linux/macOS/Windows no-orphan behavior pass;
- Rust and TypeScript examples build and run on Windows/macOS/Linux;
- default, Rust-plugin and TypeScript-plugin memory/cold-start evidence are separate;
- security review, threat model and adversarial tests pass;
- one clean commit: `feat: add portable Wasm plugins`.

### Phase 8 — Thin Tauri desktop and native lifecycle

**Outcome:** packaged desktop Junban uses one Rust process for application/server authority plus the platform webview, while retaining Quick Capture, tray and hosted access.

**Desktop startup recovery (owner approved on 11 December):** If a workspace window fails to open and Junban cannot close it, keep the current owner and offer only Restart Junban or Quit. Either action must finish closing the old windows before releasing the profile. The [Linux webview regression](../../src-tauri/tests/linux-webview.py) exercises both failures, replacement, and an external restore in the new process.

Work:

- Before wiring the shell, extract one hosted start/shutdown handle for the server executable, `LocalApiOwner` and Tauri. Keep the existing credential, worker and shutdown ordering; exercise the same lifecycle through each caller.
- Tauri v2 shell with in-process server composition;
- AppData paths, owner admission and renderer readiness;
- tray, close-to-tray, Quit, autostart and hidden startup;
- Quick Capture and native reminders/notifications;
- hosted-access settings and server lifetime;
- updater and package metadata;
- target-native installers and resource verifier.

Acceptance:

- desktop and hosted browser mutate the same SQLite database;
- closing to tray keeps configured hosting; Quit releases listener, DB and lock;
- abrupt parent death and relaunch recover without orphan authority;
- hidden login launch and Quick Capture work target-natively;
- package scan proves no Node executable, Node backend, sql.js or legacy sidecar;
- build `dist/` from the packaged revision and run `pnpm check:release-graph` before bundling it; do not reuse an unverified frontend build;
- desktop process-tree cold/warm memory and launch-to-interactive time are recorded;
- target-native package, install and launch smoke evidence passes for Linux x64, macOS Intel, macOS ARM64, Windows x64 and Windows ARM64;
- each supported installed package verifies that the server and `junban-plugin-host` sibling directory is writable only by the same OS principal that owns the installation or by administrator/elevated authority, using target-native owner/mode/ACL evidence; a less-privileged writer is an unsupported insecure installation with fail/stop guidance, not a supported lower-privilege boundary;
- an unavailable target may be omitted only through an explicit user-approved exception recorded before Phase 8 closes; the exception names the missing evidence and blocks release until the user separately approves releasing without it;
- architecture and native lifecycle review passes;
- one clean commit: `feat: deliver native Rust desktop`.

**Installed evidence by target.** [Desktop PR #36](https://github.com/Artificial-Source/Junban/pull/36) stacks on the final Wave 2 base `d64a294`. Its [exact-head verification receipt](https://github.com/Artificial-Source/Junban/pull/36#issuecomment-7370979597) identifies the tested SHA, the 13 ordinary checks and all five native `updater.json` witnesses. The table lists installed observations separately from what the owner must still witness. The third and final review round is complete. No user-session exception or release approval has been granted.

| Target                      | Installed observations                                                                                                                                                                                                                                                                                                                                                                           | Evidence still missing                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Linux x64 deb               | [Package job](https://github.com/Artificial-Source/Junban/actions/runs/46420686185/job/141855069716): native/browser shared tasks, trust/repair, backup/restore and visible signed upgrade including elevation and restart retries. Earlier [X11 lifecycle](evidence/desktop/linux-4066eca3-lifecycle.json) and [GNOME history](evidence/desktop/linux-4066eca3-gnome-history.json) also passed. | Actual OS login, physical microphone consent and physical-session visual/RAM confirmation.                                 |
| macOS Intel DMG             | [Package job](https://github.com/Artificial-Source/Junban/actions/runs/46420686185/job/141855069675): workspace on default profile, sibling trust/repair, signed refusal/cancel and visible upgrade.                                                                                                                                                                                             | OS login, global hotkey/capture, reminders, WK download/picker restore and microphone consent in a real user session.      |
| macOS ARM64 DMG             | [Package job](https://github.com/Artificial-Source/Junban/actions/runs/46420686185/job/141855069804): same native package and update checks as Intel.                                                                                                                                                                                                                                            | Same real user-session gaps as Intel.                                                                                      |
| Windows x64 per-user NSIS   | [Package job](https://github.com/Artificial-Source/Junban/actions/runs/46420686185/job/141855069323): real default-profile workspace, weak warning, exact ACL repair, restored plugin, signed refusal/cancel and visible upgraded PID 9212.                                                                                                                                                      | OS login and shortcut/notification delivery, physical window controls, microphone consent and private file-picker restore. |
| Windows ARM64 per-user NSIS | [Installed signed update on `ab834d1`](https://github.com/Artificial-Source/Junban/actions/runs/47045805415/job/144045332509): signature refusal and cancellation preserved both binaries and the task. Signed B opened a visible new workspace (PID 1808) with that task and the real `25:00` plugin contribution. The raw `updater.json` says `passed`.                                        | Same real user-session gaps as Windows x64.                                                                                |

Recorded owner decision: Wave 4 builds on the integrated desktop branch while evidence exceptions are pending. This is not release approval. Only the owner may accept specific remaining evidence gaps for Phase 8 closure; Phase 9 RC and release remain gated.

### Phase 9 — Integrated parity, hardening and release candidate

**Outcome:** every in-scope feature row is closed with evidence and the fresh Junban is a complete, honest release candidate ready for the final codebase audit.

Work:

- close the feature inventory and remove all superseded scaffolding;
- full cross-surface, accessibility, security, performance, recovery and portability pass;
- dogfood Tailnet/web first, then desktop, CLI, MCP, AI/voice and plugins;
- release packaging, checksums, SBOM, provenance and updater-signature policy;
- public setup, security, plugin-author, CLI/MCP and recovery docs;
- assemble the release candidate only after target-native evidence is complete; publication waits for Phase 10 and the separately approved release tag.

Acceptance:

- no unchecked in-scope inventory row or unresolved severe finding;
- optimized hosted server passes the exact numeric final memory ceiling and workload protocol frozen after Phase 1;
- no release path launches/requires Node;
- target-native package, install and launch smoke evidence is complete for Linux x64, macOS Intel, macOS ARM64, Windows x64 and Windows ARM64; any missing target requires the explicit user-approved release exception defined in Phase 8;
- release-packaging evidence re-verifies that the server and `junban-plugin-host` sibling directory is writable only by the installation owner or administrator/elevated authority on every supported target and retains fail/stop guidance for an unsupported less-privileged-writable installation;
- full screenshot/a11y set demonstrates approved design preservation;
- long-run and crash/recovery tests show no owner/process leaks;
- working tree is clean and all canonical docs match behavior;
- integrated final review passes;
- one clean commit: `chore: complete Junban Rust rewrite`.

### Phase 10 — Codebase excellence, DX and documentation audit

**Outcome:** the completed rewrite receives one fresh, evidence-driven audit of implementation quality, architecture, dependencies, tests, contributor experience, documentation and operational maintainability. Verified high-value improvements land without redesigning the product or starting speculative framework work. The resulting tree is ready for a separately approved first release tag.

Work:

- create a fresh whole-repository map covering ownership, dependency direction, concurrency boundaries, public contracts, generated code and runtime entry points;
- before any Phase 10 refactor and again after all accepted fixes, record a reproducible Rust shape inventory of crates and modules; handwritten production, handwritten test and generated lines of code; dependency and reverse-dependency edges; trait required-method counts; public and crate-boundary documentation gaps; unsafe, lint-allow and panic sites; function and test spans; focused compile and test timings; and git churn and co-change hotspots;
- use files with at least 2,000 production lines, functions with at least 200 lines, tests with at least 250 lines, traits with at least 40 required methods and top-decile churn as discovery triggers. These are triage signals, never automatic split or failure thresholds. Give every trigger and every generated-code exclusion a stable finding-ledger disposition with evidence;
- freshly revalidate, rather than pre-judge, the broad `junban-app` `Repository`/`JunbanService` boundary; the triplicated `junban-storage` forwarding/`Command`/`run_worker` dispatch authority; and the large `junban-storage::plugin_ops`, `junban-server::routes` and `junban-server::tests_api` modules as possible mixed-owner candidates. They are pre-audit hypotheses, not confirmed final defects;
- refactor Rust shape only where evidence demonstrates mixed ownership, repeated multi-site edits or other change amplification, obstruction for narrow consumers, review or navigation cost, or focused build/test friction. Do not split solely to reduce line counts. Do not add a crate, trait or abstraction unless it reduces a demonstrated cost while preserving behavior, dependency direction, performance and test protection;
- inspect production Rust and React for dead or superseded paths, needless duplication, unclear ownership, unsafe assumptions, panic/error behavior, hidden global state and avoidable complexity;
- audit direct dependencies, enabled features, advisories, licenses, duplicate versions, binary contribution and optional-subsystem isolation; remove only dependencies or features whose value is not demonstrated;
- assess test effectiveness, flake history, fixture duplication, slow suites and uncovered high-consequence invariants; add or simplify tests where evidence shows value rather than chasing a cosmetic coverage number;
- dogfood a clean-clone contributor journey from setup through first focused change, local checks, debugging, contract generation, benchmarks, plugin authoring, CLI/MCP use and release rehearsal;
- verify every canonical document, command, example, architecture diagram and troubleshooting path against the finished product; remove stale planning language and duplicated authorities;
- review CI duration, cache behavior, diagnostics, artifact retention and release operations for reliable feedback without weakening gates;
- rerun the final optimized memory, startup, seeded performance, accessibility, security, recovery, package and cross-surface evidence after all accepted audit fixes;
- maintain a stable finding ledger. Fix verified material issues; reject or defer speculative polish with reasons.

Acceptance:

- the evidence contains reproducible start and end Rust shape inventories with every required measure, plus a stable disposition for every discovery trigger, generated-code exclusion and named pre-audit candidate;
- every landed structural change identifies the demonstrated cost it reduces; no line-count-only split or speculative crate, trait or abstraction lands, and behavior, dependency direction, performance and test protection remain intact;
- a clean checkout on each supported development platform can follow the documented setup and reach the nearest focused checks without hidden machine state;
- all runtime entry points, ownership boundaries, generated artifacts and optional feature-loading rules have one documented authority and match implementation;
- no superseded implementation, unexplained production dependency, unresolved advisory, unapproved license, accidental runtime Node path or material dead code remains;
- tests cover every verified high-consequence gap found by the audit, while redundant or flaky coverage is simplified without reducing behavior protection;
- contributor, architecture, API, CLI/MCP, plugin-author, security, recovery, performance and release documentation is command-checked and task-oriented;
- CI and release rehearsal complete with actionable diagnostics, exact artifact identity and no weakening of Phase 9 gates;
- the Phase 1 hosted-memory ceiling, final seeded latency budgets, package checks and no-resident-Node invariant still pass after accepted fixes;
- the finding ledger has no unresolved severe or material issue; an integrated final reviewer approves the changed delta, with a specialist checkpoint added only if a discovered issue creates a distinct severe-risk domain;
- one clean commit before the separately approved release tag: `chore: complete Junban codebase excellence audit`.

Phase 10 remains the bounded final audit after Phase 9. “Take the codebase to the next level” means measurable improvements to correctness, clarity, feedback speed, onboarding and operational confidence—not an endless refactor, a line-count exercise or a theoretical perfection project.

## Phase-level validation policy

Run nearest checks first. The expected mature command families are:

```bash
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-features
cargo audit
cargo deny check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

Exact package scripts are established in Phase 0. Do not claim commands that do not yet exist or were not run.

Runtime evidence always uses optimized release binaries. Measure cgroup memory when available plus RSS/PSS/process tree, startup-to-health, first UI interaction, warm steady state, seeded workload latency and peak memory. Record OS, toolchain, commit, data size and exact command. Development servers are not authoritative memory evidence.

## Decisions frozen now

- fresh repository and history;
- exact visible design preservation;
- Rust for all shipped backend/runtime logic;
- React frontend and build-only Node;
- Axum-style versioned HTTP boundary shared by web and desktop;
- one SQLite live authority and no live Markdown backend;
- one application-service semantic core for every surface;
- Tauri in-process Rust server, not a packaged Node sidecar;
- durable mutation identity and post-commit events, implemented more simply than legacy;
- Wasmtime Component Model/WASI P2 plugin contract;
- declarative plugin UI instead of arbitrary React execution;
- timeblocking preserved as a first-party capability;
- optional subsystems lazy by default;
- phase-by-phase validation and clean commits.

## Decisions deferred to measured spikes

1. Dedicated SQLite worker implementation versus a minimal pool (Phase 1).
2. OpenAPI/type-generation tool choice, while Rust remains contract authority (Phase 1).
3. SSE event-log retention and resync window (Phase 1–2).
4. CLI/MCP no-server owner strategy (Phase 5).
5. OS keyring versus encrypted private secret file for headless/desktop parity (Phase 4/6 security spike).
6. Lazy in-process Wasmtime versus on-demand Rust plugin-host process (Phase 7).
7. Provider libraries and local voice engines after current official API verification (Phase 6).
8. The numeric final RAM ceiling, exact workload/protocol, allowed variance and regression rule; these are deferred only until Phase 1 evidence and must be frozen before Phase 2.

Each spike has a timebox, benchmark, threat-model note and ADR. A spike cannot leave two production implementations.

## Recovery and rollback

- Every phase starts from a clean committed predecessor and ends in one clean commit.
- Before the first public release, a failed phase is reverted as a commit or corrected on its branch; unfinished partial behavior is not merged.
- SQLite migrations are forward-only within a release. Before applying a migration, create and verify a recoverable backup. A failed migration leaves the original database authoritative.
- Restore and migration tests use private disposable directories, never shared `/tmp` paths or real user data.
- Owner-lock and process tests must kill the full process tree and prove listener/lock release before cleanup.
- Optional AI/plugin/desktop failures may be disabled without disabling ordinary task management.
- The private legacy repository remains historical reference only; rollback never means reviving its backend in the new tree.

## Review checkpoints

Use one dominant-risk reviewer at each phase gate:

- Phase 0–1: architecture/security
- Phase 2: API/frontend
- Phase 3: architecture/reliability
- Phase 4: database/security
- Phase 5: API contracts
- Phase 6: security
- Phase 7: security with an explicit plugin threat model; adversarial review if warranted
- Phase 8: architecture/native lifecycle
- Phase 9: integrated final review
- Phase 10: evidence-driven whole-codebase review; add one specialist only if a discovered issue has a distinct severe-risk domain

Track findings by stable ID as open, fixed, rejected or deferred with reasons. A severe unresolved finding blocks the phase.

## Progress

- Linux installed backup investigation: five CI failures ended before the restore picker; the same package executable passed on retry. Zero failures in eight constrained private-X11 runs or [twelve hosted reruns](https://github.com/Artificial-Source/Junban/actions/runs/47856826092). The underlying intermittent cause remains unknown. Capture scoped AT-SPI errors and authenticated backup request/response progress on the next failure; retain the file and restore gates and their existing deadlines.
- Linux installed backup cause: on WebKitGTK the shell starts the bound blob download, while the page registers that blob address with WebKit's network process by a separate route. When the download request arrived first WebKit failed it as not found (`WebKitBlobResource` 1) and Settings showed “Couldn’t create the backup”, as in [this hosted failure](https://github.com/Artificial-Source/Junban/actions/runs/48001390122/job/147257099167) after HTTP 200. Private X11 pinned to one core beside a busy loop reproduced it in 11 of 14 runs. The page now reads one byte of the blob back before asking the shell to start the download; that read queues behind the registration. Twelve starved runs with that read had no backup failure; one timed out later, waiting for the restored task after restart. The shell prints the failed download step and WebKit's error class to stderr. Two other suspects did not match: an 800 ms delayed click proof never reached the server, and a one-slot storage queue passed.
- [x] User scope and repository transition decisions recorded.
- [x] Legacy repository made private and archived.
- [x] Fresh repository created privately pending coherent foundation.
- [x] Legacy memory baseline and same-host Rust comparator measured.
- [x] Frontend preservation map completed.
- [x] Plugin runtime research completed.
- [x] Independent plan-gate review approved after `PLAN-001`–`PLAN-003` were fixed.
- [x] User approved this plan and explicitly requested simple, functional, non-overengineered implementation.
- [x] Phase 0 implementation, validation, architecture review and exact-head CI.
- [x] Phase 1 implementation, validation, dogfood, benchmark, review and protected delivery through PR #5.
- [x] Phase 2 context, behavior, UI, dependency, validation and database plan approved.
- [x] Phase 2 domain model and invariant wave.
- [x] Phase 2 parser and transactional schema waves.
- [x] Phase 2 application, HTTP, React, scale, dogfood, review and delivery waves.
- [x] Phase 3 context, temporal authority, migration recovery, reminder fencing, timeblock/slot, bounds and visual-evidence plan approved.
- [x] Phase 3 temporal benchmark harness and five-sample release evidence recorded; `P3-FINAL-007` is fixed after the bounded analysis snapshot rerun passed every frozen latency and memory budget.
- [x] Phase 3 recurrence, reminder, planning, timeblocking, visual, accessibility, performance, review and delivery implementation.
- [x] Phase 4 settings, portability, backup/recovery, hosted operations, performance, dogfood and specialist acceptance; all `P4-DB`, `P4-SEC`, `P4-UI`, and dogfood findings are closed.
- [x] Phase 5 context, ownership, credential, catalog, MCP lifecycle, conformance and performance plan approved; `P5-PLAN-001` and `P5-PLAN-002` are closed.
- [x] Phase 5 Wave 0 dependency/ownership spike: `junban-cli`/`junban-mcp` crates, exact-pinned `rmcp 3.1.0` stdio features, versioned instance-matched runtime metadata, API-only `LocalApiOwner`, `junban status`, temporary MCP status probe, and focused regressions (see `evidence/phase-5-context-map.md`).
- [x] Phase 5 Wave 1 principal scopes: private hashed automation credentials, centralized pre-body route authorization, operator CLI `auth create|list|revoke`, OpenAPI/TS contract update, and completed security gate; `P5-SEC-001`–`P5-SEC-004` are fixed with focused ambiguity, parent-permission, Windows-ACL, and durable-replacement regressions in `phase-5-review-ledger.md`.
- [x] Phase 5 Wave 2 CLI session/catalog/commands: versioned 87-tool OpenAPI-bound catalog with exact result schemas, bounded HTTP request plans with idempotent retry, resumable token rotation, private atomic staged upload/download, generic `tools list`/`tool call`, ergonomic task/project/tag/reminder/plan/data/server commands, strict JSON parse errors, `docs/cli.md`, and focused catalog/executor/process regressions. `P5-API-001`–`P5-API-011` are fixed (see `evidence/phase-5-context-map.md` and `evidence/phase-5-review-ledger.md`).
- [x] Phase 5 Waves 3–4 MCP, conformance, performance, dogfood, API-contract review, and phase closure: all four surfaces matched one 17-revision digest, optimized automation passed every absolute/lifecycle/latency budget, `P5-API-012`–`P5-API-018` plus `P5-DOG-001` are closed, and the phase is one clean commit.
- [x] Phase 5 Wave 4 protocols frozen before measurement: 17-revision cross-surface corpus and fixed CLI/MCP latency, memory, lifecycle, ownership, secrecy, cleanup, and no-Node acceptance budgets; local-owner CLI dry run passed every corpus operation/error assumption.
- [x] Phase 6 legacy/current context and official provider/local-browser dependency research completed; four provider wire families, exact lazy local-voice pins, schema/settings/secrets/tool/cancel authority, interface scenes, and disabled/enabled release budgets are frozen in `evidence/phase-6-context-map.md`. The high-risk planning gate approved after `P6-PLAN-001`–`P6-PLAN-005` were fixed.
- [x] Phase 6 Wave 0 dependency/contract authorities: lazy provider client/SSE/error/cancel foundation in `junban-ai`; exact-pinned browser-only Whisper, Kokoro, Piper, and VAD packages behind dynamic workers; bounded hash-verified OPFS admission with same-origin support assets; and sixteen immutable legacy-rendered AI/voice authorities.
- [x] Phase 6 Wave 1 schema-v6 persistence and secret authority: typed `AiSettings`/`VoiceSettings`, atomic v5→v6 AI tables/quotas, crash-valid approval/run transitions, bounded bidirectional restore validation, private receipt-first `ai-secrets.json`, restore credential clearing, focused failure-injection coverage, and approved database gate with `P6-DB-001`–`P6-DB-007` fixed (see `evidence/phase-6-wave-1.md` and `evidence/phase-6-review-ledger.md`).
- [x] Phase 6 Wave 2 provider runtime: one domain-owned preset authority, approved named providers over four wire families, lazy model discovery/retry/cancel/redaction, bounded provider-neutral speech contracts, and deterministic loopback fixture coverage (see `evidence/phase-6-provider-adapters.md`).
- [x] Phase 6 Wave 3 orchestration/tools/API complete, including durable chat, approvals, dispatch recovery, daily briefing, edit/retry/regenerate, and the exact-head security/API gate.
- [x] Phase 6 Wave 4 preserved React AI/voice implementation: canonical lazy chat/settings, browser/cloud/local speech, half-duplex call UX, exact-manifest local workers, sixteen immutable visual comparisons, browser functional coverage, axe/keyboard coverage, and the integrated frontend/accessibility gate are complete; `P6-W4-REV-001` and `P6-W4-REV-002` are fixed.
- [x] Phase 6 Wave 5 closure. Exact optimized browser dogfood and real local-voice inference pass; `P6-DOG-001`–`P6-DOG-004` and final security finding `P6-FINAL-SEC-001` are fixed; disabled matched-release, enabled local-mock, schema-v6 conformance, full validation, dependency audit, and final security recheck pass; the phase is one clean commit.
- [x] Phase 7 Wave 0 host-placement gate: temporary `tools/phase7-host-placement` probes compared protocol-only / lazy in-process / SDK-parent-plus-child with real Rust + pure TypeScript components, actual import inspection, fair warm/peak/cold selection, trap/CPU/memory/in-flight-child-crash/recovery/cleanup containment, exact byte/hash binding and cgroup evidence. The clean idle five-sample campaign and focused architecture recheck closed `P7-ARCH-001`–`004` and accepted `on_demand_child_host`. Historical projected active gates were later disproved and formally amended by corrected Slice 2E zero-swap evidence to Rust 91,678,720/131,328,000 bytes and TypeScript 692,418,560/806,824,960 bytes current/peak; ordinary no-plugin 24/32 MiB remains unchanged. See `evidence/phase-7-host-placement-adr.md` and `evidence/phase-7-host-placement.json`.
- [x] Phase 7 portable-plugin implementation (Waves 1–5). All waves are accepted; named findings are closed or explicitly disposed; the clean-candidate dogfood, performance, cross-platform, final-review, single-squash, and exact-head CI gates pass. Full closure: [`evidence/phase-7-outcome.md`](evidence/phase-7-outcome.md).
  - [x] Wave 1 SDK-first implementation subgate: production `junban-plugin-sdk` owns exact WIT/JBP1/JRI1/manifest/signature/capability/graph/component/protocol authorities; default server linkage is static-only with a matched feature-off baseline, and the superseded Wasmtime probe is deleted.
  - [x] Wave 1 SDK-first acceptance: `P7-PKG-001`–`003` and `P7-WIT-001`–`006` are fixed; focused package-security/API rechecks approve the exact SDK, consumers, protocol and frozen WIT. Clean commit `5d05eacbdfd9298eefc16c5b69f730cd2f05494e` parent evidence passed all five-sample matched gates: default warm 8.6484 MiB median/9.5312 MiB maximum, 9.5820 MiB maximum peak, 0.3868 MiB below feature-off median, one process and complete cleanup. Schema v7 is authorized. Runtime host, routes, UI, registry artifacts, and reference plugins have not started.
  - [x] Wave 1 persistence Slice A: schema v7 and all ten normalized plugin tables, direct SDK authority reuse, verified pre-v7 snapshots, transaction-last commit semantics, strict normal-open/backup/restore validation, and restore disable/reverify/epoch/cursor sanitization. Focused database review closed `P7-DB-001`–`005` and authorized Slice B.
  - [x] Wave 1 persistence Slice B and database gate: normalized lifecycle/trust/grant/settings/KV/dependency/cursor/invocation/health authority, AppService-owned atomic effects, exact terminal receipts, one-invocation fencing and private staged streaming package publication are integrated. Focused recheck closed `P7-DB-006`–`011` and approved Wave 1 persistence; see `evidence/phase-7-wave-1-slice-b.md`.
  - [x] Wave 2 plan and dependency-security checkpoint: `RUSTSEC-2026-0222` blocks the historical Wasmtime 45.0.3 spike line. Production keeps Rust 1.93 and selects exact patched 36.0.13 LTS with defaults off and no advisory exception. Replacement hostile/performance evidence culminated in passing exact amended-head Slice 2E run `31634972732`; focused final recheck reported no material finding and closes `P7-DEP-001` for the dependency/runtime evidence boundary. See `evidence/phase-7-wave-2-plan.md`.
  - [x] Wave 2 Slice 2A isolated child/protocol foundation: exact Wasmtime 36.0.13 is confined to `junban-plugin-host`; the SDK-owned strict protocol codec, one-component hash-bound compile authority, state/correlation fencing, bounded failures, protocol-only stdout, clean EOF/shutdown, and scrubbed absolute sibling-process harness pass. Later Slices 2B–2E supplied selective linking, guest execution, hostile containment, parent cleanup, and replacement optimized evidence, culminating in closure of `P7-DEP-001`; this historical Slice 2A checkpoint did not itself close the gate. See `evidence/phase-7-wave-2-slice-2a.md`.
  - [x] Wave 2 Slice 2A.1 private body implementation: checked-in WIT-parser-generated serde values/function adapters and neutral↔Wasmtime binding adapters, strict canonical JSON, exhaustive typed request/outcome/host-call mappings, kind/branch-derived frame/body hashes, fence-plus-entry context construction, standalone outcome kinds, protocol validation, exhaustive goldens/adapter round trips, and a permanent regeneration/WIT-SHA drift check are integrated. Load remains raw; cancellation is the only empty callback reply. No linker or guest execution was added. See `evidence/phase-7-wave-2-slice-2a1.md`.
  - [x] Wave 2 Slice 2A.1 focused API-contract recheck: `P7-API-001` is fixed; generated authority, strict canonical rejection, all 9 invocation and 11 host-call mappings, typed hashes/context, error/cancel semantics, adapters and WIT drift checks are approved. Slice 2B guest execution is authorized.
  - [x] Wave 2 Slice 2B.1 bounded selective sandbox: actual imports are revalidated against profile/grants; only exact imported Junban interfaces—with grants required for capability-bearing ones—and Rust's five individually linked frozen WASI interfaces exist; one limited serial Store/instance executes all nine generated-adapter exports with retained state and exact callback rendezvous/rejection. Retained zero-WASI TypeScript and Rust callback/grant tests pass with busy/active-control fail-closed and idle cleanup. See `evidence/phase-7-wave-2-slice-2b1.md`.
  - [x] Wave 2 Slice 2B.2 child containment: one watchdog owns exact 1,000/250-ms wall deadlines and epoch/cancel/drain ordering; failed/stopped Stores are destroyed before terminal/control acknowledgement and cleanly re-instantiated from retained compiled authority. Retained hostile Rust/TypeScript coverage proves fuel/CPU, memory/bulk-memory, core-table/host-resource, stack, output/log/stderr, forbidden imports, callback EOF/kill/races, replacement and cleanup; CI runs Rust containment plus the TypeScript failure/replacement path on Linux/macOS/Windows. The exact 30-second compile/load deadline remains protocol authority but is correctly owned by the later parent supervisor rather than falsely claimed child-local. See `evidence/phase-7-wave-2-slice-2b2.md`.
  - [x] Wave 2 child-runtime hostcall-fuel security correction: `P7-RUNTIME-SEC-001` found canonical ABI lifting could amplify 64/128-MiB guest strings/lists into native allocations before post-lift callback/output limits. Cross-platform calibration run `31008905408` rejected macOS `RLIMIT_AS`; every initial/replacement Store instead sets and reads back 4,464,640 bytes of Wasmtime 36.0.13 guest-to-host hostcall fuel before instantiation. All 11 imports/9 exports, maximum-valid/near-bound/oversized Rust lifts, the retained TypeScript bulk typed-array oversized-import argument, normalized failure, Store destruction, same-process replacement, empty diagnostics and optimized Linux evidence pass. Focused security recheck fixes `P7-PLAN-RUNTIME-001` and `P7-RUNTIME-SEC-001` and authorizes Slice 2C from that gate without changing WIT/WIT SHA, generated bodies, JBP1/JRI1, hashes, OpenAPI, dependencies or schema shape.
  - [x] Wave 2 Slice 2C planning corrections `P7-PLAN-2C-001`–`003`: the focused recheck closed the one-child/16-runtime and dual-admission topology, strict sibling discovery plus private protocol-v2/product-version handshake, and bounded real-owner Slice 2E harness findings.
  - [x] Wave 2 Slice 2C lifecycle planning recheck: the prior verdict at exact reviewed HEAD `442ebdd61e71a19a3e906b33b54bf7857ad555f8` remains **APPROVE** with no blockers for its reviewed authority; `P7-PLAN-2C-004` and `P7-PLAN-2C-004-EVENT-ATOMICITY` remain fixed and closed. Ordinary plugin-local trap/timeout/resource failure retains the current attempt epoch and replaces only that plugin's Store/instance. Child/session-fatal loss uses one operation identity and exactly one graph-fence AppService mutation/SQLite transaction/global revision/bounded `plugin.health_changed` event/durable receipt—not N envelopes—to advance every matching selected `starting` or `active` plugin exactly once and record only new-epoch `child-fatal`/`compile-load`, `child/session-lost`, or `dependency_failed` progression. Its one sorted unique max-16 canonical request/result list records exact epochs, health, cause, desired-enable outcome and dependency disposition; sorted `AffectedIds.plugin_ids` names every changed plugin. Whole-graph CAS, transitions, affected IDs, event and receipt commit or roll back together before replacement; exact replay returns the one receipt and a changed request conflicts. A later retry advances once again and retains its retry epoch through activation, so `starting` E→E+1 fencing followed by E+1→E+2 retry is intentional rather than double-counting.
  - [x] Wave 2 Slice 2C triggerless graph-fence plan correction: stable high finding `P7-PLAN-2C-005` is fixed by the written authority. A complete selected max-16 fence now has zero or exactly one `Failing`, never multiple. Triggered fences use exactly one correlated compile/load or child-fatal trigger, exact transitive selected skipped dependents and session-lost siblings; Hello/idle/uncorrelated session failures are triggerless and assign all selections session loss without false plugin blame. Empty selection remains `Dormant`, pre-byte nonempty failure still fences once, pre-connect session identity remains receipt authority, attributable source/package failures retain their authority, and all existing one-envelope/CAS/replay/progression rules remain. Focused planning recheck returned **APPROVE** at exact `f6183fd9ffdbe5879600cf7c071157e78e615ebb`; `P7-PLAN-2C-005` is fixed and closed.
  - [x] Wave 2 Slice 2C `P7-PLAN-2C-005` Packet B follow-up: commit `656e8431956dd3aebf7dc86029e5130beff930cd` makes request/receipt validators accept zero or exactly one `Failing` entry and reject multiple. Two focused tests and full storage validation passed. The focused database review returned **APPROVE** with no material issues after checking triggerless backup/restore/reopen, exact replay and fail-closed corruption handling. The supervisor may consume the API; no schema, DTO, event, OpenAPI or migration authority changed.
  - [x] Wave 2 Slice 2C Packet B lifecycle authority/database gate: typed due retry, activation completion, same-attempt failure and one-envelope graph fencing are integrated at `ae9cd24`. The focused database recheck approved exact `e573cfe` with no material issues; high findings `P7-2C-B-DB-001` and `P7-2C-B-DB-002` are fixed/closed. The accepted `656e843` follow-up adds the approved zero/exact-one triggerless authority without changing schema v7 or DTO/event/OpenAPI/migration contracts, and Packet C may consume these APIs.
  - [x] Wave 2 Slice 2C Packet A child and hostile-runtime/security review: private protocol v2/product/session framing, one Engine with at most 16 activation-fenced runtimes, independent per-plugin/four-total child admission, per-plugin Store/watchdog replacement, sibling survival, fatal cleanup and transfer/fuel/redaction authority are integrated at exact commit `651cf7530c951302be0e135143360706a42a9eac`. The completed single review inspected those boundaries and focused SDK/host/process tests and accepted that exact Packet A commit with no material security issues; no stable finding ID was created. Shared SDK framing codec commit `aa3e591` and parent-supervisor code are outside that exact review scope.
  - [x] Integrated Packet A/B exact-head remote gate: head `0f2f9b31633470dc75973fb15aef99ade354eafb` passed full CI run `31300532652` (Frontend/repository `93212480064`, release E2E `93212480099`, Rust `93212480101`, Rust supply chain `93212480103`, containment macOS `93212480105`, Windows `93212480137`, Ubuntu `93212480144`) and process-memory calibration run `31300530297` (Windows `93212474022`, Ubuntu `93212474036`, macOS `93212474038`). This closes only the former integrated Packet A/B CI pending statement; it does not establish a remote gate for the later Packet C1 head.
  - [x] Wave 2 Slice 2C Packet C shared-codec foundation: shared symmetric SDK framing codec extraction commit `aa3e591` is integrated and locally validated. It is not part of Packet A's exact review scope; the completed process-transport security review found no material codec issue, and exact pre-supervisor head `c9474bc` supplies a remote integration gate without expanding Packet A's focused review boundary.
  - [x] Wave 2 Slice 2C verified component-source port: commit `48ac139b0ad6109a1784d0ad2043916b80a16e00` is integrated and its focused security/integrity review verdict is **APPROVE** with no material issues. The parent supervisor may consume `AppService::open_plugin_component_sources`; static Linux/macOS/Windows path review and 13 focused source/package/normal-open/restore tests passed. The public hidden `OpenedPluginComponentSource::from_verified_package_file` constructor is trusted in-repository storage authority only and must not be called by the supervisor. No stable finding ID was created because the review found no issue.
  - [x] Wave 2 Slice 2C process-transport security review: initial transport at `cc23507` had no material codec issue. `P7-PC-SEC-001` remains rejected as a blocker because same-user Junban binary/filesystem control is outside the frozen threat model; supported Phase 8/9 packaging must verify that the server/host sibling directory is writable only by the installation owner or administrator/elevated authority, while a less-privileged writer is an unsupported insecure installation with fail/stop guidance. No descriptor-bound execution is claimed. Process corrections at exact `ddacfa2d65c4b4a373f8165f20033bad1ffbfc2f` passed focused security recheck with **APPROVE** and no material issues after all 18 focused tests passed; `P7-PC-SEC-002` and `P7-PC-SEC-003` are fixed and closed.
  - [x] Wave 2 Slice 2C process-owner correction: strict pre/post deadline checks and bounded 10-ms polling place send, acknowledgement, process exit and reader EOF under one 1,000-ms deadline; every failure kills, waits/reaps and joins, while success requires timely zero exit plus clean EOF. Trailing bytes, partial bodies, body-bearing terminal frames and malformed output are fatal. The focused recheck accepts exact `ddacfa2` for serialized supervisor consumption only.
  - [x] Wave 2 Slice 2C wakeable runtime driver and security correction: commit `6d0e94dc51cc9dae4ca835a5a3c2bbba71d4f200` adds bounded nonblocking runtime-frame/supervisor-command multiplexing. Initial medium finding `P7-WAKE-SEC-001` found forced or `Drop` closure could emit graceful. First fix `2ac281350aab551b1c1ab025bdea07d10baa4f08` remained open after a shutdown-overlap race; final correction `c9474bce9258dfe6072f2bc702f658d497be1be2` introduces monotonic `Open`→`GracefulInProgress`→`GracefulCommitted` CAS authority with forced CAS winners, a nonblocking admission critical section and RAII body-byte accounting. Focused security recheck returned **APPROVE** and fixed/closed the finding. All 35 focused tests passed in three full debug and one full optimized runs; paused-overlap passed 20 debug and 10 optimized repetitions. The driver is authorized for supervisor consumption. `P7-PC-SEC-002`/`003` and `P7-PLAN-2C-005` remain closed; `P7-PC-SEC-001` remains rejected under the explicit same-user/install-directory threat model.
  - [x] Wave 2 Slice 2C exact pre-supervisor driver remote gate: head `c9474bce9258dfe6072f2bc702f658d497be1be2` passed GitHub CI run `31310661503` with conclusion **SUCCESS**: Rust job `93237883593` **SUCCESS**; Release binary E2E job `93237883622` **SUCCESS**; Plugin host containment (windows-latest) job `93237883626` **SUCCESS**; Plugin host containment (ubuntu-latest) job `93237883627` **SUCCESS**; Frontend and repository job `93237883639` **SUCCESS**; Plugin host containment (macos-latest) job `93237883653` **SUCCESS**; and Rust supply chain job `93237883670` **SUCCESS**. Phase 7 process-memory calibration run `31310658785` also concluded **SUCCESS**: Calibrate plugin host (ubuntu-latest) job `93237877430` **SUCCESS**; Calibrate plugin host (macos-latest) job `93237877473` **SUCCESS**; and Calibrate plugin host (windows-latest) job `93237877480` **SUCCESS**. This proves integrated codec, verified source, process, storage and wakeable-driver behavior at the pre-supervisor boundary. The Rust job completed successfully beyond the former 20-minute interruption under the bounded 30-minute timeout, validating the `4fbd100` CI correction. This gate excludes the in-progress final supervisor, does not accept Slice 2C or Wave 2, does not close `P7-DEP-001`, and does not broaden any focused review verdict.
  - [x] Wave 2 Slice 2D planning gate: the initial exact-`08c42c5` review returned **REVISE** and closed only `P7-PLAN-2D-003`; the corrected authority then passed narrow focused API/planning recheck at exact `073f00d98dac4b9110ec028da01d0fb71eaa3ae3` with **APPROVED**, closing `P7-PLAN-2D-001`, `002`, and `004` and authorizing Slice 2D coding at that reviewed boundary.
  - [x] Wave 2 Slice 2D delivery persistence focused database recheck: exact `d641d69ac89436eb39624ca3eeca7dd6b90d795d` returned **APPROVED**. `P7-2D-DB-001` and `P7-2D-DB-003` are fixed/closed. The persistence part of `P7-2D-DB-002` is accepted, but the finding remains an open **REMOVAL BLOCKER** until server composition migrates and every legacy unwrapped API is removed.
  - [x] Wave 2 Slice 2D event converter focused API recheck: exact `ff76e01abec9fb7377210833a48e409d694b6b1b` returned **APPROVED**, closing `P7-API-2D-001`–`004` without accepting final callback composition.
  - [x] Wave 2 Slice 2D HTTPS focused security recheck: exact `71aad742cf33ab256a70142858b720146f7dc439` returned **APPROVED**, closing `P7-2D-SEC-001`. IPv6 answers are never usable; a request proceeds only through pinned validated public IPv4.
  - [x] `P7-PLAN-2D-005`/`P7-PLAN-2D-005-UUID` focused planning recheck **APPROVED** at exact `dbf63a58f38df245b0b62337b29c644b8054984c`, closing both and authorizing app/storage coding. Ordinary plugin query implementation at exact clean HEAD `dbb3700fa5459369633eb42b53723427244a6683` (implementation equivalent `aa31d9878937e4310752b0999aa222bec3a174f5`) then received focused database **APPROVE** with no material issues; callback composition may consume its APIs only with the required pre/post authority and grant checks and remains unaccepted.
  - [x] Wave 2 retention-loss correction: exact implementation `2b9172319a083ba0d8110f834d1fd7966b85a06f` adds only the receipt-backed nonserializable transition, passed focused database recheck with no material issue, and closes storage-side `P7-RLC-001`–`003`; exact current-session matching, graph-fence refresh, `P7-2D-DB-002`, callbacks, and Wave 2 acceptance remain composition work.
  - [x] Wave 2 callback/resync adapter security correction: exact `d58d33119ca3df456cdbd2c6ca15d07c4f326d21` passed focused security recheck and fixed/closed `P7-2D-ADAPTER-001`–`004`; callback tests 19/19 and resync tests 6/6 passed. This does not accept composition or Wave 2.
  - [x] Wave 2 transient-invocation planning correction: Activate/Deactivate/RenderSurface/ValidateSettings/CallService use one server-private nonserializable authority rather than relabelled durable deliveries. Exact frame/body, generation/session, grants, entry and nested ancestry are actor-owned; transient work creates no row/receipt/recovery and cannot use HTTP/effect/cursor/durable-KV paths. Focused API/planning recheck approved and fixed/closed `P7-PLAN-2D-006`/`P7-PLAN-2D-006-ACTOR` for planning only; implementation remains open.
  - [x] Wave 2 Slice 2C Packet C through Slice 2E and integrated acceptance: final supervisor security recheck, focused resync/database/callback/composition reviews, corrected zero-swap active-runtime evidence, and all named finding closures remain intact. Exact current-head CI run `31640217977` passed all ten jobs at `f6973c58d2309df7864a93f1f099d0f5cfbf5cdc`; the single final integrated security gate returned **APPROVE** with no material issue and accepts the supervisor, resync, Slices 2C/2D/2E, and Wave 2.
  - [x] Wave 3 server lifecycle/operator contract: product supervisor, signed registry, typed operator-only install/lifecycle/trust/grant/settings/contribution/command/action/event routes, exact idempotency/replay, and schema-v7 conformance with catalog 87 are implemented. Focused API-contract recheck accepts `P7-W3-API-001`–`004` as fixed. Final exact-head Phase 7 CI remains later.
  - [x] Wave 4 preserved Extensions/contribution UI: exact authority fences, scoped permission review, all plugin event invalidation, accessible uninstall confirmation, browser enable/disable, safe declarative contributions, plugin/frontend tests, TypeScript checking, and 13 immutable visuals pass. Focused frontend/accessibility recheck accepts `P7-W4-REV-001`–`005` as fixed; baseline PNGs are unchanged. Final exact-head Phase 7 CI remains later.
  - [x] Wave 5 protocol/recheck: [`evidence/phase-7-wave-5-protocol.md`](evidence/phase-7-wave-5-protocol.md) records SDK-owned typed source-manifest and permanent pack-sign-verify/public-checker tooling before ceremony, disposable-key preflight and public checks before one-time-key destruction, exact separate five-sample default/Rust/TypeScript corpora and byte budgets, and clean-candidate invalidation/single-commit/final-CI rules. `P7-W5-PLAN-001`–`003` are fixed and closed after the focused recheck approved the corrected protocol.
  - [x] Wave 5 implementation and Phase 7 closure: finalized signed references/registry, public-only checks, Linux/macOS/Windows reference and composition matrices, authoritative product dogfood, separate clean-candidate default/Rust/TypeScript reports, final security approval, docs/outcome, one squashed Phase commit, and exact-head final CI.
- [x] 2026-11-25: refreshed host build toolchains and removed all 34 baseline Rust vulnerabilities; [Wave 1 evidence](evidence/wave-1-refresh.md) tracks validation and the sole upstream maintenance exception.
- [x] Wave 2 quality integration: 56 fixes, one memory-attribution finding closed, eight explicitly deferred. The four-surface corpus, release/QA separation, immutable browser checks and native Linux/macOS/Windows CI passed. Frozen five-sample hosted maxima were 11.52 MiB warm and 11.88 MiB peak (ceilings 24/32). [Evidence, CI and carry-forward decisions](evidence/wave-2-quality.md); [stacked PR #35](https://github.com/Artificial-Source/Junban/pull/35).
  - [x] 2026-11-26: integrated packages A–D. All four optimized surfaces completed the frozen 17-revision corpus with identical normalized results; this is not the final CI or memory gate.
- [ ] Phase 8 closure: the native shell, shared in-process owner and installed-package checks are implemented. The [desktop evidence report](evidence/phase-8-desktop.md) records process-tree memory, interaction, native install, update and restart evidence; distinguish the exact PR check receipt from earlier package trials. The itemized real-user-session observations above, including physical Hyprland confirmation, remain open without an owner exception.
  - [x] Integrated the owner/authority, native shell, reminder and renderer slices. [Desktop implementation evidence](evidence/phase-8-desktop.md) records tested boundaries and distinguishes browser fixtures from native acceptance. The integrated reminder/owner/stream/storage checks (27), post-restore restart-only regression (1), production release graph (two entries), and renderer compatibility checks (23) passed. This milestone does not close the installed-package, update, or process-tree memory gates.
  - [x] On the corrected `a5d63521` deb, the installed Linux app shared tasks with a separate hosted Chromium session, preserved data and configuration across weak installation/repair, and exposed the warning in both workspace and Extensions. The [native matrix](evidence/desktop/native-matrix.json) separates observations from stand-ins and missing evidence. The hosted server independently stayed below its 24/32 MiB ceilings.
  - [x] [PR #36](https://github.com/Artificial-Source/Junban/pull/36): installed signed updates were witnessed on Linux x64, macOS Intel/ARM64 and Windows x64/ARM64. On ARM64 Windows, the real NSIS installer used a dedicated Explorer shell on the hosted input desktop only after physical consent; the fixture never started the successor. [Native package evidence and limits](evidence/phase-8-desktop.md) distinguish installed upgrade evidence from physical user-session checks. No runner exception was granted.
  - [x] The [five matched ordinary-package pairs](evidence/desktop/linux-webkit-gpu-shipped.json) measured **367.53 → 239.97 MB** median settled tree PSS on the private GNOME/NVIDIA compositor. Each corrected launch was under the owner's approximately 250 MB target (239.77–240.49 MB); both seeded rows were visible in every launch. This is not physical-seat proof.
  - [x] The corrected installed deb [moved Board cards](evidence/desktop/linux-webkit-x11-actions/c063650-article/frames.json) by dragging the article and by keyboard Move, with both the destination column and persisted section ID checked. The nested Move-button grip still fails as a drag source and is assigned to RC task triage. The private X11 wrapper's teardown returned `EPERM` after recording the interaction. Neither issue is represented as a clean end-to-end invocation.
  - [ ] Physical RAM confirmation and Hyprland window screenshots: **pending owner session**. The original [five Wayland launches](evidence/desktop/linux-a5d63521-seeded-wayland.json) measured 442.78 MB but did not record output power. The physical compositor subsequently reported `locked=true`. Do not unlock it. The [owner-session command](evidence/phase-8-desktop.md#final-focused-regressions) checks the lock before waking displays, runs the matching installed deb and turns the outputs off afterwards.
- [x] Everyday planning, backup rehearsal, plugin history and automation discovery are published in [stacked PR #37](https://github.com/Artificial-Source/Junban/pull/37) on the verified desktop base `d57404d`. Both guide-only weekly panels, the signed DST guest and five scoped MCP trials passed. Five hosted samples stayed within 24/32 MiB. [Product and merged Board checks](evidence/wave-4-product.md), [matched costs](evidence/product-measurements/summary.md) and [exact-head PR checks](https://github.com/Artificial-Source/Junban/pull/37/checks) are separate from Phase 8’s physical-session gates.
- [ ] Phase 9 implementation.
  - [x] The [106-row parity inventory](evidence/rc-parity.md) and [24 restore decisions](evidence/rc-parity-gaps.md) distinguish source coverage from candidate observations. On integrated source `f859369f2a`, the generated contract check, 36 workspace/nudge cases and six unsigned-provenance fixture cases passed. These are not R1–R6 receipts.
  - [x] `e310cfaa14` fixed the cold keyboard chord, mobile Install trap and unreadable forced-color labels. The [hosted observations](evidence/rc-screens/e310cfaa14/README.md) and [27/28 restored workflow result](evidence/rc-hardening/superseded/diagnostics-e310.json) belong to that build. The manual support report disappeared when the Settings dialog changed layout; canceling Clear did not erase the recorded errors.
  - [x] `e0223ed258` kept the active settings tab mounted on resize. All [28 production workflow cases](evidence/rc-hardening/superseded/workflows-e022.json) passed on the [new package inputs](evidence/rc-hardening/superseded/inputs-e022.json), as did 46 focused Rust cases. The private installed Board grip and timed capture both exited cleanly. This build still lost keyboard focus **after** installing Pomodoro in WebKitGTK; reaching Install on a phone did not prove Review permissions was reachable after installation.
  - [x] On `19095e143b78c5c89053cf3e447154288e13fd23`, [R1](evidence/rc-screens/19095e143b/README.md) passed, including post-install keyboard permission review and actual timer activation. [R2 and R3](evidence/rc-hardening/19095e143b/README.md) passed across the joined installed clients and two recovery profiles. Retain the first failed recovery input and its corrected harness `3d8d9bf260` separately. The audit will fix the blank-line rejection in edited native Markdown and repeat the affected transfer cases. Physical-session exceptions remain open.
  - [ ] [R4 on `19095e143b`](evidence/rc-performance/19095e143b/README.md) failed: the local-owner MCP exceeded 24 MiB settled in each of three samples, with a 27.1445 MiB maximum. Hosted, seeded and private desktop results do not waive the automation ceiling. Re-freeze any product fix before recording replacement measurements; keep both runs.
  - [x] Re-froze at `aaba4a721f2429fc21a2635af606c7be25768962` after sharing identical resolved response schemas between catalog entries and their MCP projection. Retained [builder attribution and wire hashes](evidence/rc-performance/0562655743-builder/README.md). Fresh [R1–R3](evidence/rc-hardening/aaba4a721f/README.md) passed on the [matched installer and clients](evidence/rc-packaging/aaba4a721f/linux-local-inputs.json): 325 named parity passes plus one intentional skip, four matching corpus digests, installed browser/CLI/MCP/GTK convergence, two-profile crash/restore and no surviving owner. None is a physical-seat claim.
  - [ ] [R4 on `aaba4a721f`](evidence/rc-performance/aaba4a721f/README.md) is held. Local-owner MCP now passes the absolute 24/32 MiB limits, but the raw **read-only** CLI workload grew its owner by 1.3593 MiB against 1.1391 MiB allowed; there was no SQLite or file-cache growth. The separate durable-state decision explained only its own write outliers. Neither that decision nor five private-GPU desktop launches (median 238.309 MB) waives the earlier raw failure. Both runs are retained; R6 and release are not cleared by this freeze.
  - [x] [Attribution controls](evidence/rc-performance/aaba4a721f/owner-attribution/README.md) found a bounded read working set and variable cgroup charge stock. Leave the read-only owner-delta exception open before release; only the owner may change the protocol. A separate decision authorized the [local R6 inspection](evidence/rc-packaging/aaba4a721f/linux-local-inspection.json) and [stacked review PR #38](https://github.com/Artificial-Source/Junban/pull/38) with that exception disclosed. This is not an R4 pass.
  - [x] [Round one](evidence/rc-hardening/a877006697/review.md) repaired inter-task Markdown blank lines and the two plugin glyph colors. [Actual keyboard checks](evidence/rc-screens/a877006697/README.md) on `a877006697` exposed a lost cold palette chord and clipping after late nudge insertion; neither failure was retried to obtain a pass.
  - [x] `f1f1f5e4b7` made saved bindings and first data part of startup readiness. The [joined R1 run](evidence/rc-screens/f1f1f5e4b7/README.md) passed the cold palette chord and rebound-key checks but exposed two test-driver defects. Six dialog cases selected two launch buttons and never reached their assertions. The provider scenario read the previous theme while the new selection was saving. `2b603c7a80` corrected those interactions without changing the runtime or reducing the assertions.
  - [x] Sealed `2b603c7a80f48ad9b3985ce9b253ff171540231f`. [Keyboard and restored workflows](evidence/rc-screens/2b603c7a80/README.md) passed the cold palette, rebound key, six dialog assertions and provider journey; the separate late-toast case remains open. The [four-surface corpus](evidence/rc-conformance/2b603c7a80/corpus.json), [installed shared workspace](evidence/rc-conformance/2b603c7a80/installed-shared-workspace.json) and [two-profile recovery](evidence/rc-hardening/2b603c7a80/owner-recovery.json) passed, including a successful fresh-fingerprint import with an inter-task blank.
  - [x] [R4 on `2b603c7a80`](evidence/rc-performance/2b603c7a80/README.md) met the hosted and seeded budgets and explained each of the three original raw MCP write outliers with the unchanged durable-state predicates. Its read-only CLI row was below threshold. Median settled installed desktop PSS was 244.173 MB across five private-GPU launches. This result does not reclassify the `aaba4a721f` read-only exception.
  - [x] [Local package inspection](evidence/rc-packaging/2b603c7a80/linux-local-inspection.json) verified all 75 assets, both ELF binaries and seven provenance fixtures. Round two found all 5 milestone, 16 adversarial and 9 quality findings from the first round repaired. Five new medium findings were assigned to the final bounded fix round; no further milestone review round is authorized.
  - [x] Final bounded fixes landed on `d2e26517f669e24dd71942041e666b76b98d5d51`. [Affected-row evidence](evidence/rc-hardening/d2e26517f6/README.md): 19 browser/axe, eight component and eight Rust cases passed, plus the installed copied-link guard with both draft types. Frozen `2b603c7a80` remains the source of the full R1–R4 rehearsal; its macOS runner-capacity cancellations were not converted to passes.
  - [x] Integrated the [three CI follow-ups](evidence/rc-closeout.md) at `fbaf173e5d`: deferred Focus Mode nudges, kept bounded shared-owner discovery separate from one-shot CLI contention, and switched the composition harness to release builds with per-call timings and unchanged deadlines. The Windows timeout cause is suspected, not established.
  - [x] [PR #38’s final verification](https://github.com/Artificial-Source/Junban/pull/38#issuecomment-7385552795) records 13 ordinary checks on the merge result and five native package rehearsals on `78c6d1614525d5c13230d1bcec749b79f71ada15`. This is the audit base, not release authorization.
  - [ ] [Open before release](evidence/rc-closeout.md): the read-only R4 exception and itemized physical-session observations remain open. Do not infer physical login, consent, heard audio or screen-reader speech; do not change the memory protocol without the owner's decision.
- [x] User requested sequential execution through a new Phase 10 without pausing at phase boundaries.
- [x] Phase 10 scope and release sequencing passed focused planning review.
- [ ] Phase 10 codebase excellence, DX and documentation audit.
  - [x] Captured the [before inventory](evidence/codebase-audit/before/README.md) on the immutable RC before changing product code. Rust accounted for 136,439 handwritten production lines, 104,418 test lines and 26,143 generated lines. The [discovery register](evidence/codebase-audit/ledger/README.md) distinguishes change candidates from generated exclusions and historical co-change; these are not 3,504 defects.
  - [x] Integrated the [Rust ownership cleanup](evidence/codebase-audit/rust.md), [retired renderer paths](evidence/codebase-audit/renderer.md), [dependency and guest build fixes](evidence/codebase-audit/dependencies.md) and [three clean contributor journeys](evidence/codebase-audit/contributor/README.md). The contributor trial found a real Windows restore failure that the RC had not exercised. After repairing the non-truncating flush, both Windows architectures passed normal and recovery-only storage cases; the x64 CLI, browser and restarted recovery-only server also passed. The [original failure and post-fix evidence](evidence/audit-closeout.md#windows-restore-a-defect-the-release-gates-missed) are distinct from final-head packaging or permission to release.
  - [x] Completed the [end inventory and stable-ID dispositions](evidence/codebase-audit/comparison.md): 19 fixed, 3,480 retained and five exception rows. Signed guest bytes, wire contracts, and all pre-existing image authorities matched the RC.
  - [x] Reran the [integrated closeout](evidence/codebase-audit/closeout.md) on the frozen audit product. The 250 MB desktop target was **not met**: 255.65 MB median. Keep this separate from the historical read-only owner-memory exception, unresolved speech-source decision, late toast and owner-only physical checks.
  - [x] Completed the independent review of `72424dc688`. The follow-up keeps an interrupted recovery copy from blocking the next restore: only the process holding the profile lock may discard an unpublished staging file. The [CI matrix](evidence/codebase-audit/contributor/ci.md) adds the storage library on Windows and macOS and requires positive evidence for both normal and recovery-only restore on Windows.
  - [x] Reduced the retained inventory to [summaries, digests and 371 non-co-change dispositions](evidence/codebase-audit/ledger/README.md). Public commands regenerate the scanner tables. A [matched desktop RAM comparison](evidence/codebase-audit/desktop-ram/README.md) found the RC and audit both above target (255.5 and 255.6 MB); the old RC package gained about 11 MB of predominantly file-backed PSS without changing its bytes.
  - [x] The new Windows storage suite exposed [a real named-time-zone defect](evidence/audit-closeout.md#windows-time-zones-a-defect-the-new-storage-job-found) as well as Windows-only fixture cleanup failures. The [audit verification addendum](https://github.com/Artificial-Source/Junban/pull/39#issuecomment-7393112877) ties the local evidence and workflow runs to their exact source revisions.
  - [ ] Release approval is separate. The [audit PR](https://github.com/Artificial-Source/Junban/pull/39) records exact-head checks and outstanding release decisions.
- [ ] Accessibility visual fixes for audit findings 1, 3, 5, 6, 7, 8 and 10 (priority label contrast, visible scheduling buttons, switches, selected rows, 24px targets, drag alternatives, error fills and month contrast) await owner approval of the visible changes; see the [before and after screenshots](evidence/proposals/a11y-visual/README.md). A seeded axe scene now scans light, dark and Nord with the WCAG 2.2 AA rules; its Label in Name findings remain open.

## Plan review ledger

- `P1-SEC-001` — **fixed**. Phase 1 now distinguishes unauthenticated static shell/assets from authenticated application APIs. Exact Host/security headers still apply globally; every `/api/v1` route except health requires bearer auth; SSE uses authenticated fetch rather than native EventSource.
- `P1-UI-001` — **fixed**. Eight legacy-rendered Phase 1 authority images freeze Today/Inbox at desktop/mobile in light/dark with a fixed clock, seed, viewport, and blocking diff tolerance. Rewrite-generated screenshots cannot silently replace them.
- Phase 1 focused planning recheck — **approved**. Both `P1-SEC-001` and `P1-UI-001` are closed with no remaining blocker.
- `P1-FINAL-LIFE-001` — **fixed**. SSE `forward_events` tasks now select on stream receiver closure, process shutdown cancellation, and broadcast work; `send_event` also selects on disconnect/shutdown while awaiting a full mpsc buffer so backpressured catch-up cannot hang shutdown; `main` cancels a process-wide `CancellationToken` when shutdown is requested before Axum drains in-flight responses; concurrent authenticated SSE connections are hard-capped at 64 per process with retryable `503 sse_connection_limit`. Dropped bodies and SIGINT/SIGTERM with an open SSE stream release forwarders and profile locks.
- `P1-FINAL-CONV-001` — **fixed**. React applies authoritative list snapshots monotonically by server revision, coalesces reloads to one in flight plus one follow-up, and upserts mutation results by task ID. Deterministic reversed-response and own-event-before-response tests pass.
- `P1-FINAL-GATE-001` — **fixed**. The authoritative five-sample report passes the frozen 24 MiB warm / 32 MiB peak ceilings and records exact variance/regression rules.
- `P1-FINAL-TM-001` — **fixed**. Bearer holders are untrusted for availability; the 64-stream nonblocking cap enforces that decision.
- `DOGFOOD-001` — **fixed**. Same-page connection fragments now authenticate and scrub without a forced reload; focused Playwright and real Tailnet retests pass.
- `P1-CI-VIS-001` — **fixed**. GitHub's browser runner resolved `system-ui` to DejaVu Sans while the immutable legacy authorities used Noto Sans. CI now checksum-verifies and installs the exact Ubuntu 24.04 Noto packages used for capture, asserts font resolution, and retains failure images for diagnosis; all eight visual comparisons pass remotely.
- `PLAN-001` — **fixed**. Added all five Smart Nudge behaviors and session dismissal semantics to the inventory, Phase 3 implementation and acceptance. Added plugin dependency constraints, dependency-first activation, dependent-aware disable/removal, missing/incompatible failures and cycle rejection to the inventory, Phase 7 work and acceptance.
- `PLAN-002` — **fixed**. Phase 1 must freeze a numeric final hosted-memory ceiling and exact protocol before Phase 2; Phase 9 must pass it and cannot waive it by explaining cumulative deltas.
- `PLAN-003` — **fixed**. Phase 8 and Phase 9 now require target-native package/install/launch evidence for Linux x64, macOS Intel/ARM64 and Windows x64/ARM64. Only an explicit recorded user exception can permit a missing target.
- Focused recheck — **approved**. The planning reviewer found no remaining blocker in `PLAN-001`–`PLAN-003`.
- Phase 10 planning review — **approved**. The final audit is bounded by evidence and stable findings, has observable DX/docs/quality acceptance, and precedes rather than follows the separately approved release tag. The later user-directed Rust shape round is additive acceptance work and cannot be omitted from Phase 10 closure.
- Phase 7 Slice 2C planning review — prior **APPROVE; no blockers** at exact reviewed HEAD `442ebdd61e71a19a3e906b33b54bf7857ad555f8`. `P7-PLAN-2C-001`–`003` remain closed. `P7-PLAN-2C-004` closes same-attempt plugin-local failure versus child/session-fatal graph fencing and the separate retry increment; `P7-PLAN-2C-004-EVENT-ATOMICITY` closes the one-operation/transaction/revision/`plugin.health_changed` event/receipt envelope, bounded canonical per-plugin list, sorted affected IDs, atomic whole-graph CAS, replay and conflict rule. That approval and its evidence remain intact; the later focused recheck at exact `f6183fd9ffdbe5879600cf7c071157e78e615ebb` approved and closed `P7-PLAN-2C-005` as recorded next.
- `P7-PLAN-2C-005` — **high/fixed and closed** at exact `f6183fd9ffdbe5879600cf7c071157e78e615ebb`. The complete selected max-16 graph fence has exactly two shapes: one correlated trigger plus exact skipped transitive dependents and session-lost siblings, or zero-trigger all-session-lost fencing when Hello/idle/uncorrelated session failure authorizes no plugin identity. Multiple failing entries and false blame are forbidden; empty selection stays `Dormant`; pre-byte failure still advances a nonempty selected graph once; pre-connect session receipt identity, attributable package/source authority and the existing one-envelope/CAS/replay/progression rules remain. Packet B follow-up `656e8431956dd3aebf7dc86029e5130beff930cd` implements request/receipt zero-or-exactly-one validation and triggerless backup/restore/reopen, exact replay and corruption rejection; two focused tests and full storage validation passed, and focused database review returned **APPROVE** with no material issues. The supervisor may consume the API; no schema, DTO, event, OpenAPI or migration authority changed.
- `P7-PLAN-2D-001`–`004` — **high/fixed and closed**. The initial exact-`08c42c5` review closed HTTP finding `003` and required delivery-hash/recovery, transcript/KV, and resync-tail corrections for `001`, `002`, and `004`. Narrow Slice 2D planning recheck at exact `073f00d98dac4b9110ec028da01d0fb71eaa3ae3` returned **APPROVED**, closed all four findings, and authorized coding at that reviewed boundary.
- `P7-PLAN-2D-005` — **high/fixed and closed** by focused planning recheck **APPROVED** at exact `dbf63a58f38df245b0b62337b29c644b8054984c`; it authorizes app/storage coding only and does not accept callback composition.
- `P7-PLAN-2D-005-UUID` — **high/fixed and closed** by focused planning recheck **APPROVED** at exact `dbf63a58f38df245b0b62337b29c644b8054984c`. Exact UUID octets, nil/non-RFC/version semantics, fixed 122-byte layout, MAC, and error mapping are preserved.
- Slice 2D persistence recheck — **APPROVED** at exact `d641d69ac89436eb39624ca3eeca7dd6b90d795d`. `P7-2D-DB-001` and `003` are fixed/closed. `P7-2D-DB-002` accepts persistence but remains an open **REMOVAL BLOCKER** for server migration and deletion of every legacy unwrapped API.
- Slice 2D converter recheck — **APPROVED** at exact `ff76e01abec9fb7377210833a48e409d694b6b1b`; `P7-API-2D-001`–`004` are fixed/closed.
- Slice 2D HTTPS recheck — **APPROVED** at exact `71aad742cf33ab256a70142858b720146f7dc439`; `P7-2D-SEC-001` is fixed/closed, IPv6 is never usable, and only validated public IPv4 is pinned.
- Supervisor recheck — final supervisor security recheck **APPROVED** exact `768671ed07cc55df902d525d757d8fb0f1eb0308`, closing `P7-2C-SEC-004`/`P7-2C-TEST-001`. EOF correction `71856e5` resolved the second prior Rust race. Exact integrated CI run `31640217977` later passed at `f6973c58d2309df7864a93f1f099d0f5cfbf5cdc`; the final integrated security gate accepts the supervisor, Slice 2C, and Wave 2.
- `P7-W5-PLAN-001` — **high/fixed and closed** after focused recheck approval. The Wave 5 protocol requires SDK-owned typed source-manifest/runtime-manifest derivation and permanent package/index pack-sign-verify/public checking before ceremony, proves it first with disposable external keys, and requires public-only ceremony checks before one-time-key destruction. Rust owns runtime-manifest canonicalization; JRI1 has no second canonicalizer.
- `P7-W5-PLAN-002` — **high/fixed and closed** after focused recheck approval. The protocol freezes five matched samples and separate corpora: default Phase 1 workload; at-most-one-runtime Rust Pomodoro 100-round then cleanup and automation 100-event/effect/replay at 91,678,720/131,328,000 bytes; TypeScript bounded bulk command/action only, no events, at 692,418,560/806,824,960 bytes. Linux cgroup-v2 zero-swap/file-only-reclaim/no-runtime-Node provenance is mandatory; scale 4/16 is functional/informational and no latency ceiling is invented.
- `P7-W5-PLAN-003` — **high/fixed and closed** after focused recheck approval. The protocol requires all executable source/locks/generated contracts/signed artifacts/include table/protocol/checkers in a clean candidate before authoritative evidence, defines applicable reruns and bounded result-only append exceptions, then requires docs/review, one squashed Phase 7 commit, and exact-head final CI.
- Phase 7 hostcall-fuel security recheck — **approved after fixes**. The recheck closes `P7-PLAN-RUNTIME-001` and `P7-RUNTIME-SEC-001` at that historical Slice 2C boundary. The replacement-CI/macOS gate is closed at `ce80dea`, the Packet B database gate is approved at exact `e573cfe` and `656e843`, integrated Packet A/B full CI and process-memory calibration passed at exact `0f2f9b31633470dc75973fb15aef99ade354eafb`, and amended-head Slice 2E closes `P7-DEP-001`. Later exact-head CI and the integrated security gate accept the process owner, wakeable driver, final callback/server composition, Slices 2C/2D/2E, and Wave 2.
- Phase 7 Packet A hostile-runtime/security review — **accepted** at exact commit `651cf7530c951302be0e135143360706a42a9eac`. The completed single review found no material security issues after inspecting protocol-v2/product/session framing, the one-Engine bounded-16 coordinator, child one-per-plugin/four-total admission, per-plugin Store/watchdog replacement, sibling survival, fatal cleanup, transfer/fuel/redaction authority, and focused SDK/host/process tests. No stable finding ID was created. This verdict does not cover shared SDK framing codec commit `aa3e591` or parent-supervisor code; the codec is integrated and locally validated as a Packet C foundation, the later process-transport review found no material codec issue, and exact pre-supervisor head `c9474bc` passed a remote integration gate without expanding the focused review. Packet C foundations are underway, not complete.
- Phase 7 verified component-source security/integrity review — **APPROVE; no material issues** at exact commit `48ac139b0ad6109a1784d0ad2043916b80a16e00`. Static Linux/macOS/Windows path review and 13 focused source/package/normal-open/restore tests passed, so the parent supervisor may consume `AppService::open_plugin_component_sources`. The public hidden constructor remains trusted in-repository only and must not be called by the supervisor. No stable finding ID was created because no issue was found. That source-port verdict did not itself accept the strict process owner, supervisor, Slice 2C or Wave 2; the independent process-owner gate later accepted exact `ddacfa2` for serialized supervisor consumption only.
- Phase 7 process-transport security review — initial transport `cc23507` had no material codec issue. `P7-PC-SEC-001` remains **high/rejected**, not fixed: same-user control of the Junban binary/filesystem account is outside the explicit threat model, so supported packaging instead must verify the server/host sibling directory is writable only by the installation owner or administrator/elevated authority; a less-privileged writer is an unsupported insecure installation with fail/stop guidance, not an in-scope attacker, and descriptor-bound execution is not claimed. Corrections at exact `ddacfa2d65c4b4a373f8165f20033bad1ffbfc2f` passed focused security recheck with **APPROVE**, no material issues and all 18 tests. Strict pre/post deadline checks and bounded 10-ms polling place send/acknowledgement/exit/EOF under one 1,000-ms deadline; every failure kills, waits/reaps and joins; success requires timely zero exit plus clean EOF; and trailing, partial-body, body-bearing and malformed output are fatal. `P7-PC-SEC-002` and `P7-PC-SEC-003` remain **medium/fixed and closed**, and the process owner is accepted for serialized supervisor consumption.
- `P7-WAKE-SEC-001` — **medium/fixed and closed** at exact `c9474bce9258dfe6072f2bc702f658d497be1be2`. Initial wakeable driver `6d0e94d` allowed forced or `Drop` closure to emit graceful. First fix `2ac2813` remained open after a shutdown-overlap race. Final monotonic `Open`→`GracefulInProgress`→`GracefulCommitted` CAS authority lets forced states win from open/in-progress without rewriting committed terminals, keeps admission in a nonblocking critical section, and uses RAII body-byte accounting. Focused security recheck returned **APPROVE** after all 35 focused tests passed in three full debug and one full optimized runs plus 20 debug and 10 optimized paused-overlap repetitions. The wakeable driver is authorized for supervisor consumption; exact driver head `c9474bc` passed its pre-supervisor remote gate, while final supervisor-packet implementation remains in progress but not accepted or composed and final-supervisor current-head CI is not claimed.
- Phase 6 planning review — **approved after fixes**. `P6-PLAN-001`–`P6-PLAN-005` close secret backup/restore authority, dispatch/cancel linearization, aggregate quotas and mutation policy, manifest-verified real local-engine acceptance, and independent legacy-rendered visual authorities.
- `DBPLAN2-001`–`DBPLAN2-006` — **fixed and approved**. Phase 2 freezes a generalized one-event-per-revision envelope, SQLite table rebuild, bounded cascade/receipt/event payloads, complete delete-undo closure, pending-only completion cascade, and explicit section deletion. Focused database recheck approved implementation.
- Phase 2 final review — **approved after fixes**. Frontend, accessibility, database and API findings plus six dogfood issues are fixed with focused regressions. Targeted closure re-review confirmed `P2-CLOSE-001`–`P2-CLOSE-003` fixed with no material finding remaining; the full ledger is `evidence/phase-2-review-ledger.md`.
- `P3-REC-001`, `P3-REM-001`, `P3-MIG-001`, `P3-TIME-001`, `P3-BOUND-001`, `P3-UI-001` — **fixed and approved**. Phase 3 now freezes recurrence/uncomplete transitions, fenced reminder control-plane semantics and shutdown, verified pre-migration recovery, durable blocks/slots and ordered membership, numeric API/performance limits, and twelve independent legacy-rendered visual authorities.
- `P3-FINAL-003` — **fixed**. Matrix consumes the existing authoritative task-list civil date; daily and weekly planning/review reads expose their sampled civil date, and ritual reschedules derive today/tomorrow from that response rather than browser time. Rust API and non-default-browser-timezone frontend regressions cover the contract.
- `P3-FINAL-007` — **fixed**. A one-shot, bounded SQLite analysis snapshot replaces 100 paged task-list reads and per-task tag hydration. The final same-head five-sample 10,000-task rerun passed the frozen 24/32 MiB memory ceiling (16.7812 MiB median / 23.8047 MiB maximum warm; 25.6328 MiB maximum peak), Stats p95 27.356 ms (150 ms budget), Nudges p95 29.528 ms (100 ms budget), and all scheduler lifecycle checks. Raw evidence: `evidence/phase-3-temporal-bench.json`.
- `P3-FINAL-008` — **fixed**. Replan preview and mutation now share Rust server-local civil-date authority and an exact bounded candidate-ID expectation; SQLite rejects date or candidate drift atomically, and the browser refreshes rather than selecting destructive candidates from its own clock.
- `P3-FINAL-009` — **fixed**. Timeblocking mutations no longer advertise or push unsupported Undo entries, preserving earlier valid task undo history.
- `P3-FINAL-010` — **fixed**. Calendar planning controls now await authoritative task mutations and keep the selected task on failure instead of reporting success and clearing selection optimistically.
- Phase 3 final review — **approved after fixes**. All reminder/storage findings and `P3-FINAL-001`–`P3-FINAL-016` are closed with focused regressions. The final closure hardened recurring reversal sidecars, reminder and recurring-timeblock timezone edits, immutable cancellation transitions, v3 undo-snapshot migration, and bounded migration memory; focused database re-review found no remaining material issue. Full ledger: `evidence/phase-3-review-ledger.md`.
- Phase 4 final review — **approved after fixes**. Database `P4-DB-001`–`P4-DB-010` plus `P4-DB-R1`, security `P4-SEC-001`–`P4-SEC-003`, UI `P4-UI-001`–`P4-UI-006` plus `P4-UI-R1`, and dogfood `P4-UI-DOG-001` are closed with focused regressions. Database, security, and UI gates found no remaining material issue; full ledger: `evidence/phase-4-review-ledger.md`.
- Phase 5 Wave 1 security review — **approved after fixes**. `P5-SEC-001`–`P5-SEC-004` close ambiguous credential creation, output-parent metadata mutation, Windows token DACL, and Windows write-through replacement findings with focused regressions. Full ledger: `evidence/phase-5-review-ledger.md`.
- Phase 5 Wave 2 API-contract review — **approved after fixes**. Exact-delta recheck `630ac80..3ccb221` approved `P5-API-001`–`P5-API-011`, covering catalog result schemas, token-rotation recovery, secret-safe generic tools, bulk confirmation, side-effect annotations, cross-platform private/durable downloads, strict JSON parser failures, pure-parser metadata, restore ambiguity, and the operator access label.
- Phase 5 final API-contract review — **approved after fixes**. `P5-API-012`–`P5-API-018` and `P5-DOG-001` close catalog identity, scoped MCP projection, lifecycle/progress/cancellation, concise secret-safe human output, and the discovered temporary-owner handoff race. Exact-delta recheck found no material contract issue remaining; full ledger: `evidence/phase-5-review-ledger.md`.
- Phase 6 Wave 1 database review — **approved after fixes**. `P6-DB-001`–`P6-DB-007` close hostile restore validation, approval/run crash consistency, immutable run identity, cross-session messages, receipt-safe private credential verification, restore-test isolation, and indexed historical approval validation. Focused exact-delta recheck found no material persistence issue remaining; ledger: `evidence/phase-6-review-ledger.md`.
- Phase 6 final security review — **approved after fix**. `P6-FINAL-SEC-001` removed generic approval-card argument truncation so operators see every field/item in the exact action they approve. A valid 100-task bulk mutation regression and narrow security recheck found no remaining blocker; full ledger: `evidence/phase-6-review-ledger.md`.

## Decision log

- 2026-12-11: the owner approved the same 60–1440 minute range for one-day capacity overrides and saved planning settings. The [MCP day-planning prompt](../mcp.md#prompts), HTTP and CLI reject overrides outside that range instead of producing a plan. No saved preference changes.
- 2026-12-07: A security review of main found no critical or high issue. `junban-mcp` now offers no tool that changes the workspace unless its host passes `--allow-writes`, whatever the credential allows, because text an assistant reads can carry instructions. Where the client can show an MCP elicitation form, the person approves each delete and every undo and sees the whole request. A client that cannot, including a URL-only one, keeps the confirm word alone: refusing there would remove deletion from most clients. Bearers are compared in constant time, and refused requests keep their own small diagnostics ring. The authentication limit still never refuses a valid credential: Tailnet clients share the loopback peer address, so refusing before the check would let anyone who can reach the port lock the owner out.
- 2026-12-07 (Quick Capture saves in one step): the desktop Quick Capture window sends its text to `POST /api/v1/tasks/capture`. The owner parses it, matches the project, creates missing tags and saves the task in one transaction, with the receipt checked first so a retry cannot duplicate or re-date the task. The route needs the same write scope as task creation and is not offered as a CLI or MCP tool. Project names typed anywhere (capture, filters, imports) now use one match rule: equal after trimming and Unicode lowercasing. The unused exact-match project lookup was removed. The main-window task input keeps its reviewed preview and TypeScript name resolution for now; moving it needs a contract decision recorded in the pull request.
- 2026-12-07 (proposal; awaits the owner's approval of the changed first-run look): a new profile starts on the Standard workspace preset instead of everything on: Calendar, Completed, Stats and Someday; overdue and deadline nudges; no keyboard chords or saved filters. **More views** stays closed until the user opens it. A profile already in use is never rewritten: [stored settings missing a newer section keep everything enabled](../../crates/junban-domain/src/settings.rs), and a profile older than the settings row is [upgraded with everything on](../../crates/junban-storage/src/migration.rs). Browser scenarios run on such an existing profile unless they [ask for a new one](../../tests/e2e/fixtures.ts); [first-run presets](../../tests/e2e/rc-presets.spec.ts) use a new profile.
- 2026-12-07: preserve [move-menu focus](../../docs/accessibility.md#requirements) regardless of whether the owner acknowledges the move before or after the refreshed Board or Matrix appears. Keep the [phone Board scenario](../../tests/e2e/product-planning.spec.ts) and its existing focus assertion.
- 2026-12-03 (audit distribution decision): keep the [Piper and Kokoro speech assets and the embedded Mozilla engine in the signed import guest](evidence/audit-closeout.md#open-before-release-bundled-speech-assets) as a material open-before-release item. Package-level license declarations don't establish the corresponding source of all embedded components. Continue the unsigned build rehearsal; do not publish an installer or choose a new engine or network dependency on the owner's behalf.
- 2026-12-03 (RC ownership): keep bounded rediscovery when a desktop, server or persistent MCP session holds the lock but has not yet published its listener. A losing fallback never retries opening SQLite or attaches to a one-shot CLI owner during shutdown; it returns `profile_busy` instead.
- 2026-12-03 (RC visual review under the owner's 2026-11-25 approval): keep three new, versioned `release-candidate/` references from `d40e07b`: the week toolbar adds **Add block** without changing the seven-day grid, Features starts with workspace setup collapsed, and Diagnostics adds **Copy report**, system totals, server events and credits. Keep the historical references and comparison thresholds unchanged. This decision covers these three differences only, not the keyboard, forced-colors or installed checks.
- 2026-12-03 (under the owner's 2026-11-25 approval): at 320×240 with forced colors and reduced motion, Restore remains visible whether the overdue nudge arrives [before Tab](../../tests/e2e/rc-settings-interactions.spec.ts-snapshots/short-settings-nudge-functional-linux.png) or [after Tab](../../tests/e2e/rc-settings-interactions.spec.ts-snapshots/short-settings-late-nudge-functional-linux.png). The regression holds only the real nudge response until Restore has keyboard focus. Two plugin-detail glyph palettes follow the active theme without changing the existing registry reference scenes.
- 2026-12-03: rehearse packaging without publishing. Native jobs build the immutable PR head, not GitHub's synthetic merge commit; the unsigned statement identifies both the checked-out source and the executed workflow. Ordinary CI still tests the merge result. A green rehearsal does not close Phase 8 or 9, grant a physical-session exception, or authorize a release.
- 2026-12-03 (under the owner's 2026-11-25 visible-change approval): compare the restored task context menu at desktop and mobile widths and the recurring-template picker against new, dedicated snapshots in `tests/e2e/rc-{triage,capture}.spec.ts-snapshots/`. These controls were absent from the rewrite. Preserve the previous screen authorities and their tolerances; an installed-grip observation is separate from these renderer comparisons.
- 2026-12-02 (orchestrator decision: restore all; no drops): [the source comparison](evidence/rc-parity-gaps.md) identifies 24 distinct missing or partial product workflows. Preserve working paths (including inline first capture and existing section operations), use the shared Rust owner for data and scheduling, and keep AI opt-in. Restore reviewed local install/operation without publishing an installer or requiring a JavaScript runtime. Item 211 shares the saved-filter repair with 201; the five-target checksum/SBOM/provenance set in 314 is a separate release gate. The source comparison is not a passing screen, native, durability or performance check. Phase 8 evidence and release gates remain in force.
- 2026-12-02 (orchestrator): accept the [Boost Software License 1.0](https://opensource.org/license/bsl-1-0) only for the locked versions of `clipboard-win` and `error-code` used by `arboard` on Windows. No global license expansion.
- 2026-12-02 (orchestrator): accept MPL-2.0 only for the five locked, unmodified transitive Tauri/Wry CSS and platform-directory crates. Package their exact source URLs with desktop binaries; reevaluate changed versions.
- 2026-12-02 (orchestrator): the released singleton plugin still requires zbus 5 on Linux. Allow only the three informational maintenance notices for the former standalone `zvariant`, `zbus_names` and `zvariant_derive` crates until [upstream #3759](https://github.com/tauri-apps/plugins-workspace/pull/3759) ships. Do not fork the plugin or suppress any vulnerability; `cargo audit` still reports the notices.
- 2026-12-02 (owner/orchestrator): use approximately 250 MB summed PSS for the settled main window. A blank system webview on this machine already measured 224–335 MB. Physical measurement may wake outputs but never unlock the seat. When locked, use a private compositor to compare arms and keep physical confirmation and screenshots explicitly pending.
- 2026-12-02: use WebKitGTK's supported per-view `Never` policy on the Linux main workspace **before navigation**. Applying it during navigation produced a blank window despite the lower PSS. The corrected ordinary package painted both tasks in all five matched launches. Do not apply process-wide environment overrides or fork Wry for the additional few MB in the instrumented comparison; leave Quick Capture and the original navigation and permission checks unchanged.
- 2026-11-29 (owner, after reviewing installed X11 screenshots): leave the custom title bar's drag area empty instead of repeating the sidebar logo and app name. Retain the OS window title, minimize/maximize/close buttons, keyboard focus ring and Quick Capture ×. Replace the normal title bar's Quit text button with a documented app-focused Ctrl+Q (native Cmd+Q on macOS); keep tray Quit, trayless Close-to-quit, and visible Quit in standalone boot/recovery documents.
- 2026-11-25 (owner): push work branches, test macOS and Windows on GitHub, and open stacked PRs for owner review. Do not merge into `main` or merge the existing Dependabot PRs.
- 2026-11-25 (owner): refresh Rust to stable 1.100, Rust and frontend dependencies, and Actions; fix every security advisory. Preserve existing visual baselines during dependency upgrades.
- 2026-11-25 (owner): reviewed visible changes and new features are explicitly approved for the overnight run. When an intentional design change lands, record the approval here and update its matching immutable baseline.
- 2026-11-29 (product work, under the owner's 2026-11-25 visible-change approval): the [implementation and acceptance map](evidence/wave-4-context-map.md) allocates the desktop-based work, external author kit, bounded plugin history, and MCP-only usability trial. Preserve past visual authorities. Land each intentional UI delta together with its reviewed replacement comparator, scene rationale, and this approval reference. This is a work order, not a claim that the new screens, history contract, or trials have passed.
- 2026-12-02 (owner/orchestrator): retain programmatic focus on the main workspace for route changes and the skip link, without drawing a ring around the whole view. Keep visible keyboard focus on controls. Align the three review actions with the rest of the sidebar and photograph the ordinary Today view with More views collapsed. Version the [affected visual expectations](evidence/product-measurements/visual-observations.md) alongside the UI; do not overwrite historical references.
- 2026-12-02: verify the external author guide with two independent authors (Sol high for Rust and Terra medium for TypeScript). Give each only the public author material and the same weekly-count request. A separate operator signs their unchanged components with disposable keys and verifies visible counts and removal; never treat a successful build as proof of a working plugin. The [product evidence](evidence/wave-4-product.md) separates those trials from the signed per-day boundary fixture and the MCP-only requests.
- 2026-11-26 (Wave 2, under the owner's visible-change approval): W2-064 separates read-only CLI hosts from editable custom hostnames. The dark Hosted Settings snapshot now shows both sections and no Remove action on startup pins. Updated only the matching rewrite screenshot; preserved the independent legacy authority, original manifest, and 1% comparison limit.
- 2026-11-25 (owner): do not publish, tag, or release. OS builds are unsigned and must be documented as such. Use only a throwaway updater test key; create the real key with the owner later.
- 2026-11-25 (owner): retain the hosted 24 MiB maximum warm / 32 MiB peak ceilings and target about 150 MB or less for the entire Linux desktop process tree.
- 2026-11-25 (orchestrator): retain released rmcp rather than vendoring an MCP SDK solely for transitive chrono's unmaintained notice. The only permitted advisory exception is RUSTSEC-2026-0543; remove it once rmcp drops chrono. No vulnerability exceptions.
- 2026-11-25 (orchestrator): retain historical signed TypeScript reference inputs; their independent npm audits fail on the authoring host, outside the shipped runtime. Wave 4 must provide a clean-audit starter and point new authors to it, not ask them to adopt the retained reference lock.
- 2026-07-28: chose a fresh repository because there are no active users or compatibility obligations and the existing architecture would make a clean Rust runtime harder to achieve.
- 2026-07-28: preserved the React design as a non-negotiable product contract.
- 2026-07-28: chose SQLite as the only live store and Markdown as import/export.
- 2026-07-28: chose Wasmtime + Component Model + WASI P2 as the plugin direction; TypeScript authoring is compiled ahead of time and does not imply runtime Node.
- 2026-07-28: made `Junban-legacy` private, archived and read-only; created the new `Junban` repository privately until its initial foundation is approved and coherent.
- 2026-07-28: declined a guessed RAM promise; Phase 1 evidence will establish the numeric final hosted-memory ceiling, exact protocol, variance and regression rule that Phase 9 must pass.
- 2026-07-28: user approved the plan and required Google's code-health posture: good functional progress, small focused changes and no speculative overengineering.
- 2026-07-28: froze eight deterministic legacy-rendered Today/Inbox reference scenes for Phase 1 rather than allowing the rewrite to generate its own visual authority.
- 2026-07-28: selected one dedicated long-lived SQLite connection thread rather than a pool. The required Phase 1 mutation volume is serialized, executor threads never block on SQLite, and a pool would add ownership and memory complexity without demonstrated benefit.
- 2026-07-28: selected Utoipa-derived OpenAPI plus checked `openapi-typescript` output. Rust transport DTOs and route annotations remain the only hand-maintained contract authority; generation and non-mutating drift checks cover both artifacts.
- 2026-07-28: froze the final hosted-server budget at 24 MiB maximum warm / 32 MiB peak after the integrated Phase 1 run measured 9.23 / 9.41 MiB maxima. Later phases use the same protocol and cannot waive the final ceiling.
- 2026-07-29: user requested uninterrupted sequential execution through Phase 9 and added Phase 10 for a deep codebase, DX and documentation audit. Release publication now follows that audit and still requires a separately approved tag.
- 2026-07-30: completed Phase 2 without adding crates or runtime owners. Recurrence remains validated rule storage only; Phase 3 owns occurrence generation, reminders and planning semantics. Final release-binary evidence passed at 6.96 MiB median warm for the frozen workload and 15.18 MiB maximum warm for deterministic 10,000-task scale.
- 2026-07-30: Phase 3 keeps the four-crate architecture and adds no scheduler/recurrence framework. One dormant Tokio wake loop, fenced browser/native delivery ownership, verified v2 backup before schema v3 migration, bounded virtual time recurrence, and independent legacy visual authority are required.
- 2026-07-31: the Phase 3 temporal benchmark extends the existing hosted cgroup harness and existing development-only scale seeder rather than adding a runner or dependency. Its recurring bulk covers 250 sources plus 250 generated children because the frozen 500 affected-task ceiling includes generated occurrences.
- 2026-07-31: completed Phase 3 over the existing four crates with no scheduler/recurrence framework. One dormant reminder coordinator, server-civil-date planning authority, exact replan candidate binding, immutable cancellation-transition history, and immutable Phase 3 visual authorities preserve correctness while keeping the optimized 10,000-task workload below 18.20 MiB peak.
- 2026-08-02: completed Phase 4 in the existing four crates. Settings remain one typed server-confirmed aggregate; complete backups use private bounded staging and fail-closed recovery; one server-wide permit serializes large artifacts; the legacy Settings modal is the visual authority. Linux drops durable rollback file-cache pages before cutover so a 10,000-task restore remains under the frozen 32 MiB peak without weakening rollback.
- 2026-08-02: approved the Phase 5 contract plan after `P5-PLAN-001` and `P5-PLAN-002` were fixed. Phase 5 adds the two planned CLI/MCP crates, uses official slim `rmcp` over persistent stdio, verifies local owners through versioned instance-matched metadata, and uses one authenticated HTTP execution path with an in-process temporary owner after exclusive lock acquisition. Automation credentials are private-file-backed, hashed, non-admin, and scope-limited; explicit remote targets require a credential file, HTTPS, no redirects, and no URL credentials.
- 2026-08-02: completed Phase 5 with an 87-tool OpenAPI-bound catalog shared by native CLI and MCP. No-owner clients host the existing Rust owner in-process only after exclusive lock acquisition; discovered local clients receive one bounded ownership handoff only for a definitive non-timeout pre-dispatch connect failure. The accepted automation result retains a failed raw owner-delta assertion and applies the frozen `durable-sqlite-state-growth` disposition only after matched idle controls and absolute 24/32 MiB ceilings passed.
- 2026-08-02: Phase 6 local Piper defaults to `en_US-ljspeech-medium` rather than the legacy HFC female package. Both preserve an English female local fallback, but LJ Speech source data is public domain while HFC records CC-BY-NC-SA-4.0 source-data terms. Exact model revision, sizes, hashes, and license evidence are frozen in `evidence/phase-6-local-voice-manifest.json`; weights remain optional browser downloads and are not distributed or backed up.
- 2026-08-04: Phase 6 auto-schedule application is a distinct approval-required tool that accepts only the exact immediately preceding successful preview in the same run. It creates at most 16 ordinary Phase 3 time blocks through deterministic child operations; no hidden apply mode or direct unpreviewed mutation exists.
- 2026-08-04: Phase 6 disabled acceptance uses the same-host Phase 5 parent/Phase 6 head matched protocol, while enabled acceptance is separate local-mock evidence. The final accepted candidate passed at 8.3711 MiB disabled median warm and 11.0898/13.3164 MiB enabled maximum post-session warm/cgroup peak without a waiver.
- 2026-08-04: completed Phase 6 with lazy Rust provider/chat/tool/speech services, private receipt-first credentials, durable approval/recovery/cancellation, preview-bound schedule application, and hash-gated browser-local voice. Final security review found and closed complete approval-argument visibility; no reviewed finding remains.
- 2026-08-04: Phase 7 Wave 1 starts SDK-first. `junban-plugin-sdk` owns exact package/WIT/trust/capability/graph/index/component/protocol data authority and bounded pure verification only. Default server linkage touches one static table, feature-off remains the matched baseline, and Wasmtime remains absent. Schema v7, runtime/process I/O, routes, persistence, registry, UI, and reference plugins wait for the parent-run memory gate and package security review.
- 2026-08-04: Wave 1 SDK-first acceptance passed. Package-security/API rechecks closed `P7-PKG-001`–`003` and `P7-WIT-001`–`006`; WIT SHA-256 `5705801973219a0e6981693653f2caefdf1090345b65494750c8d8a9bf4b15f4` is frozen. The clean exact-commit matched run accepted default warm 8.6484/9.5312 MiB median/max and 9.5820 MiB maximum peak, lower than feature-off by 0.3868 MiB at the median. Schema-v7 implementation may begin.
- 2026-08-04: Wave 1 persistence Slice A keeps package bytes and runtime construction outside storage while making SQLite strict plugin metadata authority. Existing v6 profiles receive a verified private snapshot before one immediate v7 transaction; successful commit cannot become a reported migration failure, and later canonical v7 opens perform only bounded best-effort snapshot pruning. Complete restore disables every plugin, advances activation epochs, deletes in-flight invocation rows, and requires cursor resync without inspecting package/component files.
- 2026-08-05: `P7-PLAN-RUNTIME-001` blocked selecting a child cap from Wasmtime's default approximately 4-GiB wasm32 reservation. The calibration preflight tunes the one-memory Engine to the frozen 128-MiB maximum with zero guard/growth reservation and adds valid held-callback workloads plus exact-child release sampling.
- 2026-08-05: Exact clean-commit run `31008905408` passed one warm-up plus five optimized runs per Rust/TypeScript profile on Linux, macOS and Windows. Linux virtual-address and Windows private-commit ranges separate valid workloads from a candidate cap, but macOS reports roughly 415 GiB valid VSIZE, making its mechanical 519-GiB `RLIMIT_AS` minimum ineffective and rejecting that remedy. No cap was frozen at that checkpoint; the process-memory planning blocker awaited the narrower correction.
- 2026-08-05: The approved narrower correction uses Wasmtime 36.0.13 guest-to-host hostcall fuel rather than a hard process cap. The smallest audited authority is 4,464,640 bytes: 4-MiB private callback body + 139,264-byte maximum valid nested ABI structure + 128-KiB margin. Every initial/replacement Store sets and reads it back before instantiation; all 11 imports/9 exports, valid/near-bound/oversized Rust lifts, the retained TypeScript bulk typed-array oversized-import argument with no capability request published, normalized failure, Store destruction/replacement, diagnostics and five-run optimized Linux exact-child peaks are covered. The focused security recheck fixed `P7-PLAN-RUNTIME-001` and `P7-RUNTIME-SEC-001` and authorized Slice 2C from that gate; `P7-DEP-001` remained open at that checkpoint and closed after Slice 2E.
- 2026-08-09: Slice 2C planning retains exactly one product child and rejects per-plugin processes. One Engine owns at most 16 serialized activation-fenced runtimes; only the exact strict `current_exe()` sibling may execute; private protocol v2 binds exact product version before bytes; and SQLite/AppService is the sole durable lifecycle authority. One non-shipped Slice 2E real-owner harness may replace runtime evidence but cannot claim Wave 3 ordinary composition or Wave 5 integration. The focused planning verdict at exact reviewed HEAD `442ebdd61e71a19a3e906b33b54bf7857ad555f8` is **APPROVE** with no blockers. `P7-PLAN-2C-001`–`003` remain closed; `P7-PLAN-2C-004` and `P7-PLAN-2C-004-EVENT-ATOMICITY` are fixed and closed. Their rule separates same-attempt plugin-local failure from one child/session-fatal graph fence that uses one operation, transaction, revision, bounded `plugin.health_changed` event and receipt—not N envelopes—and from a later independently incremented retry. Focused planning recheck at exact `f6183fd9ffdbe5879600cf7c071157e78e615ebb` subsequently approved, fixed and closed `P7-PLAN-2C-005`; its Packet B follow-up is approved at exact `656e8431956dd3aebf7dc86029e5130beff930cd`. These gates do not accept Wave 2 or close `P7-DEP-001`.
- 2026-08-09: Replacement CI run `31296663305` at exact head `ce80dead79c5ec2dadd95bddb8202ee7dbd2bf46` passed every Rust, Rust supply-chain, frontend/repository, release E2E, Ubuntu containment, Windows containment and macOS containment job; process-memory calibration run `31296660062` at the same exact head passed. The macOS containment job passed original execution `93202756069` and strict exact-head reruns `93205509663` and `93207040552`. The old macOS blocker and replacement-CI gate are closed at `ce80dea`, but the runs predate integrated Packet B `ae9cd24`, Packet A `651cf75` and database corrections `e573cfe`; at that checkpoint, integrated-head CI green and Wave 2 acceptance were not claimed.
- 2026-08-09: Slice 2C Packet B lifecycle authority is integrated at `ae9cd24`; its focused database recheck approved exact `e573cfe` with no material issues, fixed/closed high findings `P7-2C-B-DB-001` and `P7-2C-B-DB-002`, left schema v7 unchanged, and authorized Packet C to consume those APIs. The completed single hostile-runtime/security review accepted Packet A protocol-v2/multi-runtime child authority at exact commit `651cf7530c951302be0e135143360706a42a9eac` with no material security issues and without a stable finding ID. The verdict is exact-commit bounded and does not cover later codec/supervisor code. Packet C remained unaccepted at that checkpoint; `P7-DEP-001` closed only after Slice 2E.
- 2026-08-09: Integrated Packet A/B head `0f2f9b31633470dc75973fb15aef99ade354eafb` passed full CI run `31300532652`: Frontend/repository `93212480064`, release E2E `93212480099`, Rust `93212480101`, Rust supply chain `93212480103`, containment macOS `93212480105`, Windows `93212480137`, and Ubuntu `93212480144`. Process-memory calibration run `31300530297` passed Windows `93212474022`, Ubuntu `93212474036`, and macOS `93212474038`. This closes the former integrated Packet A/B CI pending statement at exact `0f2` only, not later Packet C1 current-head CI.
- 2026-08-09: Shared symmetric SDK framing codec extraction commit `aa3e591` is integrated and locally validated as a Packet C foundation and remains outside Packet A's exact review scope. The later process-transport review found no material codec issue, and exact pre-supervisor head `c9474bc` supplies a remote integration gate without expanding Packet A's focused review.
- 2026-08-09: Verified component-source port commit `48ac139b0ad6109a1784d0ad2043916b80a16e00` is integrated. Its focused security/integrity review verdict is **APPROVE** with no material issues; static Linux/macOS/Windows path review and 13 focused source/package/normal-open/restore tests passed, and the parent supervisor may consume `AppService::open_plugin_component_sources`. The public hidden constructor is trusted in-repository only and must not be called by the supervisor. No stable finding ID was created.
- 2026-08-09: `P7-PLAN-2C-005` freezes triggerless graph fencing: complete selected max-16 fences have zero or exactly one `Failing`; only exact plugin correlation authorizes a trigger, while Hello/idle/uncorrelated loss assigns every selection `LoadedSibling` + `SessionLost`. Focused planning recheck returned **APPROVE** at exact `f6183fd9ffdbe5879600cf7c071157e78e615ebb`, fixing and closing the finding. Packet B follow-up `656e8431956dd3aebf7dc86029e5130beff930cd` implements zero-or-exactly-one validation and triggerless backup/restore/reopen, exact replay and corruption rejection; two focused tests and full storage validation passed, focused database review returned **APPROVE** with no material issues, and the supervisor may consume the API. Schema, DTO, event, OpenAPI and migration authority are unchanged.
- 2026-08-09: Initial process transport commit `cc23507` completed focused security review with no material codec issue. `P7-PC-SEC-001` remains rejected under the explicit same-user/install-directory threat-model exclusion; supported Phase 8/9 packaging must verify owner/mode/ACL on the server/host sibling directory, and a less-privileged-writable installation is unsupported/insecure with fail/stop guidance. No descriptor-bound execution is claimed. Corrections at exact `ddacfa2d65c4b4a373f8165f20033bad1ffbfc2f` passed focused security recheck with **APPROVE**, no material issues and 18 tests; strict pre/post checks, bounded 10-ms polling and one 1,000-ms send/ack/exit/EOF deadline now require timely zero exit plus clean EOF, make all trailing/partial/body/malformed output fatal, and kill/wait/reap/join every failure. `P7-PC-SEC-002`/`003` remain fixed and closed, and the process owner is accepted for serialized supervisor consumption.
- 2026-08-09: Wakeable driver `6d0e94d` received initial medium `P7-WAKE-SEC-001` because forced or `Drop` closure could emit graceful. First fix `2ac2813` remained open after a shutdown-overlap race. Final correction `c9474bc` adds monotonic `Open`→`GracefulInProgress`→`GracefulCommitted` CAS authority with forced CAS winners, a nonblocking admission critical section and RAII body-byte accounting. Focused security recheck returned **APPROVE** and closed the finding after all 35 focused tests passed in three full debug and one full optimized runs, plus 20 debug and 10 optimized paused-overlap repetitions. The driver is authorized for supervisor consumption. Final supervisor-packet implementation is in progress but not accepted or composed; Slice 2C and Wave 2 remain open.
- 2026-08-09: CI run `31303724227` at exact `2c8affb028af27372437be0f8827f0f375029e16` passed every non-Rust job. The Rust job completed workspace tests and release-binary compilation before GitHub cancelled it at the workflow's 20-minute job limit prior to step completion; this was a CI time-budget interruption, not a product or test failure. Commit `4fbd1001a3496d8012f8e45586d478b033d38a68` raises only the Rust job timeout to a bounded 30 minutes. Accepted CI at `0f2f9b31633470dc75973fb15aef99ade354eafb` remains intact.
- 2026-08-09: Exact pre-supervisor driver head `c9474bce9258dfe6072f2bc702f658d497be1be2` passed CI run `31310661503` and Phase 7 process-memory calibration run `31310658785`. This proves codec/source/process/storage/driver integration and the 30-minute Rust timeout correction at that exact boundary only. It excludes the final supervisor, does not accept Slice 2C or Wave 2, and did not by itself close `P7-DEP-001` or broaden focused review boundaries. Exact-current-head integrated CI remains pending.
- 2026-08-12: Slice 2E corrected its active-memory authority after review found proactive reclaim had swapped anonymous pages. Exact `e196313b5a463681254a2401ebc9787f99e97e13` sets zero swap, uses file-only `swappiness=0` reclaim, completes representative warm work, and binds failed evidence to run `31629776892` plus immutable release asset SHA-256 `75b5336589f67fb9106cbda4a7d720517434ab75224b660015dfe646623500e5`. `P7-2E-PERF-001`/`P7-2E-EVID-001` are closed. The corrected normalized scale-1 maxima disproved Wave 0 projections, so the original headroom rule formally amends active current/peak gates to Rust 91,678,720/131,328,000 bytes and TypeScript 692,418,560/806,824,960 bytes. Default 24/32 MiB remains unchanged. Exact amended-head run `31634972732` then passed at `67a7f89e1b72676b7ab0d36b050358f16d401da4`; immutable release asset SHA-256 is `9fb264569f47c10b3338728707aa94a9c47d11bd1d70acf6b7cffd4174aa6982`. Focused final recheck reported no material finding, closing `P7-2E-PERF-002` and `P7-DEP-001` and accepting Slice 2E active-runtime evidence.
- 2026-08-12: Focused final database/composition recheck **APPROVED** exact `e56674f9879ea72412e567369dc72c7a63e44461` with no material finding, closes `P7-2D-DB-002`, and accepts Slice 2D callback composition from the database boundary. Exact current-head CI run `31640217977` passed all ten jobs at `f6973c58d2309df7864a93f1f099d0f5cfbf5cdc`. The single final integrated security gate returned **APPROVE** with no material issue and accepts the supervisor, resync, Slices 2C/2D/2E, and Wave 2. Wave 3+ and final Phase 7 remain outside this gate.
- 2026-08-12: Wave 3 focused API-contract recheck accepts `P7-W3-API-001`–`004` as fixed across operator auth/body ordering, concrete typed contracts, exact mutation idempotency/replay, signed registry/lifecycle/contribution/events, and unchanged catalog 87. Wave 4 focused frontend/accessibility recheck accepts `P7-W4-REV-001`–`005` as fixed across command generation/epoch/session fences, exact scoped permissions, every plugin event, accessible uninstall confirmation, and browser enable/disable. Plugin/frontend tests, TypeScript checking, and all 13 immutable visuals pass without baseline PNG changes; final exact-head Phase 7 CI remains later.
- 2026-08-12: Wave 5 planning review returned **REVISE** for `P7-W5-PLAN-001`–`003`. The corrected implementation-ready protocol freezes SDK-owned source-manifest/package/index tooling and permanent public checking before ceremony, disposable external-key preflight plus public checks before one-time-key destruction, package-specific five-sample zero-swap corpora/budgets, and clean-candidate invalidation/result-only append/single-squash/final-CI sequencing. This records the initial verdict; the focused approval below supersedes its pending status.
- 2026-08-12: Focused Wave 5 planning recheck returned **APPROVE** with no blockers, fixing and closing `P7-W5-PLAN-001`–`003`. Wave 5 implementation/evidence and Phase 7 closure remained open at that checkpoint.
- 2026-08-14: Wave 5 finalized three signed offline references plus the JRI1 registry, SDK authoring examples/tooling, permanent public verification, optimized Linux/macOS/Windows reference matrices, product dogfood, and separate five-sample default/Rust/TypeScript reports. Clean candidate `7ac35e3588a0521671de19ac16bfa4ffc4ddd9f7` passed CI run `31770558122` and performance run `31770557554`; all memory gates, zero-swap/no-Node/cleanup assertions, and immutable visuals passed.
- 2026-08-14: Final integrated security review found `P7-FINAL-SEC-001`/`002`; exact correction `9fc7143c9486f56d6bf7893b84ae0293ac6d1b40` serialized terminal publication against cancellation and replaced a private-body decode panic with typed stale authority. Focused recheck returned **APPROVED**; API-contract and docs closure reviews found no additional material issue. The final `7ac35e3588a0521671de19ac16bfa4ffc4ddd9f7` candidate replaced a timeout-sensitive late-cancel probe with a deterministic unload ordering barrier and removed a duplicate manual workflow entry without changing shipped runtime behavior. Result-only evidence/docs then completed the one-squash exact-head publication gate and Phase 7 acceptance.
- 2026-08-09: Initial Slice 2D authority-only correction at exact `08c42c5b44411fdb4b81545c993a60a80960682d` received focused API/planning **REVISE**. The review accepted and fixed/closed HTTP `P7-PLAN-2D-003`, but kept `P7-PLAN-2D-001`, `002`, and `004` open for complete request hashing/process-loss, transcript/KV serialization, and concurrent resync-tail coverage.
- 2026-08-09: Narrow Slice 2D planning recheck at exact `073f00d98dac4b9110ec028da01d0fb71eaa3ae3` returned **APPROVED**, closing `P7-PLAN-2D-001`–`004` and authorizing coding. Subsequent focused rechecks approved delivery persistence at `d641d69` (`P7-2D-DB-001`/`003` closed; `002` remains a server migration/removal blocker), retained-event conversion at `ff76e01` (`P7-API-2D-001`–`004` closed), and public-IPv4-only HTTPS at `71aad74` (`P7-2D-SEC-001` closed).
- 2026-08-09: Final supervisor security recheck **APPROVED** exact `768671ed07cc55df902d525d757d8fb0f1eb0308`, closing `P7-2C-SEC-004`/`P7-2C-TEST-001` for coding security only. EOF correction `71856e5` resolves the second prior Rust race; no exact-head CI rerun exists, and no acceptance boundary expands.
- 2026-08-09: Focused query planning recheck **APPROVED** exact `dbf63a58f38df245b0b62337b29c644b8054984c`, closing `P7-PLAN-2D-005`/`P7-PLAN-2D-005-UUID` and authorizing app/storage coding only. It preserves exact UUID octet/nil/non-RFC/version semantics, fixed 122-byte layout, MAC, and error mapping; callback composition remains unaccepted.
- 2026-08-09: user made a start-to-end Rust shape and module-maintainability round explicit, non-skippable Phase 10 acceptance. Numeric size and churn signals are triage only; refactoring requires demonstrated ownership or workflow cost, and current candidates remain hypotheses to revalidate after Phase 9 rather than confirmed defects.
- 2026-08-10: Slice 2D composition mapping found that represented-event terminal and verified-skip authorities could not express actual retained-tail loss after the legacy unwrapped cursor mutation is removed. The approved correction adds one receipt-backed internal retention-loss transition with SQLite-proven gap, exact operation/session digest replay, scoped ambiguity carry-forward, and refreshed whole-graph fatal-fence authority. Focused planning recheck fixed/closed `P7-RLC-001`–`003`; implementation and `P7-2D-DB-002` remain open.
- 2026-08-10: Focused transient-invocation review found five valid SDK exports had no correct authority and that the decoded-only callback seam dropped actor-owned frame/body/callback state. The approved server-private transient authority and actor-only bridge fix/close `P7-PLAN-2D-006`/`P7-PLAN-2D-006-ACTOR` for planning without changing durable delivery, schema, WIT, app/storage or public contracts; implementation remains open.
- 2026-08-10: Retention-loss implementation `2b91723` passed focused database recheck with no material issue; callback/resync adapter correction `d58d331` passed focused security delta recheck and fixed/closed `P7-2D-ADAPTER-001`–`004`. Integrated full server 381/381, process lifecycle 6/6, focused app plugin 42/42, storage plugin 100/100, callback 19/19, resync 6/6, workspace Clippy, format, and diff checks passed. Callback composition and `P7-2D-DB-002` remain open.

## Discoveries and risks

- A product audit of daily use found six controls that did less, or said less, than their labels. The overdue header's "Reschedule" patched each task separately, producing one toast and one Undo per task; it is now "Move all to today" and sends one bulk schedule request, and a [browser test](../../tests/e2e/product-planning.spec.ts) confirms that its single Undo returns every task to its own earlier date. A toast offering Undo stays for eight seconds instead of four, and an error toast stays until it is dismissed (WCAG 2.2.1). Capture says why an Enter that beat the details preview did not save. Task details say "To do" and "Mark as cancelled". Plan My Day no longer shows a "Skip" button that did nothing: "Next" already leaves an untouched task overdue. Turning on "Web notifications" asks the browser for permission during that click and says when the browser has blocked it.
- Today's progress ring never filled: the view lists pending tasks only, and the interface counted completed tasks in that list. `GET /api/v1/tasks?view=today` now returns `completed_today`, the tasks finished on the owner's local `as_of_date` whatever their due date; other views omit it. The count reads completed rows through the status index, the same cost class as Inbox's recent completions, so a very large completed history pays that scan on each Today refresh. The [storage regression](../../crates/junban-storage/src/tests.rs) pins the local-day bounds and the [interface regression](../../src/ui/views/Today.test.tsx) pins the ring and the all-done message.
- The browser can finish loading `/today` before React mounts the connection screen. Both a [main push](https://github.com/Artificial-Source/Junban/actions/runs/47889450658/job/146875390002) and a [pull request](https://github.com/Artificial-Source/Junban/actions/runs/47845190673/job/146719002957) sent the first Tab without waiting for the disclosure. The [keyboard regression](../../tests/e2e/product-shell.spec.ts) starts at navigation commit, waits for the visible disclosure, then tests native Tab order without setting focus.
- The legacy Tailnet memory reading is reproducible: the launcher plus TypeScript/Node server measured 179.25 MiB warm on this host.
- The legacy UI is fetch-first in active behavior, so removing dormant direct/sql.js branches is feasible without redesigning components.
- The UI still imports many legacy domain helpers and types. Copying `src/ui` wholesale would import the old architecture; migration must be vertical and contract-led.
- Real TypeScript plugins through `componentize-js` carry a JavaScript-engine memory cost. They must load lazily and be measured separately.
- Arbitrary React plugin rendering conflicts with a capability-limited portable package model. Declarative host-rendered plugin UI is the safe replacement.
- One database authority is easy for web and desktop but needs deliberate CLI/MCP ownership behavior.
- [Windows storage CI](https://github.com/Artificial-Source/Junban/actions/runs/47903032655/job/146920653447) reported a locked database during an exact plugin retry. Supported clients share one storage worker; the test deliberately used two writers. Holding terminalization at commit reproduced `SQLITE_BUSY` at the retry's `BEGIN IMMEDIATE` after 2.503 s, not a deferred lock upgrade. The four competing-writer tests now synchronize at actual SQLite lock contention rather than assume a scheduler deadline. Production locking and its 2.5 s busy timeout are unchanged.
- AI provider APIs and local voice tooling change quickly; implementation must verify current official contracts rather than port old adapters blindly.
- The most likely way to lose the memory benefit is eager initialization or dependency aggregation. Per-phase release-memory evidence is therefore part of correctness, not optional optimization.
- Phase 0: the official Vite React-TS template already prefers Oxlint over ESLint, which keeps the frontend toolchain smaller without a custom lint stack.
- Phase 0: Tailwind v4 via `@tailwindcss/vite` needs no `tailwind.config` for an empty shell; keep config absent until design tokens are ported.
- Phase 0: with an empty Rust dependency graph, wiring `cargo-audit`/`cargo-deny` into CI would only compile tooling noise; gate them when Phase 1 adds production crates.
- Phase 0: a root `pnpm-workspace.yaml` is required even for this single-package repo so a checkout nested beneath an unrelated ancestor workspace remains reproducible and audits only Junban.
- Phase 0: Dependabot's first activation proposed incompatible TypeScript 7 and Node 26 type majors. Routine patch/minor updates are now grouped; major upgrades require an explicit migration decision instead of automatic PR churn.
- Phase 1 planning: URL fragments never reach the server, so bearer-protecting static assets would make browser bootstrap impossible. Static shell/assets stay unauthenticated but exact-Host/security-header protected; the fragment token authenticates API fetches including SSE.
- Phase 1 planning: existing broad screenshots were not a valid exact-design gate for the reduced Phase 1 field set. A private legacy capture produced eight fixed-reference scenes instead.
- Phase 1 backend: `rusqlite` 0.40's bundled build dependency requires an unstable `cfg_select` on pinned Rust 1.93, so Phase 1 uses `rusqlite` 0.39 with only bundled/cache features. No product behavior is lost.
- Phase 1 lifecycle/CI hardening: default profiles use OS app-data paths (`$XDG_DATA_HOME/junban` or `$HOME/.local/share/junban`, macOS Application Support, Windows LocalAppData) with `./data` only as an env-missing fallback; Unix graceful shutdown selects the first of Ctrl-C or SIGTERM; CI installs checksum-verified prebuilt `cargo-audit`/`cargo-deny` via SHA-pinned `taiki-e/install-action` and runs release-binary Playwright E2E without compiling supply-chain tools from source.
- Phase 1 SSE lifecycle: idle forwarders that only awaited broadcast recv could outlive dropped HTTP bodies and block Axum graceful shutdown; explicit disconnect/shutdown cancellation plus a hard 64-connection cap close that availability gap without configuration surface.
- Phase 1 convergence: unconstrained SSE reloads could apply older list responses after newer ones or duplicate an own-created task; revision-monotonic snapshots, coalesced reloads and task-ID upserts close the race without adding a state library.
- Phase 1 dogfood: opening a complete connection URL worked, but adding its fragment to an already-open connection screen was same-document navigation and skipped mount-only bootstrap. A small `hashchange` listener restored the plausible recovery path.
- Phase 1 CI: screenshot comparisons were deterministic locally but not across Linux font sets; every remote diff covered text rendered with DejaVu instead of the capture host's Noto Sans. Pinning the checksum-verified Noto package in the visual-test job makes the design gate portable without changing production typography.
- Phase 2 persistence: one schema-v2 migration and one dedicated SQLite worker were sufficient for complete task organization; no pool, FTS dependency or event-sourcing layer was required. A 250-page WAL auto-checkpoint removed periodic write-tail outliers while retaining full durability.
- Phase 2 client correctness: view membership, own-response convergence, undo/redo identity and blocking-layer isolation needed explicit authority; focused pure helpers and component regressions closed those races without a state-management dependency.
- Phase 2 scale: the final deterministic 10,000-task run stayed below 15.36 MiB peak and all p95 budgets by wide margins, so the simple indexed SQL query path remains authoritative.
- Phase 3 temporal benchmark: paged full-task analysis made 100 repository calls and hydrated each task and tags individually. One bounded read transaction now loads task rows and tags in two batched queries; the final same-head five-sample rerun passed Stats at 27.356 ms p95 and Nudges at 29.528 ms p95 without relaxing frozen limits.
- Phase 3 closure: coupling ordinary timeblocking loads to destructive replan preview made a bounded preview overflow hide valid schedule data. Preview failure is now isolated, keeps blocks/slots visible, and explains why replan is unavailable.
- Phase 4 recovery: validating an upload is not sufficient if catastrophic state is only in memory. Durable recovery and cutover markers are reconciled while the profile lock is retained before any ordinary SQLite open, and hostile typed rows are rejected before maintenance.
- Phase 4 performance: restore peak was file-cache pressure rather than heap growth. The first authoritative run retained three simultaneous 6.8 MiB SQLite copies and failed at 32.8086 MiB; syncing then advising away only rollback cache pages reduced the accepted maximum peak to 25.2617 MiB while preserving the rollback file.
- Phase 4 dogfood: intentional restart-required cutover could race a terminal SSE callback and show a contradictory retry banner. A synchronous restart-required gate now clears and suppresses realtime errors only after successful restore; failed restores keep ordinary realtime behavior.
- Phase 5 ownership: successful instance-matched discovery does not itself lease a temporary owner. A one-shot owner can exit before the discovered client's first request; one bounded reconnect on a definitive non-timeout connect failure closes that gap without replaying restore or any ambiguous sent write.
- Phase 5 memory: state-creating MCP samples can retain about 1 MiB of new SQLite/WAL file cache after 50 mutations while idle controls remain flat. The protocol keeps the raw relative failure visible and permits the explicit durable-state disposition only when process count, cleanup, no-Node checks, and absolute 24/32 MiB ceilings all pass.
- Phase 6 local voice: immutable Hugging Face `resolve/<commit>` URLs redirect large files to HF-owned content bridges. Junban sends no credentials or query material, validates final HTTPS delivery hosts, and treats exact size plus SHA-256 as the trust anchor before marker-gated OPFS admission. Mutable package download defaults are patched out, and ordinary startup contains no engine/model static graph.
- Phase 6 Wave 1 secrets: provider/speech bytes stay out of SQLite and complete backups by using a private versioned `ai-secrets.json` with receipt-first binding. Failed publication leaves settings unchanged; failed binding leaves only an orphan file entry; startup reconciliation removes unreferenced IDs diagnostically without inventing bindings. Candidate restore clears every credential binding and forces AI/cloud speech disabled before cutover while preserving chat/memory/preferences.
- Phase 6 Wave 5 dogfood: proposal controls must remain usable while the provider run waits on approval; provider cancellation must race the response-header future, not only body streaming; and `@ricky0123/vad-web` overwrites directory-style ORT paths during construction, so Junban must install exact hashed `.mjs` and `.wasm` URLs after that default is applied. Focused regressions and optimized browser reruns close all three boundaries.
- Phase 6 dependency audit: a newly published high-severity `brace-expansion` advisory affected only the development OpenAPI tool chain. Raising the existing exact override from 5.0.8 to 5.0.9 restored a clean audit without changing runtime dependencies.

## Outcome and retrospective

### Phase 0

- **Outcome:** reproducible Rust workspace + frontend toolchain + narrow repo checks + docs skeletons. No product behavior.
- **Evidence:** `docs/rust-rewrite/evidence/phase-0-foundation.md`
- **Local commands passed:** `cargo fmt --all -- --check`; `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings`; `cargo test --locked --workspace --all-features`; `pnpm install --frozen-lockfile`; `pnpm format:check`; `pnpm lint`; `pnpm typecheck`; `pnpm test`; `pnpm build`; `pnpm check:docs`; `pnpm check:runtime-boundary`; `pnpm check`; `pnpm audit --audit-level high`; `git diff --check`; negative Node-import boundary probe; GitHub API resolution of all Action SHA pins; manual `dist/` inspection (frontend assets only).
- **Review ledger:** `ARCH-001` fixed by making Clippy/tests enforce the committed Cargo dependency graph with `--locked`; canonical commands were aligned. Focused architecture recheck approved the fix with no remaining blocker.
- **Remote verification:** PR #1 required the Rust and frontend/repository checks on its exact final head; both passed before fast-forward merge and again on the main push. The fresh repository was then made public with protected required checks and secret-scanning push protection. A focused policy follow-up grouped routine Dependabot updates and disabled automatic major-version PRs after the first activation exposed that noise.
- **Follow-ups for later phases:** enable `cargo-audit`/`cargo-deny` when Rust production dependencies arrive; begin UI migration and hosted vertical slice in Phase 1.

### Phase 1

- **Outcome:** one optimized Rust server owns one SQLite profile, serves the preserved Today/Inbox shell, and provides authenticated durable create/list/edit/complete/uncomplete/delete plus revisioned live convergence. No shipped Node runtime exists.
- **Evidence:** `docs/rust-rewrite/evidence/phase-1-hosted-vertical-slice.md`; `phase-1-hosted-memory.json`; `phase-1-hosted-memory-budget.md`; `phase-1-tailnet-dogfood/report.md`; eight independent visual authorities under `phase-1-visual-baseline/`.
- **Memory:** five-sample authoritative result passed at 8.79 MiB median / 9.23 MiB maximum warm cgroup memory and 9.41 MiB maximum peak. The final budget is 24 MiB warm / 32 MiB peak.
- **Local commands passed:** Rust format, Clippy with denied warnings, 44 workspace/unit/process tests, release build, `cargo-audit`, `cargo-deny`; `pnpm check` with 41 Vitest tests; 29 Playwright checks including 8 visual and 8 axe/keyboard checks; full and production npm audits; benchmark quick validation and five-sample authoritative run; docs/contract/runtime boundary/diff/privacy checks.
- **Dogfood:** real private Tailscale Serve HTTPS passed create/edit/complete/uncomplete/restart/delete, desktop/mobile rendering and graceful cleanup. `DOGFOOD-001` same-page fragment recovery was fixed and retested.
- **Review:** `P1-FINAL-LIFE-001`, `P1-FINAL-CONV-001`, `P1-FINAL-GATE-001`, and `P1-FINAL-TM-001` are fixed. The focused security recheck found no material named finding remaining.
- **Remote verification:** PR #5 is the protected phase-delivery gate. Rust, Rust supply-chain, frontend/repository, and release-binary E2E checks are all required on its exact merge head; failure screenshots are retained for diagnosis.

### Phase 2

- **Outcome:** complete Rust task and organization domain across the existing four crates and preserved React interface: full task fields, projects, sections, tags, templates, comments, relations, saved filters, search, palette, hierarchy, list/board movement, bulk actions, text/quick-entry parsers, activity, durable operations and conflict-safe undo.
- **Evidence:** `docs/rust-rewrite/evidence/phase-2-outcome.md`; `phase-2-hosted-memory.json`; `phase-2-scale-bench.json`; `phase-2-review-ledger.md`; `phase-2-browser-dogfood/report.md`; twelve visual authorities under `phase-2-visual-baseline/`.
- **Memory and scale:** five-sample frozen workload passed at 6.96 MiB median / 7.13 MiB maximum warm and 7.63 MiB maximum peak. Three deterministic 10,000-task samples passed at 14.87–15.18 MiB warm and 15.35 MiB maximum peak; list/view, search/filter, single-mutation and 25-task bulk/reorder p95 were 3.89, 4.25, 3.90 and 8.69 ms respectively.
- **Validation:** 150 Rust tests, 225 frontend tests and 38 Playwright scenarios passed alongside format, Clippy, type, contract, docs, runtime-boundary, npm/Rust audit, benchmark cleanup and no-Node checks.
- **Dogfood and review:** six browser findings plus all API, database, frontend, accessibility and final closure findings are fixed with focused regressions. Targeted re-review confirmed `P2-CLOSE-001`–`P2-CLOSE-003` fixed with no material finding remaining.
- **Follow-up:** Phase 3 activates recurrence occurrence generation, reminders and the planning/time surfaces over the same single worker and SQLite authority.

### Phase 3

- **Outcome:** recurrence, reminders, Calendar, Matrix, planning/review rituals, Focus Mode, motivation features, Stats, Smart Nudges, and first-party timeblocking now run through the Rust authority while preserving the approved React interface.
- **Evidence:** `docs/rust-rewrite/evidence/phase-3-outcome.md`; `phase-3-temporal-bench.json`; `phase-3-phase1-memory-rerun.json`; `phase-3-review-ledger.md`; twelve visual authorities under `phase-3-visual-baseline/`.
- **Memory and temporal scale:** five final same-head 10,000-task samples passed at 16.7812 MiB median / 23.8047 MiB maximum warm and 25.6328 MiB maximum peak. Calendar, timeblocking, Stats, Nudges, recurrence, 500-affected recurrence reversal, and reminder lease/claim p95 budgets all passed. Two preceding high-I/O Calendar-only failures are retained beside the accepted repeat under the frozen variance rule.
- **Validation:** 314 Rust tests, 294 frontend tests, and 77 Playwright scenarios passed alongside release build, format, Clippy, type, contract, docs, runtime-boundary, npm/Rust audit, visual, accessibility, and cleanup checks.
- **Review:** all reminder/storage findings and `P3-FINAL-001`–`P3-FINAL-016` are fixed with focused regressions; narrow final database re-review found no material issue remaining.
- **Follow-up:** Phase 4 adds data portability, complete backup/restore, settings, hosted controls, token rotation, diagnostics, and maintenance barriers without creating a second live store.

### Phase 4

- **Outcome:** typed server-confirmed Settings, import/export, complete backup and fail-closed restore/recovery, hosted policy/token controls, diagnostics, and multi-client epoch recovery now run through the existing Rust authority while preserving the approved Settings modal.
- **Evidence:** `docs/rust-rewrite/evidence/phase-4-outcome.md`; `phase-4-data-bench.json`; retained `phase-4-data-bench-failed.json`; `phase-4-data-benchmark-protocol.md`; `phase-4-review-ledger.md`; `phase-4-dogfood/report.md`; ten immutable visual authorities under `phase-4-visual-authority/`.
- **Memory and data scale:** three final 10,000-task samples passed at 6.6562 MiB median / 6.8516 MiB maximum post-restore warm memory and 25.2617 MiB maximum peak. Timed JSON export, backup and restore evidence plus exact transfer/restore counts, integrity, cleanup, and restart-boundary checks passed; CSV and Markdown behavior remain covered by focused transfer tests. The preceding 32.8086 MiB restore failure is retained with its root-cause correction.
- **Validation:** 389 Rust tests, 345 frontend tests, and 91 Playwright scenarios passed alongside release build, format, denied-warning Clippy, type, contract, docs, runtime-boundary, npm/Rust supply-chain checks, visual and accessibility gates, benchmark self-check, exact backup/restore evidence, and dogfood.
- **Dogfood and review:** the real production build completed connection, settings, feature-gate, task, export, backup, restore, restart and integrity workflows. `P4-UI-DOG-001` was fixed and rechecked. Database, security, and UI specialist gates approved all named findings with no material issue remaining.
- **Follow-up:** Phase 5 adds native CLI and MCP surfaces over the same Rust application/storage authority without direct competing database ownership.

### Phase 5

- **Outcome:** native Rust CLI and persistent stdio MCP expose the Phase 1–4 feature set through one 87-tool OpenAPI-bound catalog, scope-filtered automation principals, and the existing single-owner HTTP/application path. No direct CLI/MCP SQLite path or runtime Node process exists.
- **Evidence:** `docs/rust-rewrite/evidence/phase-5-outcome.md`; `phase-5-conformance.json`; `phase-5-automation-bench.json`; retained `phase-5-automation-owner-delta-raw.json`; `phase-5-review-ledger.md`; `phase-5-dogfood/report.md`; frozen conformance and benchmark protocols.
- **Conformance:** HTTP, attached CLI, no-owner CLI, and MCP completed the same 17 revisions and produced digest `8b511fadf02c066077e124fd7c4fe63b9d2c30df1ad45778b996c84cc7c5ca70` with state, events, errors, exports, backup, cleanup, and secret assertions passing.
- **Performance:** accepted optimized results passed at 22.092 ms active-owner CLI p95, 62.535 ms no-owner CLI p95, 3.729/0.320 ms MCP create/get p95, 20.4648/20.9922 MiB attached MCP maximum warm/peak, and 21.9805/22.7227 MiB local-owner MCP maximum warm/peak. The raw relative owner-delta failure and explicit durable-SQLite-state disposition are both retained; no absolute ceiling was waived.
- **Review and dogfood:** `P5-SEC-001`–`P5-SEC-004`, `P5-API-001`–`P5-API-018`, and `P5-DOG-001` are fixed with focused regressions and exact-delta approval. Manual use found and closed noisy human mutation rendering; authoritative lifecycle then found and closed the post-discovery temporary-owner exit race.
- **Follow-up:** Phase 6 adds optional Rust AI/provider/voice services and preserved UI over the same catalog/application authority, with zero idle initialization when disabled.

### Phase 6

- **Outcome:** optional Rust provider, chat, tool/approval, scheduling, cloud-speech, and private-secret services now back the preserved AI/voice interface. Browser-only Whisper, Kokoro, Piper, and VAD remain dynamically isolated and hash-gated; disabled startup constructs no provider/model/media runtime.
- **Evidence:** `docs/rust-rewrite/evidence/phase-6-outcome.md`; `phase-6-disabled-matched-release.json`; `phase-6-enabled-benchmark.json`; `phase-6-conformance.json`; `phase-6-wave-5-local-voice-acceptance.json`; `phase-6-dogfood/report.md`; `phase-6-review-ledger.md`; sixteen immutable legacy visual authorities.
- **Performance:** five matched disabled pairs passed at 8.3711 MiB median / 8.8477 MiB maximum warm and 8.9727 MiB maximum peak, only 0.2969 MiB above the 8.0742 MiB Phase 5 parent median. Three enabled local-mock profiles passed at 11.0898 MiB maximum post-session warm and 13.3164 MiB maximum cgroup peak; first-event, completed-turn, cancellation, STT/TTS, cleanup, growth, secrecy, and process gates all passed.
- **Validation:** 837 Rust tests, 606 frontend tests, 133 full Playwright tests, and two opt-in real local-voice acceptance tests passed alongside format, denied-warning Clippy, production build, contracts, docs, runtime/local-asset/visual checks, Rust/npm audits, schema-v6 cross-surface conformance, and both authoritative performance protocols.
- **Dogfood:** exact optimized provider setup, chat/history/read tools, mutation approve/reject, withheld-header cancellation, focused Ask AI, preview-bound schedule application into Timeblocking, VAD call cleanup, backup/restore, and disabled-state recovery passed. `P6-DOG-001`–`P6-DOG-004` are closed with focused regressions.
- **Review:** all persistence, architecture, security, API, tool-run, frontend, accessibility, dogfood, and final security findings are closed. `P6-FINAL-SEC-001` made complete exact generic mutation arguments visible before approval; the narrow recheck approved Phase 6 with no remaining blocker.
- **Follow-up:** Phase 7 adds capability-limited portable plugins without weakening the lazy-disabled, secret, restore, network, or no-runtime-Node boundaries established here.

### Phase 7

- **Outcome:** signed JBP1 Component Model plugins run in one adjacent on-demand Rust child per active profile, with schema-v7 authority, bounded typed capabilities, generation/epoch/session fencing, operator-only lifecycle APIs, declarative host-rendered contributions, the preserved Extensions UI, and three offline signed reference plugins. Ordinary startup links no Wasmtime and launches no host or Node process.
- **Evidence:** `docs/rust-rewrite/evidence/phase-7-outcome.md`; `phase-7-dogfood.json`; separate `phase-7-default-benchmark.json`, `phase-7-rust-benchmark.json`, and `phase-7-typescript-benchmark.json`; Linux/macOS/Windows reference-matrix and Slice 2E result JSON; `phase-7-review-ledger.md`; thirteen immutable legacy visual authorities.
- **Performance:** five-sample authoritative default evidence passed at 5,484,544-byte median / 5,541,888-byte maximum warm and 8,220,672-byte maximum peak; Rust passed at 29,319,168/32,632,832 bytes maximum current/peak against 91,678,720/131,328,000; TypeScript passed at 611,205,120/715,870,208 bytes against 692,418,560/806,824,960. Every sample had zero swap, file-only reclaim, exact process composition, no runtime Node, and complete cleanup.
- **Validation:** workspace format, denied-warning Clippy, all-feature and no-default-feature Rust tests, frontend checks/build, artifact/registry/OpenAPI/catalog checks, author SDK checks, root supply-chain checks, all 13 immutable visuals, optimized product dogfood, Linux cgroup evidence, and Linux/macOS/Windows containment/composition/reference jobs passed.
- **Review:** all package, persistence, runtime, callback, API, UI, evidence, and final security findings are fixed/closed or explicitly disposed. `P7-FINAL-SEC-001`/`002` close terminal/cancel publication and private-body decode-panic races; focused recheck approved the final delta.
- **Follow-up:** Phase 8/9 packaging must enforce the adjacent-host install-directory owner/mode/ACL expectation. Phase 8 adds desktop packaging over the accepted shared core.
