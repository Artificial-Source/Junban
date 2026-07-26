# Architecture

## Overview

Junban is a local-first TypeScript application built around a shared domain core. The same business logic powers the React UI, the Hono API server, the CLI, the MCP server, and most plugin integrations.

The architecture is organized around a few stable ideas:

- Core rules live in services, not in UI or transport layers.
- Persistence is abstracted behind a storage interface.
- Active frontend transports use fetch, while Node owns service bootstrap and persistence.
- AI, voice, plugins, and MCP are first-class subsystems, but they all integrate through the same app data model.

## Top-Level Shape

```text
src/
  main.ts                     Node bootstrap entry
  server.ts                   Hono executable bootstrap/listen entry
  server-app.ts               Non-owning Hono application composition
  server-runtime.ts           Owned Node service lifecycle handle
  server-lifecycle.ts         Process handlers and shutdown budgets
  bootstrap.ts                Node service graph
  bootstrap-web.ts            Internal direct-service/sql.js characterization graph
  bootstrap-web-ai-runtime.ts Lazy AI runtime for that internal graph

  core/                       Business logic services
  storage/                    Storage abstraction and backends
  db/                         SQLite schema, clients, migrations, persistence
  parser/                     Natural-language parsing
  ui/                         React app
  api/                        Hono route modules
  ai/                         Providers, chat, tools, voice
  plugins/                    Plugin runtime and sandbox
  mcp/                        MCP adapters
  cli/                        CLI commands
  config/                     Env, defaults, themes
  utils/                      Shared helpers
```

## Runtime Modes

### Node mode

Used by:

- `src/main.ts`
- `src/server.ts`
- `src/cli/index.ts`
- `src/mcp/server.ts`

Node mode builds services through `src/bootstrap.ts`. The standalone HTTP runtime then passes its parsed environment and service graph into `src/server-app.ts`; importing that application module does not listen, install process handlers, or exit.

This path can use either:

- SQLite storage
- Markdown storage

depending on environment configuration.

### Active frontend transports

Browser/source clients fetch through Vite inline routes by default or the standalone Hono server when configured. Packaged Tauri and packaged hosted access use authenticated fetch to one verified bundled Node 22/Hono/better-sqlite3 owner for AppData `ASF Junban/server/junban.db`. Rust spawns and contains that owner, starts bounded redacted output readers, writes and flushes the exact wire-protocol-v2 admission frame, waits for exact readiness, and returns an in-memory loopback URL/token only to the trusted renderer. Node does not acquire the owner guard, recover or create storage, load the service graph, initialize plugins, or bind the listener before consuming the first complete exact admit line. That line is irrevocable startup authority independent of chunk boundaries and later control; post-admission shutdown or invalid control can terminate authorized startup but does not retroactively guarantee zero effects. Hosted access uses the same owner and database; it expands only the validated Host/origin allowlist while the listener remains loopback-bound.

Before packaged readiness, Node reads the strict staged Drizzle metadata and exact SQL inventory once into a bounded immutable migration snapshot. It validates the standard schemas and every row of both `__junban_web_migrations` and `__drizzle_migrations` as canonical prefixes. A published legacy sql.js image may recover an absent or empty native journal only from a valid web prefix; a healthy native prefix may extend an older web prefix. After a validated backup, `BEGIN IMMEDIATE` precedes a fresh journal read, and only that transaction-local state authorizes bound handoff rows and the remaining suffix from the same in-memory snapshot. Node never re-reads migration resources during execution or infers applied status from application tables; malformed, unknown, future, duplicate, out-of-order, gapped, or conflicting authority fails closed on the published generation without touching the legacy source or cutover backup. Healthy current Drizzle and empty databases remain valid and idempotent.

### Packaged desktop authority and lifecycle

Main receives the full native runtime authority; Quick Capture has a separate command and exact smaller connection response with no hosting metadata. Before main admits that response, `src/ui/main.tsx` installs a storage-free native shutdown bridge and requires native's positive readiness acknowledgement before runtime admission or graph import. If that invoke has an ambiguous failure, the installed listener is retained while Retry confirms readiness before retrying sidecar admission; native treats an unready bridge as unavailable and safely stops the sidecar itself for explicit Quit/Restart rather than waiting for an event acknowledgement. Thus a failed sidecar/config/migration/readiness admission stays on the recovery shell; API module constants cannot initialize with a relative `/api` base. The packaged API adapters therefore use authenticated fetch and `useDirectServices()` remains false. Quick Capture still loads a separate event-only graph; its capability admits only that limited read-only connection command, not full config, retry, port/hosting changes, token rotation, restore, restart, autostart, filesystem, or other main-window operations. Config failure renders a focused accessible instruction to open the main recovery window and never imports direct storage.

Rust owns strict native runtime config v2: loopback port, hosted-access state, a sorted/deduplicated maximum-eight ASCII DNS hostname allowlist, and a monotonic generation. A strict v1 `{ port }` file migrates atomically to hosted-off v2 without changing its separate 256-bit token; malformed, unknown, or interrupted config fails closed. Every config/token mutation stops the existing child, atomically publishes native authority, and returns only after authenticated readiness. A failed post-write start remains recoverable because main retry reloads and explicitly replaces stale renderer authority. Hosted-off always binds `127.0.0.1`, disables static frontend serving, and admits only loopback/Tauri Hosts and origins. Hosted-on keeps that loopback bind and same database/process, serves the packaged frontend, and adds only configured exact Host values and `https://<hostname>` origins. Junban only displays `tailscale serve --bg http://127.0.0.1:<port>`; it never executes or configures Tailscale.

The bundled executable also exposes one exact `recover-pre-cutover` operation. Rust starts it without API credentials under the same parent containment and admission sequence as the HTTP child. It acquires the shared SQLite process guard only after admission, resolves or creates a hash-bound recovery transition, emits one bounded completion/error message, and exits without composing services or listening. Normal sidecar and served startup resolve any pending transition while holding that guard and before storage bootstrap. Pre-admission EOF or valid shutdown is a clean no-op; malformed control fails closed. The bundled wire protocol is `2`, while durable `storage-authority.json` and explicit-recovery transition markers remain on their separately pinned protocol `1`; a wire bump never rewrites or invalidates those persisted marker schemas.

### Internal web/sql.js characterization graph

`src/bootstrap-web.ts` retains the direct-services/sql.js graph for focused characterization, one-time legacy cutover, and recovery coverage. Markdown remains Node-only. No active browser, packaged Tauri, or hosted transport selects this graph.

The internal direct-services path lazy-loads AI runtime code through `src/bootstrap-web-ai-runtime.ts` so the internal graph does not pay that startup cost until needed. `src/application-lifecycle.ts` owns sql.js dirty revisions, quiescing, flush, and disposal, while `src/ui/native-lifecycle.ts` owns the renderer-shell handshake. A mutation-tracked `IStorage` decorator performs a non-mutating lifecycle reservation before every low-level write and outer transaction, including direct plugin, AI/chat, settings, and tool writes. It classifies dirty state only after a successful write or outer commit, so rejected work never reaches SQLite. Explicit host-only capabilities permit final plugin storage/settings writes during `onUnload()` and restored `onLoad()`; the latter expires when the hook settles, and neither authorizes ordinary UI/API or domain writes. Revision-based debouncing serializes internal sql.js writes, preserves mutations made during older writes, and retains failed revisions for bounded retry. The legacy fixed native durability commands remain for internal sql.js characterization and explicit legacy recovery, but packaged production never imports that persistence graph or writes the active server database through renderer bytes. Internal persistence preserves logical temp/marker ordering and remains explicitly best effort under power loss. Both direct and fetch-mode native preparation first dispatch a joined renderer event. This lets reminder delivery pause, drain, and durably release its lease before direct storage quiesces. Joined runtime preparation then snapshots active plugins, runs each unload once, final-flushes cleanup writes, and leaves sql.js open. A failed flush or native completion joins asynchronous cancellation, reloads exactly that snapshot, and only then dispatches/join renderer cancellation so reminder ownership can resume. Acceptance resumes only after complete restoration; partial reload failure keeps the snapshot and quiescence for an explicit cancellation retry. `disposeServices()` performs irreversible closure only after successful preparation.

### Desktop shell behavior

The Tauri shell in `src-tauri/` owns OS-level desktop behavior that does not belong in React. The native tray/menu-bar icon embeds a transparent template icon, left-click restores the main window, and the tray context menu provides Show, Hide, and Quit actions. The initial main window is native-hidden and normal setup explicitly reveals it, avoiding a login-start flash. The independently optional Tauri autostart integration uses macOS LaunchAgent semantics and the exact `--hidden` argument; login starts still initialize the ordinary app/server in the tray, while a manual single-instance launch reveals and focuses an existing hidden process. Explicit Quit remains the server lifetime boundary. On all desktop platforms, closing the main window hides it in the background instead of exiting; on macOS, reopening from the Dock also restores focus. Explicit tray/OS quit and updater restart requests use the typed `{ action: "quit" | "restart" }` native-to-renderer contract. Native exit is prevented; `main.tsx` owns one idempotent main-renderer listener before packaged runtime admission, so the recovery shell acknowledges Quit without importing the application, API, direct-service, or sql.js graph. The same bridge is installed before normal main application startup in fetch-mode `tauri dev`; Quick Capture remains excluded. Rust records whether the bridge is positively ready: before that acknowledgement, explicit Quit/Restart stops the managed sidecar and exits/restarts natively instead of waiting for a nonexistent renderer event. An ambiguous readiness failure retains the installed listener and blocks packaged admission until Recovery Retry receives a positive acknowledgement; no duplicate listener is installed. Repeated prepare and cancel requests join their in-flight operation. The internal direct-runtime characterization delegates to its active-plugin snapshot/unload/final flush; packaged fetch mode explicitly waits for registered renderer-local teardown, then Rust drains/stops the server before process quit or restart. Only then does the renderer acknowledge. For the internal graph, a failed acknowledgment first waits for complete snapshot reload, then cancels native shutdown and restores the main window. If restoration fails, that shell retains the direct runtime for retry and both shell/direct mutation owners remain quiesced; the lifecycle alert reports the degraded state rather than claiming acceptance was restored. The renderer has no general Tauri process restart capability. Browser unload remains best effort and is not described as an acknowledged durability boundary. The quick-capture webview is created lazily when the global quick-capture shortcut is used so startup only creates the main webview. Rust intercepts native close for this auxiliary window and hides it rather than destroying the webview, preserving unresolved draft/request/timer/listener state across Alt+F4, Cmd+W, or the window close control. Quick Capture never installs the main shutdown listener or service bootstrap and has a separate least-privilege capability limited to targeted events, self-hide, and read-only packaged runtime admission; filesystem, updater, global-shortcut, runtime mutation/recovery, native durability, and shutdown commands remain main-only. Its lightweight versioned IPC handshake is targeted between `quick-capture` and `main`: the capture window retains one stable logical request ID and draft until the main window reports a typed task mutation outcome. Only durable acknowledgement clears the draft automatically; a known applied/persistence-pending outcome disables domain resubmit, permits an explicit exact-identity/payload persistence replay check, and otherwise directs recovery to the main application's existing **Retry save** path. The ID is also the task application idempotency key, so timeout or lost-ack replay cannot duplicate domain mutation, changed-payload reuse conflicts before task creation, and terminally unverifiable identities never fall back to a replacement key.

## Service Graph

`src/bootstrap.ts` is the active Node composition root. `src/bootstrap-web.ts` is retained as the composition root for the explicitly internal direct-service/sql.js characterization graph.

They assemble:

- Storage
- Core services
- Event bus
- Plugin infrastructure
- Command and UI registries
- AI provider and tool registries
- Chat manager where relevant

This keeps the rest of the codebase working against explicit services instead of creating hidden global dependencies.

## Core Domain Layer

The core domain lives in `src/core/`.

This layer is responsible for task, project, tag, section, template, stats, and related domain behavior. It should remain the single place where business rules are enforced.

Design rules:

- UI code should not duplicate task rules.
- API routes should delegate to services.
- CLI and MCP should reuse the same core behavior.
- Plugins should extend the app through approved APIs, not by bypassing core rules.

Related domain schemas and shared types live in `src/core/types.ts`.

## Storage Layer

The storage boundary is `src/storage/interface.ts`.

Current backends:

- `src/storage/sqlite-backend.ts`
- `src/storage/markdown-backend.ts`

The purpose of the interface is to let the rest of the application work in terms of capabilities rather than backend details.

### SQLite path

SQLite is the default active path. Node and the packaged Hono owner use better-sqlite3; the internal browser-side characterization graph uses sql.js.

Supporting files live in `src/db/`:

- `schema.ts` for the Drizzle schema
- `client.ts` for Node SQLite access
- `client-web.ts` for the internal `sql.js` characterization graph
- `migrate.ts` and `migrate-web.ts` for active and internal-characterization migration parity
- `persistence.ts` for internal web/sql.js persistence and legacy recovery helpers

### Markdown path

Markdown mode stores data in files and exists for users who want a more human-readable, git-friendly format.

It is supported only in Node runtime paths.

## Frontend Architecture

The React application lives in `src/ui/`.

Main areas:

- `app/` for shell-level composition helpers
- `components/` for reusable UI pieces
- `views/` for screen-level features
- `context/` for shared app state and facades
- `hooks/` for reusable behavior
- `api/` for frontend data access
- `themes/` for theme management and tokens

### Frontend data access

Active UI data access is fetch-based:

- Browser/source clients use Vite inline routes or the standalone Hono backend.
- Packaged Tauri and hosted access use the bundled Hono/better-sqlite3 owner at AppData `ASF Junban/server/junban.db`.

`src/ui/api/direct-services.ts` remains only for the internal direct-service/sql.js characterization graph. Frontend changes should identify the active fetch transport; direct services matter only to that internal harness.

### Frontend composition

`src/ui/App.tsx` is the top-level orchestration layer. It brings together:

- Routing
- App state
- task handlers
- keyboard shortcuts
- reminders
- modals and overlays
- layout composition

State is intentionally split across hooks and contexts instead of using a global third-party state library.

### Reminder delivery ownership

Reminder scheduling and duplicate prevention are backend state, not renderer timer state. `ReminderDeliveryService` delegates atomic global owner leases, occurrence claims, completion, stale cancellation, and bounded retries to the selected storage backend. `src/ui/api/reminders.ts` maps the same operations to authenticated fetch requests or internal direct-adapter application operations with stable logical-action identities.

`useReminders` is one lease client. `App` starts it only with a complete authoritative persisted-settings snapshot, then refreshes and fixes one exact persisted channel/volume snapshot before every claim/delivery batch; refresh failure pauses the batch. `SettingsContext` serializes local writes, refetches reads raced by a write, and fences stale hydration responses so another client or a delayed request cannot silently restore obsolete channel authority. The worker acquires a 90-second lease and renews every 30 seconds. Its server-authored relative TTL is charged against request-start wall and active monotonic elapsed time before a response can install only the remaining dual-clock budget; TTL exhaustion, backward wall movement, or expiry of the prior local generation during renewal invalidates authority and requires authoritative reacquisition, while no server timestamp is compared with client wall time. Resume-like visibility/online/`pageshow`/native-heartbeat signals synchronously invalidate the local generation before coalescing into non-overlapping bounded checks. Lost claim responses retain one logical key, and storage returns an active claim only to the same owner. It verifies the current task/time and owner generation at every awaited boundary before channels run. System, toast, and awaitable sound outcomes are isolated; successful channel names alone are acknowledged. After any channel accepts, in-memory state permits only a stable delivered-acknowledgement retry, leaving only process crash between external acceptance and durable acknowledgement as the documented narrow at-least-once window. Native shutdown drains those acknowledgements; an ambiguous release must replay its retained identity to an unambiguous result before cancellation can reacquire, and the next shutdown rotates to a fresh release identity. Renderer code never clears reminder intent directly.

The Tauri shell owns a separate 30-second Rust thread that emits typed sequence/time heartbeats to the main webview even when close-to-tray hides it. This is a catch-up trigger, not native scheduling: suspension is reconciled on the next emitted tick, and full process exit stops delivery. The only native notification commands are main-window generated permissions for status, permission request, and an immediate fixed-heading notification with bounded occurrence/task/title input. Native acceptance cannot prove an OS banner escaped Focus/Do Not Disturb policy. See [Reminder Notification Delivery](NOTIFICATIONS.md).

## API Layer

The standalone backend is built on Hono with an explicit application/process boundary:

- `src/server-app.ts` is the testable composition root. `createServerApplication()` receives parsed `Env` and a borrowed `AppServices` graph, creates isolated middleware state, mounts `src/api/` routes, serves optional frontend assets, and exposes idempotent app-local disposal. `createServerApp()` is the fetch-app convenience factory and retains the same `dispose()` handle on its returned Hono app. Neither factory unloads plugins or clears the shared event bus.
- `src/server-runtime.ts` creates the explicit owned runtime handle around a bootstrapped service graph. Only the bootstrap/process owner retains and disposes this handle; its idempotent disposal permanently stops the plugin loader and then clears runtime event listeners.
- `src/server-lifecycle.ts` owns independently removable process handlers and joins repeated signals behind one shutdown. It bounds request drain and runtime disposal as separate phases, permits disposal only after drain is confirmed, and keeps a final deadline beyond both phase budgets. A drain timeout forces a failure exit without tearing down shared services that active handlers may still hold.
- `src/server.ts` is the executable only. It loads and validates environment configuration before bootstrap, retains the owned runtime, loads plugins, listens, owns stdout/startup diagnostics and process handlers, and closes the listener before disposing the runtime during a confirmed graceful shutdown.

The application composition is responsible for:

- Wiring request handling to injected core services
- explicit-token authentication, Host validation, CORS, and security headers
- default and voice request body limits plus per-application authentication-failure rate limits
- the minimal public health response and guarded test reset route
- route-specific validation and mapping domain errors to HTTP envelopes
- static frontend asset and SPA fallback behavior when enabled

Keeping executable lifecycle and service ownership out of the application factory allows Vitest and integrations to construct, dispose, and reconstruct multiple complete Hono applications over one service graph without opening sockets, leaking signal/fatal handlers, or tearing down siblings. Middleware order and Milestone 2 auth/security contracts are shared with production because tests exercise the same factory.

The API layer should remain thin. Domain logic belongs in `src/core/`. The Vite inline API middleware used by development/browser paths keeps the same request body limits and shared route contract helpers as the Hono server for contract-sensitive routes, including AI config updates, voice proxy sanitization, and the first-party timeblocking RPC bridge.

### Remote Server mode

The `src/server.ts` executable can run as a local-only API, a LAN/Tailscale API, or a one-port Remote Server. Remote Server mode is centralized single-owner remote access: one host owns the backend/storage, and client devices send API requests to that host. It is not offline sync or multi-user collaboration.

Key controls:

- `API_HOST` and `API_PORT` choose the bind address and API port.
- `API_ALLOWED_ORIGINS` extends CORS beyond the default localhost and Tauri origins.
- All `/api/*` routes require an explicit configured `API_TOKEN`, except OPTIONS and `/api/health`. Omitting it does not issue a credential or permit protected reads/mutations. `/api/session-token` and runtime-cookie bootstrap are removed; socket/Host/origin/forwarding metadata never proves local-user identity. Non-loopback binds additionally refuse startup without a token. `/api/health` returns only `{ ok: true }` because it is public. `/api/test-reset` is only registered in test/E2E mode, but it still requires the normal API credential and is restricted to loopback clients.
- API requests are Host-header validated against loopback/default hosts plus `API_ALLOWED_HOSTS`, and failed authentication attempts are logged and rate-limited in memory. Host and CORS allowlists constrain exposure but are never authentication.
- `API_SERVE_FRONTEND=true` serves the built React app from `FRONTEND_DIST_PATH`, with `/api` remaining reserved for API routes. Client assets have no token build variable; users enter the shared full-admin token per device at runtime.
- `pnpm share:host` writes the canonical packaged AppData `ASF Junban/server/junban.db` path and enables desktop storage authority. The standalone host and packaged sidecar use the same exclusive SQLite process guard, so only one process may own that database; `owner.lock` is atomic bounded diagnostics rather than PID-liveness authority. Operators must close one surface before starting the other.

The frontend data layer still owns client path selection. In browser/source-run builds, `src/ui/api/helpers.ts` gives an environment-managed `VITE_API_URL` precedence over a per-device remote API setting before falling back to `/api`. Settings reports that effective source and makes env-managed URLs read-only, so a client cannot claim to be local while requests remain remote. Every Tauri runtime hides/ignores arbitrary Remote Server configuration. Production packaged Tauri uses only its Rust-installed `127.0.0.1` sidecar base and in-memory token; `pnpm tauri:dev` preserves `VITE_USE_BACKEND=true`, uses only Vite's local proxy and the dev Hono profile, and exposes a token-only control for that fixed backend without bundling the secret. Fetch-mode browser modules use `apiFetch()` so a credential is attached only to the selected API base, without leaking to unrelated URLs.

## AI Architecture

The AI subsystem lives in `src/ai/` and is separated into a few parts:

- Provider registry and adapters
- Chat/session orchestration
- Tool registration and execution
- Voice provider support

### Provider model

Providers are registered through registry factories for Node and browser contexts.

This allows:

- Multiple built-in providers
- Different loading strategies between runtimes
- Plugin or extension-based provider growth without rewriting the app core

### Tool model

Built-in AI capabilities are registered through `src/ai/tool-registry.ts`.

Tools act on shared Junban services and data rather than owning separate state. This keeps AI actions aligned with normal app behavior.

### Design intent

- AI is optional
- Provider failures should degrade gracefully
- Tool calls should reuse existing domain services
- Browser startup should avoid eagerly loading unnecessary AI code

## Voice Architecture

Voice support lives under `src/ai/voice/`.

The voice subsystem uses provider abstractions similar to the text AI subsystem. The codebase supports browser-native, hosted, and local model paths.

Voice-related UI logic lives in the frontend, but provider/runtime logic stays in the AI voice layer.

## Plugin Architecture

Plugins are implemented through `src/plugins/` and loaded from the `plugins/` directory.

Key pieces:

- Manifest parsing and validation
- Trusted community-plugin VM execution that reduces accidental host access but is not a hostile-code sandbox
- Permission-gated API surface
- Command, UI, and settings registration
- AI extension hooks where allowed

### Plugin design rules

- Plugins should not get unrestricted access to internals.
- Capabilities should be explicit through permissions.
- The plugin API should stay understandable enough for plugin authors and code generation tools.
- Internal plugin infrastructure and author-facing APIs must evolve together.

## MCP Architecture

The MCP server lives in `src/mcp/` with `src/mcp/server.ts` as the entry point.

It exposes Junban functionality to external AI clients over stdio by adapting:

- tools
- resources
- prompts

Critical constraint:

- Because MCP uses stdio for protocol traffic, code in this path must avoid incidental stdout logging.

## CLI Architecture

The CLI lives in `src/cli/` and reuses the same application core as the rest of the system.

Its role is to provide a lightweight terminal interface without forking business logic.

## Eventing And Cross-Cutting Behavior

The app uses an internal event bus for cross-cutting reactions such as persistence hooks, plugin notifications, and feature-level updates.

This allows subsystems to respond to domain changes without forcing tight coupling between every layer.

## Data Flow Examples

### Task creation

```text
User input -> parser -> core task service -> storage backend -> event bus -> UI refresh / plugin reactions
```

### Frontend request path

```text
React component -> src/ui/api/ -> fetch -> Vite inline route or Hono route -> core service -> storage
```

### AI action path

```text
Chat UI or voice UI -> AI pipeline/provider -> tool registry -> core service -> storage
```

### Plugin load path

```text
Plugin discovery -> manifest validation -> restricted runtime setup -> permission-gated API injection -> onLoad
```

### MCP path

```text
External agent -> MCP stdio server -> MCP adapter -> core service/tool registry -> storage
```

## Testing Strategy

The test suite mirrors the architecture:

- Unit tests for core logic and helpers
- UI tests for frontend behavior
- integration tests for cross-layer flows
- end-to-end tests for user-facing scenarios

The goal is to verify behavior at the layer where a change actually lives while still covering the high-value end-to-end paths.

`pnpm test:packaged-runtime` covers the packaged authority cutover, exclusive packaged/served SQLite guard, stale diagnostic-marker reclamation, crash-resumable explicit recovery, pre-import renderer gate, runtime credential installation, and controlled complete-backup restart that Playwright's `dev:full` path cannot exercise. Rust unit tests cover config privacy, one-shot recovery admission, manager state, protocol parsing, and parent containment compilation; the staged-artifact smoke runs both HTTP and token-free recovery operations in the actual built Node runtime. `pnpm test:direct-runtime` separately retains the internal `createWebDb()`/sql.js direct-service harness with disposable mocked files and flush/dispose/recreate proof; it is not an active packaged or browser transport.

## Documentation Map

Use these docs alongside this architecture overview:

- `docs/frontend/COMPONENTS.md`
- `docs/frontend/VIEWS.md`
- `docs/frontend/CONTEXT.md`
- `docs/frontend/API_LAYER.md`
- `docs/backend/CORE.md`
- `docs/backend/DATABASE.md`
- `docs/backend/STORAGE.md`
- `docs/backend/AI.md`
- `docs/backend/VOICE.md`
- `docs/backend/MCP.md`
- `docs/backend/PLUGINS.md`
- `docs/backend/CLI.md`

`docs/README.md` is the canonical documentation index and ownership map.

## Practical Guidance

When changing this codebase:

1. Identify the owning layer first.
2. Confirm which runtime path is active.
3. Keep business rules in core services.
4. Keep transport/UI layers thin.
5. Preserve storage and plugin boundaries.
6. Update the mapped docs in the same change.

## 9+ remediation notes

- The production target for this remediation is trusted local-first desktop/web usage, not a public multi-user SaaS or untrusted plugin marketplace. Protected standalone and Vite-inline API access always requires an explicit `API_TOKEN`; no network-derived cookie/bootstrap mode remains.
- Hono and Vite remain separate route adapters. Tasks, projects, tags, sections, templates, and stats share typed transport-neutral operations, URL/ID parsing, and a three-adapter parity suite; HTTP status/envelope mapping remains adapter-owned. Vite service bootstrap is inside canonical response handling. Internal direct-adapter mutations use a runtime-scoped idempotent gateway that distinguishes pre-commit failure from committed state awaiting persistence and retries persistence without re-running service work. Other domains should converge incrementally without moving authentication into application operations.
- Community plugins are a trusted-code extension mechanism until process/OS isolation exists. Rich built-ins remain first-party extensions.

## Calendar-day and recurrence semantics

Date-only `YYYY-MM-DD` values are floating calendar dates. Timestamp instants are classified by the consuming runtime: browser-local for UI, process-local for CLI/local services, and explicit UTC for MCP resources. Shared helpers own this boundary; consumers must not classify days by truncating ISO strings. Monthly recurrence preserves its original day anchor, clamps to the last valid day in short months, and restores the anchor in later months without timezone effects for floating dates.

## Complete-backup cutover

Complete backup uses a strict versioned projection rather than generic task transfer. Restore admission validates the whole artifact and restore-ready target before an atomic backend transaction. Durable restore authority is committed with imported data for same-key replay; Node/Vite runtime barriers and direct sql.js flush-before-reload prevent requests or reloads from observing a partially cut-over graph.
