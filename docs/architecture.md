# Architecture

This document records the stable architecture boundaries for the Junban Rust rewrite. Implementation detail is added by the phase that owns each boundary. The live plan is [`../goals/rust-rewrite/execplan.md`](../goals/rust-rewrite/execplan.md).

## Goals

- Preserve the approved React interface while replacing the shipped runtime with Rust.
- Deliver Tailnet/web first; desktop, CLI, and MCP share the same application core.
- Keep optional AI, voice, and plugins off the default startup path when unused.

## Repository layout

```text
crates/           Rust workspace crates (created when their phase starts)
src/              React frontend only
src-tauri/        Thin Tauri desktop shell and embedded startup page
tests/            Cross-surface acceptance coverage
docs/             Canonical documentation
goals/            Live plans and evidence
```

Phases 1 and 2 implement the hosted product in `junban-domain`, `junban-app`, `junban-storage`, and `junban-server`. The React client consumes only the generated HTTP contract; later surfaces reuse these same application boundaries.

## Crate boundaries

| Crate                | Responsibility                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `junban-domain`      | Pure task entities, UUID IDs, title validation, civil dates and UTC instants                                                                               |
| `junban-storage`     | SQLite schema/migrations, profile lock, receipts, activity and durable events                                                                              |
| `junban-app`         | Framework-free task use cases and application-owned repository/event ports                                                                                 |
| `junban-server`      | Axum composition, HTTP DTO/OpenAPI authority, principal/scope auth, static serving, SSE, and reusable API-only owner runtime                               |
| `junban-cli`         | Native CLI session, HTTP executor, versioned automation catalog, and human/JSON commands                                                                   |
| `junban-mcp`         | Native MCP stdio server exposing tools, resources, and prompts over the CLI session and automation catalog                                                 |
| `junban-ai`          | Optional lazy chat/speech provider clients (no default-startup construct)                                                                                  |
| `junban-plugin-sdk`  | Exact WIT, source/runtime manifests, JBP1/JRI1 trust, artifact tooling, capability/dependency inspection, and private protocol contracts; no runtime owner |
| `junban-plugin-host` | Adjacent on-demand Wasmtime child with selective linking, bounded multi-plugin runtime ownership, typed callbacks, deadlines, and cleanup                  |

Rules:

- `junban-domain` depends on none of HTTP, SQLite, Tauri, Wasmtime, AI vendors, or frontend tooling.
- HTTP, CLI, MCP, desktop, AI tools, and plugins invoke the same application use cases.
- Avoid a generic “shared” crate. A type belongs to the layer that owns its meaning.
- Transport DTOs are not domain entities.
- AI chat tools mutate only through `junban-app`; raw provider API keys live outside SQLite in profile-private `ai-secrets.json`.
- Browser-local speech (Whisper/Kokoro/Piper/VAD) runs in the page with pinned manifests and same-origin workers; it is not a server subsystem. Operator guide: [`ai-and-voice.md`](ai-and-voice.md).

## Runtime ownership

At any moment, one process owns a profile’s SQLite authority. `fs4` acquires an exclusive profile lock before SQLite opens. The lock remains attached to every repository clone, so it cannot release while a connection is still usable. Private `runtime.json` records the owner's loopback address, process and instance IDs, format version, and a pin for its per-start TLS key. A CLI/MCP client must authenticate each automatically discovered connection against that pin before it sends a bearer. The public health ID is not authentication. When no owner is available, an in-process API-only owner (`LocalApiOwner`) must acquire the same exclusive lock for the lifetime of the command or session.

`HostedOwner` composes the binary, desktop shell and API-only fallback. It binds the listener, publishes discovery, starts eligible participants, and joins restore, AI/speech, plugin and reminder work before removing discovery and releasing the profile. Recovery owns the lock but starts neither a database worker nor a native reminder participant. Only the desktop supplies a native presenter. `notifications.channels` remains the single native-delivery preference; the system capture binding is stored in the same SQLite settings aggregate.

The private host policy distinguishes immutable listener/CLI authorities from retained custom hostnames and their enabled switch. Legacy hostname arrays keep their previous effect. A new profile starts without custom hosting. The desktop can use an ephemeral loopback port when the preferred port is busy and custom hosting is off.

The desktop's embedded startup window can show Retry or Quit before any listener exists. Once the owner is ready, the native shell creates the main webview at its exact loopback root; in-page navigation uses hash routes. Quick Capture is a separate, lazy document at `/capture.html`. Neither opens a second database connection. The desktop Quit shortcut and the tray's Quit action stop the owner. Closing the main window hides it only when the tray is usable. On Linux a missing tray host makes Close drain and quit instead. Restoring a backup fences the old workspace and shows a restart-only document with a Quit action, including when another client initiated restore.

Authenticated requests resolve a principal after Host/origin checks: the operator bearer, a desktop-only launch bearer restricted to its exact loopback authority (no raw token rotation or credential administration), or a hashed automation credential with exact scopes `read`, `write`, and/or `data`. Route authorization is centralized and runs before body materialization and maintenance admission. Automation credentials live in private `automation-credentials.json` (not SQLite); operator-only routes cover token rotation, hostname policy, credential admin, restore/recovery mutations, diagnostics, and reminder delivery control-plane.

One long-lived OS thread owns one bundled `rusqlite` connection. Async callers send typed commands over a standard channel and await Tokio one-shot replies; SQLite work never blocks a Tokio executor thread. The connection uses WAL, foreign keys, a 2.5-second busy timeout, `NORMAL` synchronization, and a 250-page (~1 MiB) WAL auto-checkpoint bound (below SQLite's 1000-page default) so commit-path checkpoints stay small. There is no pool.

Tasks, projects, sections, tags, templates, comments, directed relations and saved filters share one workspace. A global revision orders task activity and durable events. A mutation commits its complete effect, canonical-request receipt, activity summary, revision and event together; bulk and cascade work is capped at 500 affected tasks. The SQLite worker signals live subscribers after the successful outer commit and before replying, even if the requester has disconnected. A rollback or an exact replay publishes nothing. Replays return the original bytes and generated IDs; reusing an operation ID for a different canonical request conflicts. Supported task operations retain bounded before/post material for undo.

## HTTP contract and live updates

Transport DTOs live in `junban-server`, not the domain. Utoipa derives the deterministic checked contract at `openapi/junban-v1.json`; `openapi-typescript` generates `src/ui/api/generated.ts`. `pnpm contract:generate` updates both and `pnpm contract:check` regenerates into a temporary directory without mutating the checkout.

SSE clients subscribe before durable catch-up. Revision IDs deduplicate queued/live overlap, and a lagged in-process receiver catches up from SQLite again. Catch-up pages are bounded to 100 events and 2 MiB; retained history is bounded to 2,048 events and 64 MiB, with an explicit resync signal when a client falls behind retained history. This makes SQLite—not the broadcast queue—the live-change authority. Each forwarder selects on client disconnect, process shutdown cancellation, and broadcast work so dropped responses and SIGINT/SIGTERM both release the task promptly. Concurrent SSE connections are hard-capped per process.

Reminder delivery uses one process-global Tokio wake coordinator and an authenticated ephemeral `GET /api/v1/reminders/events` stream. When no reminder is scheduled, the coordinator waits for a notification without polling. For a future reminder it resamples civil time at least every 60 seconds, and recomputes on committed mutations or successful reminder control-plane changes. A due reminder broadcasts a content-free `reminders_due` signal with a process-local sequence. Overdue wakes throttle at 30 seconds unless notified. These wakes do not change the global revision. Reminder streams share the same 64-connection cap as `/api/v1/events`.

## Durable AI response authority

AI chat uses ordinary schema-v6 session/message/run rows. Daily briefing durably reserves only one assistant streaming message carrying the server-local `briefing_date`; a partial unique expression index permits at most one streaming/completed briefing for a profile date while failed/cancelled attempts remain history. Provider context adds one ephemeral server-owned user instruction with the exact date, read-only `plan_my_day`-first/no-apply language, and confirmed default energy when configured. No scheduler table or durable synthetic user message is involved.

Edit, retry, and regenerate are typed suffix rewrites. Basic chat and typed actions share the same provider/configuration/context/credential preflight under the AI reconfiguration admission mutex before one storage transaction preserves the exact prefix, rejects an active suffix, tombstones removed run IDs for the 30-day receipt horizon, deletes the suffix, appends one completed user plus streaming assistant/run seed, and recomputes quotas. Invalidation session IDs are historical metadata independent of live session deletion and expire only with their receipt horizon. The setup task owns the response sender, SSE permit, mutex, request, and runtime admission through commit, so a dropped handler still terminalizes its durable run without cancelling unrelated runs. Exact terminal retries replay the retained seed and SSE transcript without provider setup or egress.

Mutation tools require an approval bound to canonical tool name and arguments before `AppService` dispatch; streaming uses versioned local SSE envelopes rather than vendor frames. The response-action and chat routes are operator-only HTTP/SSE and intentionally do not extend the frozen CLI/MCP catalog. Configuration, credentials, tools, local voice, and operator troubleshooting: [`ai-and-voice.md`](ai-and-voice.md).

## Frontend boundary

- `src/` is React/Vite/Tailwind only.
- Node and pnpm build and test the frontend; they are not shipped runtimes.
- The Rust server serves the production UI from `dist/`. Browser fixtures and voice acceptance run from a separate QA build in `target/qa-web/`, never from the shipped artifact.
- Components should not import backend, storage, or Node APIs.

## Plugin architecture

Portable, capability-limited packages use the checked-in `junban:plugin@0.1.0` Component Model WIT. `junban-plugin-sdk` is the pure authority for typed author and runtime manifests, bounded JBP1/JRI1 construction and Ed25519 verification, component import/export inspection, dependencies, capabilities, grants, generated WIT bodies, and the fenced parent/child protocol. The `junban-plugin-artifact` CLI derives and signs packages and indexes; the permanent Python wrapper publicly verifies the source manifests, retained components, signed offline registry, content-addressed packages, public keys, and generated server include table. The SDK constructs no process or Wasmtime object and owns no SQLite, HTTP server, profile path, or credential.

`PluginRuntimeSupervisor` owns one adjacent, on-demand `junban-plugin-host` child for a bounded graph of at most 16 plugins. The parent authenticates the private protocol session, enforces compile/load and command deadlines by kill/reap, serializes lifecycle changes, and fences every generation, activation epoch, runtime session, invocation, callback, and contribution action. Server callback adapters are the capability authority: only manifest-declared and operator-granted task/query/effect, KV, settings, log, HTTPS, clock, and service calls can reach application validation. A lazy event worker starts only when runtime reconciliation leaves a non-dormant graph; ordinary startup with no enabled plugin starts neither worker nor child and does not initialize Wasmtime.

Exact `wasmtime` and `wasmtime-wasi` 36.0.23 remain confined to the child. It re-inspects imports, selectively links only granted Junban interfaces and Rust's exact five frozen WASI 0.2.6 interfaces, and gives TypeScript zero WASI. One Engine owns limited per-plugin Stores; watchdog deadlines, fuel, memory/table/stack/output bounds, cancellation, and failed-Store replacement contain guest work. Wasmtime parallel compilation uses one lazily initialized Rayon pool bounded to two 1-MiB-stack workers. The server owns supervision and static SDK/registry authority but links no Wasmtime.

Operator-only OpenAPI routes expose package inspection/install, local publisher trust, Restricted Mode, dependencies, grants, typed settings, lifecycle, the bundled signed registry, and declarative contributions. The bundled Pomodoro, automation, and TypeScript references execute without runtime Node. The React Extensions UI renders only server-confirmed declarative trees; arbitrary plugin React, HTML, and JavaScript are excluded. Restore drains the supervisor, leaves the runtime dormant, disables every restored plugin, requires package re-verification/resync, and requires explicit permission review before re-enable. Product, operator, author, signing, cleanup, and restore details: [`plugins.md`](plugins.md).

## Dependency policy

- Prefer the smallest complete dependency set for the current phase.
- `cargo-audit` and `cargo-deny` are mandatory CI checks for the production Rust dependency graph. CI installs pinned prebuilt tool binaries rather than compiling those tools from source on every run.
