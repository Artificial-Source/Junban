# Frontend API Layer Reference

> Every file in `src/ui/api/`, plus the Vite inline API siblings that serve `/api` during default dev runs.

---

## Architecture Overview

The API layer provides a unified interface for the React frontend to interact with backend services. Calls run through one of two paths:

1. **Fetch mode** (browser/source-run and packaged-desktop default) -- makes HTTP `fetch` calls to `/api/*`, a per-device remote server URL, `VITE_API_URL`, the Hono server, Vite's inline API plugin/proxy, or the packaged token-protected loopback sidecar depending on the runtime.
2. **Direct-services adapter (internal characterization only)** -- focused harnesses call lazy-loaded `bootstrapWeb`/sql.js services in-process; no active packaged or browser transport selects this path.

The standalone fetch transport is composed by `createServerApplication()` in `src/server-app.ts` from injected environment and borrowed Node services. The application owns production Hono middleware, route contracts, and per-instance middleware state, but it never unloads plugins or clears the injected event bus. Both `createServerApplication()` and the `createServerApp()` convenience form retain idempotent app-local `dispose()` handles. `src/server-runtime.ts` wraps a bootstrapped graph in the separate owned runtime handle retained only by `src/server.ts`; the executable listens, handles signals/fatal errors, drains requests, and disposes that runtime only after drain is confirmed. A drain timeout instead forces termination with the shared services intact so an active handler is never raced by plugin or event teardown. Server contract tests therefore create and dispose the same application repeatedly in-process without importing executable side effects or tearing down sibling applications.

The mode is determined by `useDirectServices()` from `helpers.ts`. Browser/source-run builds can select fetch mode through `VITE_API_URL`, a stored remote server URL, or `VITE_USE_BACKEND=true`, in that precedence order. An effective `VITE_API_URL` is environment-managed: Settings shows it as the active read-only Remote Server URL and does not offer a false local selection. Returning local requires removing the env value and restarting Vite. Every Tauri runtime hides and ignores arbitrary renderer-configured Remote Server endpoints. Before either packaged renderer imports its graph, it invokes its label-specific read-only Rust command; Rust starts and verifies one bundled Node/Hono server, then returns an in-memory `http://127.0.0.1:<port>/api` URL and bearer token. Main receives the strict full authority response; Quick Capture receives only the exact smaller connection shape. Only then can API transport modules initialize. The token is never in assets, URLs, localStorage, logs, complete backup, or renderer-to-renderer Quick Capture messages. Main alone can invoke runtime retry, port repair, hosted-access changes, token rotation, backup restore, restart, and Tauri autostart status/toggle; a Quick Capture admission failure imports no graph and directs the user to main recovery. Production packaged Tauri always fetches the fixed loopback endpoint and never imports sql.js persistence. `pnpm tauri:dev` remains pinned to Vite's local proxy plus the isolated dev Hono profile rather than installed AppData; its desktop settings UI exposes only a token field for that fixed development backend.

`src/ui/desktop-runtime-config.ts` validates exact native response keys and exports the typed helpers for the later Settings UX. Full responses include hosted state, normalized hostname list, monotonic config generation, logical database location `AppData/ASF Junban/server/junban.db`, exact display-only `tailscale serve --bg http://127.0.0.1:<port>` guidance, and exact `https://<hostname>` served URLs. Port/hosting/token helpers explicitly replace installed in-memory authority only after native authenticated readiness; retry also allows replacement so a config or token write followed by a failed child start can recover without retaining stale renderer values. Autostart status/toggle wrappers dynamically load the Tauri plugin and remain independent from hosted access and complete backup. The main-window Settings card consumes these helpers as documented in [Views](VIEWS.md); other renderers do not receive this authority.

In default `pnpm dev` mode, Vite handles `/api/*` through `vite-api-plugin.ts`, which registers handlers from `vite-api-routes/`. Its lazy Node service graph is a retryable single flight: concurrent first requests share the promise installed before module loading begins, and a rejected attempt clears only itself so a later request can create one replacement runtime. When `VITE_USE_BACKEND=true`, the plugin is skipped and Vite proxies `/api` to the standalone Hono server instead. Task, durable reminder delivery, project, tag, section, template, and stats adapters delegate to the typed operations in `src/application/operations.ts`; this is the contract source for shared Zod parsing, URL/ID decoding, service calls, typed application errors, and mutation outcomes. HTTP statuses and JSON envelopes are owned by the response mappers under `src/api/` and `vite-api-routes/`, not by transport-neutral operations. Hono and Vite remain separate route matchers, while AI routes share exact-path, one-decode, body-validation, and canonical error helpers. Every Vite matcher uses the parsed pathname, so supported endpoints also accept query strings; the final inline middleware reserves `/api` and `/api/*` with a typed `NOT_FOUND` response rather than allowing Vite's SPA fallback. Vite async handlers attach rejection handling synchronously because Connect does not consume returned promises; they resolve the lazy service graph inside the shared canonical mapper, so bootstrap/migration and handler failures terminate with masked `{ error, code, details? }` JSON rather than hanging or leaking internals. Hono and Vite plugin-command POST routes share raw-URL single decoding, explicit command existence checks, and canonical callback errors. Both standalone Hono and Vite-inline remote CORS preflights allow only configured origins and include authenticated idempotent requests (`Authorization` and `Idempotency-Key`) in the explicit allowed-header contract. Internal direct-service mutations use a runtime-scoped idempotent gateway around `WebAppServices.flush`. Plugins and voice otherwise retain their separately owned contracts. Standalone Hono composition and explicit authentication remain in `src/server-app.ts`; `src/server.ts` remains limited to executable lifecycle.

### Canonical operation errors

The converged HTTP operation domains return a top-level JSON envelope so existing `error` readers remain useful while clients gain a stable discriminator. Direct adapters throw the equivalent transport-neutral `ApplicationOperationError` with the same `code`, message, and optional details:

```json
{
  "error": "Task not found: task-1",
  "code": "NOT_FOUND",
  "details": {}
}
```

`details` is optional and is normally present for Zod validation failures. `ApiError` also preserves canonical `committed` and `retryable` booleans when an error envelope supplies them. For task `POST_COMMIT_DURABILITY_FAILED` responses it additionally preserves `hasCommittedValue: true` and the exact `committedValue` (the value field is omitted only for an exact void result); `TaskMutationOutcome` uses that value and its completion/update/delete transaction delta to represent the change as applied and undoable instead of fabricating an `undefined` result. The status mapping is fixed: `VALIDATION_ERROR`, `INVALID_JSON`, and `INVALID_URL_ENCODING` are 400; `NOT_FOUND` is 404; `CONFLICT`, `IDEMPOTENCY_OUTCOME_EXPIRED`, `IDEMPOTENCY_OUTCOME_UNVERIFIABLE`, and actionable Markdown `MARKDOWN_VAULT_CAPACITY_EXCEEDED` failures are 409; `PAYLOAD_TOO_LARGE` is 413; `IDEMPOTENCY_CAPACITY_EXCEEDED` and `POST_COMMIT_DURABILITY_FAILED` are 503; and `INTERNAL_ERROR` is 500. Internal errors are masked. Unknown paths under the reserved `/api` namespace return `{ "error": "Not found", "code": "NOT_FOUND" }`; they never return the SPA HTML shell. Hono and Vite AI JSON limits both return `{ "error": "Request body too large", "code": "PAYLOAD_TOO_LARGE" }`. `INVALID_JSON` is emitted only by an explicit request-body parser; a `SyntaxError` from application code or corrupt stored JSON is `INTERNAL_ERROR`. Relation cycles, duplicate relations, task-restore collisions, and duplicate project/tag names use an explicit typed `ConflictError`; adapters never infer conflicts from error-message text. `GET /api/stats/daily` validates both dates as `YYYY-MM-DD` and rejects reversed ranges. This is a breaking contract for clients that compared complete legacy error objects or error text; use `code` instead. Authentication failures remain owned by the server/security middleware and are intentionally unchanged.

```
src/ui/api/
  index.ts       -- Barrel export combining non-AI modules into a single `api` object
  helpers.ts     -- Shared utilities (isTauri, direct-service selection, BASE URL, response handlers)
  direct-services.ts -- Lazy Tauri/bootstrap service loader for in-process mode
  ../native-lifecycle.ts -- Tauri renderer-shell shutdown listener and preparation owner
  tasks.ts       -- Task CRUD, bulk operations, tree operations, import
  projects.ts    -- Project CRUD, tag listing
  templates.ts   -- Template CRUD and instantiation
  comments.ts    -- Task comment CRUD and activity listing
  sections.ts    -- Project section CRUD and reorder
  stats.ts       -- Productivity stats (daily and today)
  plugins.ts     -- Plugin management, commands, UI registry, store
  ai.ts          -- Re-export facade for AI API submodules in `src/ui/api/ai/`
  ai/            -- AI providers, config, chat/SSE, sessions, memories, and shared types
  settings.ts    -- App settings, storage info, data export
```

```text
src/server-app.ts       -- Non-owning Hono middleware/route/static composition factory
src/server-runtime.ts   -- Bootstrap-owned service graph disposal handle
src/server-lifecycle.ts -- Bounded process shutdown and isolated process handlers
src/server.ts           -- Standalone executable bootstrap/listen entry
vite-api-plugin.ts   -- Vite dev server middleware that mounts inline /api routes
vite-api-routes/     -- Inline /api route handlers used when VITE_USE_BACKEND is not true
```

---

## index.ts

- **Path:** `src/ui/api/index.ts`
- **Purpose:** Barrel file that imports the general frontend API modules (tasks, templates, projects, sections, comments, stats, plugins, settings) and re-exports them as a single `api` object plus related type re-exports.
- **Key Exports:**
  - `api` -- unified API object with all non-AI functions spread from submodules
  - Type re-exports: `PluginInfo`, `SettingDefinitionInfo`, `PluginCommandInfo`, `StatusBarItemInfo`, `PanelInfo`, `ViewInfo`, `StorePluginInfo`
- **Used By:** General UI codepaths that should not pull AI-specific modules into the default startup graph

---

## helpers.ts

- **Path:** `src/ui/api/helpers.ts`
- **Purpose:** Shared utilities for all API modules.
- **Key Exports:**
  - `isTauri` -- re-exported from `utils/tauri.js`
  - `ApiError` -- error class thrown by fetch helpers with `status`, optional typed response `code`, `details`, and response `headers`
  - `RemoteApiConfig` -- `{ url, token }` shape persisted per device in `localStorage`
  - `EffectiveRemoteApiConfig` -- effective URL/token plus an `environment`, `stored`, or `local` URL source
  - `normalizeApiBase(value): string` -- trims and normalizes server URLs, adding `/api` only for root server URLs
  - `getRemoteApiConfig(): RemoteApiConfig` -- reads the per-device remote API URL/token
  - `getEffectiveRemoteApiConfig(): EffectiveRemoteApiConfig` -- reports the request URL and its controlling source, with `VITE_API_URL` authoritative over stale persisted URLs
  - `setRemoteApiConfig(config): void` -- writes or clears the per-device remote API URL/token in browser/source runtimes; Tauri dev accepts only the token for its fixed local backend, while packaged Tauri ignores it
  - `useDirectServices(): boolean` -- remains false for active browser/source and packaged transports; the lazy in-process adapter is an explicit characterization surface only
  - `BASE: string` -- module-initialized REST base (`VITE_API_URL`, stored remote URL, installed packaged loopback runtime URL, or `"/api"`)
  - `buildApiUrl(path, params?)` -- builds an API URL with optional query params
  - `handleResponse<T>(res: Response): Promise<T>` -- parses JSON response, throws `ApiError` on HTTP error
  - `handleVoidResponse(res: Response): Promise<void>` -- checks for HTTP error without parsing a success body and throws `ApiError` on failure
  - `apiFetch(input, init?)` -- wraps `fetch` and attaches the configured bearer token only for requests under `BASE`
  - `testRemoteApiConnection(url, token): Promise<void>` -- validates a remote server by calling `/settings/storage` with the configured token

- **Notes:** Fetch-mode API modules should call `apiFetch()` instead of raw `fetch()` so `API_TOKEN`-protected hosts work consistently. `apiFetch()`, `handleResponse()`, and `handleVoidResponse()` record fetch/network and HTTP failures to the saved diagnostics log before rethrowing. Logged request/response URLs use the shared sanitizer and omit userinfo, query, and fragment values. `handleResponse()` and `handleVoidResponse()` preserve HTTP status, typed string `code`, structured validation `details`, canonical `committed`/`retryable` flags, and headers such as `Retry-After` through `ApiError`. Runtime server settings are per browser/device and require a reload because `BASE` is computed when the API modules load. `pnpm share:client` writes an environment-managed `VITE_API_URL` for source-run clients; Settings displays it read-only, while the token stays exclusively in runtime localStorage. Client-side `VITE_API_TOKEN` support has been removed.

---

## direct-services.ts

- **Path:** `src/ui/api/direct-services.ts`
- **Purpose:** Isolated lazy loader for Tauri/in-process service bootstrap.
- **Key Exports:**
  - `getServices(): Promise<WebServices>` -- lazy-loads the shared `bootstrapWeb()` runtime
  - `getOperations(): Promise<ApplicationOperations>` -- builds the core direct adapter over the runtime-scoped mutation gateway
  - `createDirectMutationGateway(flush)` -- creates the runtime-scoped idempotent sql.js commit/persistence boundary
  - `executeDirectOperationMutation(operation, mutation?)` -- gives a public operation one stable direct identity retained by its retry closure
  - `disposeServices(): Promise<void>` -- durably flushes, tears down, and permits packaged graph recreation
  - `requestApplicationShutdown(action): Promise<void>` -- requests acknowledged native `quit` or `restart`
  - `executeDirectMutation(operation): Promise<T>` -- rejects committed-but-pending mutations and sends the lifecycle UI a safe retry action
  - `WebServices` type -- the return type of `bootstrapWeb()`
- **Notes:** Split out of `helpers.ts` so the common API helper path does not automatically drag the heavy in-process bootstrap loader into every startup module. `getServices()` and `disposeServices()` share disposal state with the bootstrap cache, so recreation waits until the old graph has finished teardown. `getOperations()` masks bootstrap/storage initialization failures as typed `INTERNAL_ERROR` application failures, while the lower-level `getServices()` remains available for lifecycle/bootstrap ownership and retry. `createDirectApplicationOperations()` reuses one mutation gateway per web runtime. Each core mutation has a caller-supplied or generated identity, a SHA-256 digest of a stable key-ordered raw target/body serialization, and an explicit `committed`, `committed-persistence-pending`, or `pre-commit-failure` outcome. Payload text is not retained or included in errors. Reusing one operation/identity with a different target, body, or invalid input returns `CONFLICT` before an in-flight join or committed replay and before service work. Public task/project/section/template/today-stat mutations accept an optional `{ idempotencyKey }`; direct mode generates one when omitted and retains it inside the lifecycle retry closure. A retained committed-pending request rejects with `POST_COMMIT_DURABILITY_FAILED`, and its retry flushes then returns the retained value without repeating service work or events. Committed records receive monotonic gateway revisions; because a lifecycle flush writes the complete sql.js image, one successful flush acknowledges every retained record through the revision captured before that flush. Ordinary acknowledged inactive outcomes use deterministic access-ordered LRU retention (512 entries by default), while a caller-retained failed outcome keeps its one-shot replay until the matching caller consumes it. Internally generated identities that no caller can repeat are not replay-protected after whole-image acknowledgement, so outage attempts beyond the limit can recover without restarting. An active retry or still-unacknowledged commit is never evicted. The gateway reserves cache capacity before starting a new mutation. If protected pending/replay/active records fill the limit, it first attempts a whole-image flush and otherwise reports the new operation as a pre-commit failure rather than losing a retry result or growing without bound. Packaged settings/comments use the same flush through their application services and `executeDirectMutation()`, and their public `POST_COMMIT_DURABILITY_FAILED` envelope and safe retained retry action remain unchanged. Direct `IStorage` mutations remain tracked by the runtime. `src/ui/native-lifecycle.ts` installs the native listener before direct bootstrap and in fetch-mode Tauri dev. Both modes dispatch and join `junban:prepare-shutdown` with `detail.waitUntil()`; in packaged mode this happens before `WebServices.prepareShutdown()` so renderer-local owners can persist final mutations while storage still accepts them. Runtime preparation then blocks mutations/transitions, drains and unloads plugins once, includes unload cleanup writes in the final flush, and acknowledges native exit only afterward. A failure cancels visibly: packaged mode restores the still-open runtime first, then both modes dispatch and join `junban:cancel-shutdown-preparation` so local owners resume/reacquire. sql.js closure remains exclusive to committed `disposeServices()`.

---

## Quick Capture mutation bridge

`src/ui/quick-capture-protocol.ts` is the pure renderer-to-renderer contract for desktop Quick Capture. Canonical Tauri event names carry the protocol version (`junban://quick-capture/v1/request` and `/ack`), while both request and acknowledgement validators reject extra fields, malformed values, overlong IDs/strings/arrays, and invalid dates. The request contains only `{ requestId, task }`. Acknowledgements correlate that exact ID and distinguish durable success, a known applied commit whose persistence is still pending, and failed/unknown outcomes with bounded safe message and retry metadata.

The capture webview listens for its targeted acknowledgement before `emitTo("main", ...)`. The main receiver validates before mutation, forwards `requestId` as the existing task API/direct-service `idempotencyKey`, awaits `TaskMutationOutcome`, and only then targets the acknowledgement back to `quick-capture`. Consequently concurrent duplicates join and completed duplicates replay through the existing Hono/Vite/direct mutation gateway; reusing the ID with changed task input returns `CONFLICT` before domain work. For a known applied-persistence-pending result, **Check save** emits the exact retained request payload and identity through the receiver; repeated activation coalesces while in flight, and a recovered gateway can return its retained durable result without a second domain create. This is a persistence/replay check, never a new create identity.

The native shell prevents destruction on a Quick Capture close request and hides the existing webview, so the renderer-owned listener, timeout, draft, and logical request survive show/hide. In a packaged build, native runtime configuration is validated before the Quick Capture dynamic import so a future API import cannot freeze `BASE` at `/api`; failure shows an accessible instruction to open the main window and never falls back to direct storage. The Quick Capture capability exposes only that read-only config command alongside targeted events/self-hide. This renderer does not install `src/ui/native-lifecycle.ts` or bootstrap direct services; native runtime mutation/recovery, shutdown preparation, and readiness acknowledgement remain owned by `main`.

Timeouts and unavailable listener/emit/window APIs retain the same draft and identity only where the returned contract permits safe replay. Editing a failed draft explicitly begins a new logical capture with a new identity, while fenced listeners prevent a late acknowledgement from clearing it. A pending task remains visibly marked as already applied and can be explicitly closed (including with Escape); blur never submits or silently resolves it, and the main application's **Retry save** durability recovery remains the fallback. If a repeated identity is terminally expired or unverifiable, Quick Capture keeps the known-applied semantics, disables create, and directs the user to main-app recovery rather than manufacturing a replacement key. IPC errors and acknowledgements contain no task text, persistence paths, fingerprints, or raw internal error messages.

---

## Durable reminder delivery operations

`src/api/reminders.ts` and `vite-api-routes/reminders.ts` expose the same authenticated typed application operations; internal direct-adapter callers use `ApplicationOperations.reminders` without a transport-specific implementation.

| Endpoint                            | Body                   | Result                                                              |
| ----------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| `POST /api/reminders/owner/acquire` | `{ ownerId }`          | `{ acquired, lease }`                                               |
| `POST /api/reminders/owner/renew`   | `{ ownerId }`          | `{ acquired, lease }`                                               |
| `POST /api/reminders/owner/release` | `{ ownerId }`          | `{ released }`                                                      |
| `POST /api/reminders/claim`         | `{ ownerId, limit? }`  | bounded newly claimed plus still-active same-owner occurrence array |
| `POST /api/reminders/:id/delivered` | `{ ownerId, channel }` | delivered audit row                                                 |
| `POST /api/reminders/:id/failed`    | `{ ownerId, error }`   | released pending/cancelled row with bounded retry                   |

Owner IDs are trimmed printable strings capped at 128 characters, channels at 64, failure request text at 10,000 before sanitization/persistence at 1,000, and claim limits at 100. Occurrence IDs are decoded exactly once; IDs containing an encoded task slash therefore remain canonical when the whole ID is URL-encoded. Every explicit reminder mutation identity uses the canonical `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` grammar, with an issued-at timestamp no more than five minutes ahead of the server clock; omitted identities remain fresh and non-deduplicating. Hono, Vite, and direct adapters reject a supplied blank, duplicate or comma-coalesced, malformed/versioned, control-character, oversized, or future key before mutation work. Hono/Vite consume the bounded body and parse JSON first; direct adapters validate the operation input first, then apply the same key policy. Header-policy failures use `Invalid Idempotency-Key header`; grammar, version, nonce, and clock failures use `Idempotency-Key must be a valid Junban versioned operation identity`. Successful payloads are runtime-validated in every adapter before they are returned. All HTTP routes retain normal API token/Host/CORS/body-limit middleware.

`src/ui/api/reminders.ts` is the typed delivery-worker adapter for every operation above. Fetch mode sends the caller's stable logical `Idempotency-Key` and uses `keepalive` for best-effort unmount release; packaged mode calls `ApplicationOperations.reminders` through the direct mutation/persistence gateway with that retained identity. Every mutation uses `generateOperationIdentity()` once per logical action. A lost request, rejected/transport-failure response, or malformed-2xx payload is ambiguous: retain the same key and acknowledgement identity for replay. A received acquire/renew response that is locally stale settles that request, so its key rotates, but it never grants local authority; the worker must complete a fresh authoritative acquire/renew round trip before claiming or delivering. Active same-owner claim replay covers the narrower backend-restart-after-commit case without extending claim expiry or incrementing attempts. Native lifecycle release is awaited and durable rather than best effort; cancellation cannot reacquire until a lost release response replays under the same identity, and a later shutdown uses a fresh release identity. `src/ui/native-reminders.ts` is deliberately separate: it validates the main-window native status/heartbeat responses and can submit only a bounded Junban reminder payload to the Rust command.

The legacy `GET /api/tasks/reminders/due` remains a read-only compatibility query. It neither claims an occurrence nor clears `remindAt`; the UI delivery worker uses only the owner/claim/result protocol above.

---

## Task mutation identity and receipt contract

> **Breaking unreleased 1.x API change:** task mutation success payloads and several success statuses changed. Resource creation/restoration returns HTTP 201, relation removal returns 204, and other task mutations return the exact receipt described below. Clients written against the prior bare bulk arrays or delete object must migrate before the next 1.x release.

An explicit task `Idempotency-Key` has the grammar `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>`. The nonce alphabet is `0-9A-Za-z_-`; the issued-at component is a non-negative Unix-epoch millisecond timestamp. The server accepts an issued-at value at most **five minutes ahead of its own clock**; older well-formed keys proceed to durable receipt lookup, where retained/pruned authority determines replay or expiry. Call `generateOperationIdentity()` once when a logical action begins and retain that exact value for every uncertain retry. Remote clients should keep their wall clock synchronized; an implementation that cannot call Junban's generator must encode its current epoch milliseconds in lowercase base36 and generate all 21 nonce characters with a cryptographically secure random source. Never generate a replacement key merely because a response was lost. Omitting the key intentionally creates a fresh internal identity per invocation and therefore never deduplicates two keyless actions.

Multiple header values, a blank value, a comma-coalesced value, a value over 200 characters, or control characters return HTTP 400 `VALIDATION_ERROR` with `Invalid Idempotency-Key header`. A value with the wrong grammar/version/nonce length, an unsafe timestamp, or an issued-at value more than five minutes ahead of server time returns HTTP 400 `VALIDATION_ERROR` with `Idempotency-Key must be a valid Junban versioned operation identity`. Both are `committed: false` and `retryable: false`: fix clock/generation and create a new identity for the still-unstarted logical action. By contrast, never replace a structurally valid key after an uncertain mutation response; follow the durable outcome codes below.

The durable receipt is the replay authority, including after task deletion, process recreation, or storage reload. Process-local state only joins an active request or persistence retry. Canonical terminal outcomes are:

| Code                               | Meaning and client action                                                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IDEMPOTENCY_OUTCOME_EXPIRED`      | Persisted pruning authority proves that the old result is no longer replayable. Do not re-execute the uncertain old action with a new key. A new key is only for a genuinely new user action.                          |
| `IDEMPOTENCY_OUTCOME_UNVERIFIABLE` | The mutation may have committed, but Junban cannot return an exact verified result. Fail closed and reconcile/read state; do not retry the domain mutation under a replacement key.                                    |
| `IDEMPOTENCY_CAPACITY_EXCEEDED`    | No domain commit occurred. Retry the same identity only when `retryable: true`; `retryable: false` means that action's exact result cannot fit the bounded contract.                                                   |
| `POST_COMMIT_DURABILITY_FAILED`    | The domain change is already committed (`committed: true`, `retryable: true`). Retry persistence with the same identity; never issue the domain action again. Task HTTP/Vite responses include exact `committedValue`. |

Every **new input** task tag list is bounded to 100 entries and every trimmed tag name to 100 characters. The same strict schemas apply to create, update, bulk update, Junban/Todoist/text parsing, generic import execution, and explicit new tag creation. Generic imports accept at most 10,000 tasks and 10,000 distinct normalized tag names across the complete import. Receipt-only persisted snapshots use a separate legacy-compatible tag schema (500,000-entry defensive cardinality, with the 32 MiB encoded limit authoritative) so old tasks with 101 tags or 101-character names remain updateable, completable/recurrable, deletable, and undoable without loosening any new-input endpoint. Bulk complete, update, and delete accept at most 500 **unique** task IDs; a duplicate rejects the entire request with `VALIDATION_ERROR`, `committed: false`, before mutation admission or domain dispatch.

The exact JSON-compatible receipt types are:

```ts
type TaskCompletionState = {
  status: Task["status"];
  completedAt: string | null;
  updatedAt: string;
};
type TaskCompletionReminderDelta = {
  before: ReminderOccurrenceRow | null;
  after: ReminderOccurrenceRow | null;
};
type TaskCompletionDelta = {
  changedTasks: Array<{
    id: string;
    before: TaskCompletionState;
    after: TaskCompletionState;
  }>;
  createdOccurrences: Array<{
    id: string;
    sourceId: string;
    snapshot: {
      task: TaskRow;
      tags: TagRow[];
      taskTags: Array<{ taskId: string; tagId: string }>;
      comments: TaskCommentRow[];
      activity: TaskActivityRow[];
      relations: TaskRelationRow[];
      // Exact audit at the deterministic generated task ID. `before: null`
      // proves that this execution owns and may remove the new row on undo.
      reminderOccurrences: TaskCompletionReminderDelta[];
    };
  }>;
  // Every source/descendant reminder row around completion reconciliation,
  // including unchanged cancelled or delivered audit needed by exact undo.
  // Required even when empty; omission is invalid.
  reminderOccurrences: TaskCompletionReminderDelta[];
};
type TaskCompletionReceipt = Task & { completionDelta: TaskCompletionDelta };
type BulkTaskCompletionReceipt = {
  results: Task[];
  completionDelta: TaskCompletionDelta;
};

type TaskUpdateDelta = {
  // before and after may be equal only when reminder authority changed.
  changedTasks: Array<{ id: string; before: Task; after: Task }>;
  // Exact rows for every changed task before and after update reconciliation.
  // Required even when empty and shared once by a bulk receipt.
  reminderOccurrences: TaskCompletionReminderDelta[];
};
type TaskUpdateReceipt = Task & { updateDelta: TaskUpdateDelta };
type BulkTaskUpdateReceipt = { results: Task[]; updateDelta: TaskUpdateDelta };

type TaskDeleteDelta = {
  taskRows: TaskRow[]; // stable parent-before-child order
  tags: TagRow[];
  taskTags: Array<{ taskId: string; tagId: string }>;
  comments: TaskCommentRow[];
  activity: TaskActivityRow[];
  relations: TaskRelationRow[];
  reminderOccurrences: Array<{
    before: ReminderOccurrenceRow;
    after: ReminderOccurrenceRow;
  }>;
};
type TaskDeleteReceipt = { tasks: Task[]; deleteDelta: TaskDeleteDelta };
type BulkTaskDeleteReceipt = { results: Task[]; deleteDelta: TaskDeleteDelta };
```

| Endpoint                                     | Success | Exact body                                   |
| -------------------------------------------- | ------: | -------------------------------------------- |
| `POST /api/tasks`                            |     201 | `Task`                                       |
| `POST /api/tasks/restore`                    |     201 | `Task`                                       |
| `POST /api/tasks/:id/complete`               |     200 | `TaskCompletionReceipt`                      |
| `PATCH /api/tasks/:id`                       |     200 | `TaskUpdateReceipt`                          |
| `DELETE /api/tasks/:id`                      |     200 | `TaskDeleteReceipt` (`tasks`, not `results`) |
| `POST /api/tasks/bulk/complete`              |     200 | `BulkTaskCompletionReceipt`                  |
| `POST /api/tasks/bulk/update`                |     200 | `BulkTaskUpdateReceipt`                      |
| `POST /api/tasks/bulk/delete`                |     200 | `BulkTaskDeleteReceipt`                      |
| `POST /api/tasks/completion/undo`            |     200 | `Task[]`                                     |
| `POST /api/tasks/update/undo`                |     200 | `Task[]`                                     |
| `POST /api/tasks/delete/undo`                |     200 | `Task[]`                                     |
| `DELETE /api/tasks/:id/relations/:relatedId` |     204 | no body                                      |

Each undo request body is `{ "delta": <the exact corresponding delta> }`, accepts `Idempotency-Key`, and must use a new identity for the undo action. The shared bulk delta occurs only once at the top level, never once per result. Delete deltas contain exact internal task rows, tag identities/joins, comments, activity/history, relations, and reminder sidecar transitions in restorable order. One canonical validator parses delete undo and validates both the non-mutating preview and exact transaction-local candidate before any delete write. A candidate with 15,001 task rows or any over-limit sidecar is rejected with `committed: false`, no task event, and no pending receipt; a race that grows after preview is caught by the same in-transaction check. Task-tag joins allow 1,500,000 entries (already above any 32 MiB minimally encoded result), while tags/comments/activity/relations/reminder transitions use a 500,000-entry defensive direct-object ceiling. Persisted tag names are not revalidated as new names. These schema ceilings do not enlarge transport or durable storage: the 32 MiB body/result limit remains authoritative. Receipts with more than 100,000 joins continue to round-trip when their exact encoded bytes fit. Delete undo restores cyclic task closures by staging unresolved internal parents as null and restoring the exact parent IDs after every row exists; divergence still conflicts before either phase and keyed replay returns the retained exact result.

Completion deltas likewise retain exact generated-occurrence state and every pre-existing source/descendant reminder row, even when completion leaves cancelled or delivered audit unchanged. Recurrence copies existing tag IDs/names/colors directly, including legacy identities, instead of sending them through new-input validation. `TaskCompletionState.updatedAt` accepts the same arbitrary string as the persisted `Task`/restore contract, including self-produced receipts from legacy restored rows; timestamp fields that are generated and normalized by reminder storage retain their ISO validation. Update deltas retain every reminder row for every changed task, including unchanged pending, claimed, cancelled, or delivered audit and all claim owners/expiry, attempts, retry scheduling/errors, delivery fields, and timestamps. A same-millisecond request that changes neither the task nor reminder rows returns an empty delta and emits no update event. If reconciliation changes only reminder authority, `changedTasks` explicitly owns that change with equal before/after task snapshots and `reminderOccurrences` records the real transition; its undo accepts either exact reminder progress while never fabricating a task write. Update undo first validates the complete task-and-reminder after-state (or matching prior undo progress), restores task intent, reconciles once, and then reinstates exact before authority in the same transaction. Its retained-mutation preflight parses the delta and serializes the exact deduplicated `before` task array that core returns, instead of charging a fixed 1 MiB plus twice the request. A roughly 24 MiB, 500-task delta therefore dispatches when that exact output fits; a genuinely over-32-MiB output rejects before core undo and leaves no pending receipt. A delivery or retry settlement after the update therefore conflicts instead of being reset to pending or delivered twice. `reminderOccurrences` is mandatory in completion and update deltas, including the empty array; malformed omission is rejected before core undo or reconciliation. Completion, update, and delete task-entry schemas accept up to 15,000 rows/generated occurrences, so a supported full-vault delta can traverse the application parser and direct, Hono, or Vite undo transport even though each initiating bulk command remains limited to 500 roots. Update, completion, and delete candidates are checked inside the same storage transaction before their writes can commit. Completion undo additionally rebuilds its exact restored `Task[]` from the authoritative transaction snapshot after all conflict checks and validates it before the first delete/update. Thus a 4,000-task result that grows from about 6 MiB at preflight to more than 32 MiB rejects as uncommitted with no undo event/result authority; ordinary keyed undo and lost-response replay remain exact. Conservative preflight still avoids unnecessary admission work but is never the final authority. Undo accepts matching prior progress and conflicts atomically on extra or divergent owned state.

Hono and Vite enforce request bytes and JSON parsing before validating idempotency metadata, including on reminder routes; Vite buffers raw chunks and decodes UTF-8 once, preserving JSON characters split across network chunks. Exact completion/update/delete undo routes accept up to the same 32 MiB result ceiling that can produce their deltas; ordinary JSON routes retain the 10 MiB request cap. Durable receipt rows are capped at 512 retained rows, a 64 MiB logical result/reservation total, and a 130 MiB hard physical `_operation_receipts.json` ceiling (129 MiB row authority plus aggregate-envelope headroom). Each finalized row is admitted using the exact nested JSON-escaped storage bytes. A pending/in-flight claim reserves the full 32 MiB logical result and a conservative maximum escaped representation before dispatch, so finalization cannot discover aggregate growth after the domain commit. SQLite, sql.js, and Markdown use those same logical and physical decisions. A definitively retryable pre-commit failure remains authoritative but idle with zero reserved result bytes; redispatching the same key atomically reacquires the full reservation before domain work. A preflight failure is always `committed: false` and removes its claim rather than leaving a pending 24-hour capacity block.

### Client migration examples

```ts
// Before: const completed: Task[] = await completeManyTasks(ids);
const { results: completed, completionDelta } = await completeManyTasks(ids, {
  idempotencyKey: generateOperationIdentity(),
});
await undoTaskCompletion(completionDelta, {
  idempotencyKey: generateOperationIdentity(), // undo is a new logical action
});

// Before: const updated: Task = await updateTask(id, changes);
const updatedReceipt = await updateTask(id, changes);
const updated: Task = updatedReceipt;
await undoTaskUpdate(updatedReceipt.updateDelta);

// Single delete uses `tasks`; bulk delete uses `results`.
const single = await deleteTask(id);
await undoTaskDelete(single.deleteDelta);
const bulk = await deleteManyTasks(ids);
console.log(bulk.results);
```

For all idempotency failures, branch on `code`, `committed`, and `retryable`, not message text. `IDEMPOTENCY_OUTCOME_EXPIRED` and `IDEMPOTENCY_OUTCOME_UNVERIFIABLE` are HTTP 409; `IDEMPOTENCY_CAPACITY_EXCEEDED` and `POST_COMMIT_DURABILITY_FAILED` are HTTP 503. A task post-commit failure includes `committed: true`, `retryable: true`, `hasCommittedValue: true`, and the exact receipt in `committedValue` (the value itself is omitted only for exact `undefined`).

## tasks.ts

- **Path:** `src/ui/api/tasks.ts`
- **Purpose:** Task CRUD operations, bulk operations, tree/subtask operations, reminders, import, restore, and dependency relations.
- **Key Exports:**

| Function             | Signature                                                        | Description                                         |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| `listTasks`          | `(params?: { search?, projectId?, status? }) => Promise<Task[]>` | List all tasks with optional filters                |
| `getTask`            | `(id) => Promise<Task>`                                          | Get one task for current-state validation           |
| `createTask`         | `(input: CreateTaskInput) => Promise<Task>`                      | Create a new task                                   |
| `completeTask`       | `(id) => Promise<TaskCompletionReceipt>`                         | Complete with exact undo delta                      |
| `updateTask`         | `(id, input: UpdateTaskInput) => Promise<TaskUpdateReceipt>`     | Update with exact undo delta                        |
| `deleteTask`         | `(id) => Promise<TaskDeleteReceipt>`                             | Delete with exact restorable receipt                |
| `restoreTask`        | `(task: Task) => Promise<Task>`                                  | Restore a previously deleted task                   |
| `completeManyTasks`  | `(ids) => Promise<BulkTaskCompletionReceipt>`                    | Bulk results plus one shared completion delta       |
| `undoTaskCompletion` | `(delta: TaskCompletionDelta) => Promise<Task[]>`                | Transactionally undo exact completion-owned changes |
| `deleteManyTasks`    | `(ids) => Promise<BulkTaskDeleteReceipt>`                        | Bulk results plus one shared delete delta           |
| `undoTaskDelete`     | `(delta: TaskDeleteDelta) => Promise<Task[]>`                    | Transactionally restore exact delete-owned rows     |
| `updateManyTasks`    | `(ids, changes) => Promise<BulkTaskUpdateReceipt>`               | Bulk results plus one shared update delta           |
| `undoTaskUpdate`     | `(delta: TaskUpdateDelta) => Promise<Task[]>`                    | Transactionally undo exact update-owned changes     |
| `fetchDueReminders`  | `() => Promise<Task[]>`                                          | Get tasks with due reminders                        |
| `listTaskTree`       | `() => Promise<Task[]>`                                          | Get flat task tree with hierarchy                   |
| `getChildren`        | `(parentId) => Promise<Task[]>`                                  | Get subtasks of a parent                            |
| `indentTask`         | `(id) => Promise<Task>`                                          | Make task a subtask of the previous sibling         |
| `outdentTask`        | `(id) => Promise<Task>`                                          | Move subtask up one level                           |
| `reorderTasks`       | `(orderedIds) => Promise<void>`                                  | Set manual task ordering                            |
| `importTasks`        | `(tasks: ImportedTask[]) => Promise<ImportResult>`               | Import tasks from external source                   |
| `listTaskRelations`  | `() => Promise<Array<{ taskId, relatedTaskId, type }>>`          | List all task dependency relations                  |
| `getTaskRelations`   | `(taskId) => Promise<{ blocks, blockedBy }>`                     | Get dependencies for one task                       |
| `addTaskRelation`    | `(taskId, relatedTaskId, type?) => Promise<void>`                | Add a blocking dependency                           |
| `removeTaskRelation` | `(taskId, relatedTaskId) => Promise<void>`                       | Remove a dependency relation                        |

- **REST Endpoints (server mode):**
  - `GET /api/tasks` (with query params)
  - `POST /api/tasks`
  - `POST /api/tasks/:id/complete`
  - `PATCH /api/tasks/:id`
  - `DELETE /api/tasks/:id`
  - `POST /api/tasks/restore`
  - `POST /api/tasks/bulk/complete`
  - `POST /api/tasks/completion/undo`
  - `POST /api/tasks/bulk/delete`
  - `POST /api/tasks/delete/undo`
  - `POST /api/tasks/bulk/update`
  - `POST /api/tasks/update/undo`
  - `GET /api/tasks/reminders/due`
  - `GET /api/tasks/tree`
  - `GET /api/tasks/:id/children`
  - `POST /api/tasks/:id/indent`
  - `POST /api/tasks/:id/outdent`
  - `POST /api/tasks/reorder`
  - `POST /api/tasks/import`
  - `GET /api/tasks/relations`
  - `GET /api/tasks/:id/relations`
  - `POST /api/tasks/:id/relations`
  - `DELETE /api/tasks/:id/relations/:relatedId`
- **Notes:** Every mutating function accepts a final optional `{ idempotencyKey }`. Relation controls own one identity per mounted logical interaction: ambiguous retries reuse it, while success, inverse actions, new actions, and remounts rotate it. The API module never retains relation identities globally or implicitly deduplicates omitted keys. Fetch mode sends the structured stable value as `Idempotency-Key`; direct mode gives it to the persistence-aware gateway. Keys are trimmed, limited to 200 non-control characters, parsed with the versioned grammar above, and reused only for the same logical target/body. Durable storage—not the process-local gateway—is authoritative for completed replay, expiry, and pruning. Both transports use canonical target/body fingerprints, join active duplicates, replay a same-key exact result after a lost response, and return `CONFLICT` if the key is reused with changed input. When callers omit the header/options, application operations generate a fresh non-retained identity for each invocation, so unrelated keyless operations are never accidentally deduplicated. The Vite inline transport includes `/tasks/import` in the same contract. Imports retain rollback safety and growth-aware preflight limits. Hono, Vite, and direct errors preserve canonical commit/retry metadata, while task HTTP/Vite post-commit failures also carry the exact applied value. Shared Zod validation still covers the 500-ID bulk limit, reorder, patch, and relation payloads.

---

## projects.ts

- **Path:** `src/ui/api/projects.ts`
- **Purpose:** Project CRUD and tag listing.
- **Key Exports:**

| Function        | Signature                                                                       | Description                                                               |
| --------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `listTags`      | `() => Promise<{ id, name, color }[]>`                                          | List all tags                                                             |
| `listProjects`  | `() => Promise<Project[]>`                                                      | List all projects                                                         |
| `createProject` | `(name, color?, icon?, parentId?, isFavorite?, viewStyle?) => Promise<Project>` | Create a project with optional hierarchy and display options              |
| `updateProject` | `(id, data) => Promise<Project>`                                                | Update project fields; throws canonical `NOT_FOUND` when the ID is absent |
| `deleteProject` | `(id) => Promise<void>`                                                         | Delete a project                                                          |

- **REST Endpoints (server mode):**
  - `GET /api/tags`
  - `GET /api/projects`
  - `POST /api/projects`
  - `PATCH /api/projects/:id`
  - `DELETE /api/projects/:id`
- **Notes:** Mutations accept a final optional `{ idempotencyKey }` for direct-mode retry identity. Project creation persists the optional icon in the same insert as the rest of the project, avoiding a partial create/update boundary. It also supports `parentId` for nested projects, `isFavorite` for pinning, and `viewStyle` for display mode (`"list" | "board" | "calendar"`).

---

## templates.ts

- **Path:** `src/ui/api/templates.ts`
- **Purpose:** Task template CRUD and instantiation.
- **Key Exports:**

| Function              | Signature                                                   | Description                   |
| --------------------- | ----------------------------------------------------------- | ----------------------------- |
| `listTemplates`       | `() => Promise<TaskTemplate[]>`                             | List all templates            |
| `createTemplate`      | `(input: CreateTemplateInput) => Promise<TaskTemplate>`     | Create a template             |
| `updateTemplate`      | `(id, input: UpdateTemplateInput) => Promise<TaskTemplate>` | Update a template             |
| `deleteTemplate`      | `(id) => Promise<void>`                                     | Delete a template             |
| `instantiateTemplate` | `(id, variables?) => Promise<Task>`                         | Create a task from a template |

- **REST Endpoints (server mode):**
  - `GET /api/templates`
  - `POST /api/templates`
  - `PATCH /api/templates/:id`
  - `DELETE /api/templates/:id`
  - `POST /api/templates/:id/instantiate`
- **Notes:** Mutations accept a final optional `{ idempotencyKey }` for direct-mode retry identity. `instantiateTemplate` accepts optional `variables` map for `{{variable}}` interpolation in template title/description.

---

## comments.ts

- **Path:** `src/ui/api/comments.ts`
- **Purpose:** Task comment CRUD and activity feed listing.
- **Key Exports:**

| Function            | Signature                                   | Description                      |
| ------------------- | ------------------------------------------- | -------------------------------- |
| `listTaskComments`  | `(taskId) => Promise<TaskComment[]>`        | List all comments on a task      |
| `addTaskComment`    | `(taskId, content) => Promise<TaskComment>` | Add a comment to a task          |
| `updateTaskComment` | `(commentId, content) => Promise<void>`     | Update a comment's content       |
| `deleteTaskComment` | `(commentId) => Promise<void>`              | Delete a comment                 |
| `listTaskActivity`  | `(taskId) => Promise<TaskActivity[]>`       | List activity history for a task |

- **REST Endpoints (server mode):**
  - `GET /api/tasks/:taskId/comments`
  - `POST /api/tasks/:taskId/comments`
  - `PATCH /api/comments/:commentId`
  - `DELETE /api/comments/:commentId`
  - `GET /api/tasks/:taskId/activity`
- **Notes:** Hono, Vite inline, and direct-services mutation adapters all await `TaskCommentService`. The service validates content, verifies task existence for creates, owns timestamps/transactions, and emits invalidations only after its injected post-commit hook succeeds; adapters do not write comment storage or emit events. The internal direct adapter injects the sql.js persistence flush. If that flush fails after commit, the adapter rejects with an actionable pending-save error and retrying the same create/update/delete returns the retained result without applying it twice. The task detail keeps unsaved comment input/edit state visible while this error is active. Hono and Vite expose the same retryable 503 envelope if a durability hook is configured. Uses `TaskComment` and `TaskActivity` types from `core/types.js`.

---

## sections.ts

- **Path:** `src/ui/api/sections.ts`
- **Purpose:** Project section CRUD and reorder operations.
- **Key Exports:**

| Function          | Signature                                        | Description                            |
| ----------------- | ------------------------------------------------ | -------------------------------------- |
| `listSections`    | `(projectId) => Promise<Section[]>`              | List sections for a project            |
| `createSection`   | `(projectId, name) => Promise<Section>`          | Create a new section                   |
| `updateSection`   | `(id, { name?, isCollapsed? }) => Promise<void>` | Update section name or collapsed state |
| `deleteSection`   | `(id) => Promise<void>`                          | Delete a section                       |
| `reorderSections` | `(orderedIds) => Promise<void>`                  | Set section display order              |

- **REST Endpoints (server mode):**
  - `GET /api/sections?projectId=...`
  - `POST /api/sections`
  - `PATCH /api/sections/:id`
  - `DELETE /api/sections/:id`
  - `POST /api/sections/reorder`
- **Notes:** Mutations accept a final optional `{ idempotencyKey }` for direct-mode retry identity. In direct-services mode, delegates to `svc.sectionService` methods. Section storage mutations are marked dirty automatically. Uses `Section` type from `core/types.js`.

---

## stats.ts

- **Path:** `src/ui/api/stats.ts`
- **Purpose:** Fetch productivity statistics for date ranges or today.
- **Key Exports:**

| Function        | Signature                                      | Description                      |
| --------------- | ---------------------------------------------- | -------------------------------- |
| `getDailyStats` | `(startDate, endDate) => Promise<DailyStat[]>` | Get daily stats for a date range |
| `getTodayStats` | `() => Promise<DailyStat>`                     | Get stats for today              |

- **REST Endpoints (server mode):**
  - `GET /api/stats/daily?startDate=...&endDate=...`
  - `GET /api/stats/today`
- **Notes:** In direct-services mode, delegates to `svc.statsService.getStats()` and `svc.statsService.getToday()`. `getTodayStats` accepts an optional `{ idempotencyKey }` because calculating today's row may mutate storage. Uses `DailyStat` type from `core/types.js`. Date parameters are `YYYY-MM-DD` format strings.

---

## plugins.ts

- **Path:** `src/ui/api/plugins.ts`
- **Purpose:** Plugin management including lifecycle, settings, commands, UI components, permissions, and the plugin store.
- **Key Exports:**

| Function                   | Signature                                          | Description                      |
| -------------------------- | -------------------------------------------------- | -------------------------------- |
| `listPlugins`              | `() => Promise<PluginInfo[]>`                      | List installed plugins           |
| `getPluginSettings`        | `(pluginId) => Promise<Record<string, unknown>>`   | Get plugin settings              |
| `updatePluginSetting`      | `(pluginId, key, value) => Promise<void>`          | Update a plugin setting          |
| `listPluginCommands`       | `() => Promise<PluginCommandInfo[]>`               | List registered commands         |
| `executePluginCommand`     | `(id) => Promise<void>`                            | Execute a command by ID          |
| `getStatusBarItems`        | `() => Promise<StatusBarItemInfo[]>`               | Get status bar items             |
| `getPluginPanels`          | `() => Promise<PanelInfo[]>`                       | Get sidebar panels               |
| `getPluginViews`           | `() => Promise<ViewInfo[]>`                        | Get custom views                 |
| `getPluginViewContent`     | `(viewId) => Promise<string>`                      | Get view HTML content            |
| `getPluginPermissions`     | `(pluginId) => Promise<string[] \| null>`          | Get approved permissions         |
| `approvePluginPermissions` | `(pluginId, permissions) => Promise<void>`         | Approve permissions              |
| `revokePluginPermissions`  | `(pluginId) => Promise<void>`                      | Revoke permissions               |
| `getPluginStore`           | `() => Promise<{ plugins: StorePluginInfo[] }>`    | Fetch store index                |
| `installPlugin`            | `(pluginId, downloadUrl, sha256) => Promise<void>` | Install a verified store package |
| `uninstallPlugin`          | `(pluginId) => Promise<void>`                      | Uninstall a plugin               |
| `togglePlugin`             | `(pluginId) => Promise<void>`                      | Enable/disable a plugin          |

- **Key Interfaces:**

```typescript
interface PluginInfo {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  enabled: boolean;
  permissions: string[];
  settings: SettingDefinitionInfo[];
  builtin: boolean;
  icon?: string;
}

interface PluginCommandInfo {
  id: string;
  name: string;
  hotkey?: string;
}
interface StatusBarItemInfo {
  id: string;
  text: string;
  icon: string;
}
interface PanelInfo {
  id: string;
  title: string;
  icon: string;
  content: string;
}
interface ViewInfo {
  id: string;
  name: string;
  icon: string;
}

interface StorePluginInfo {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  repository: string;
  downloadUrl?: string;
  sha256?: string;
  tags: string[];
  minJunbanVersion: string;
  icon?: string;
  downloads?: number;
  longDescription?: string;
}
```

- **Notes:** In Tauri/direct-services mode, built-in plugins are discovered during web bootstrap but stay disabled until the user activates them. Bootstrap no longer creates default approvals for legacy `pomodoro` or `timeblocking` built-ins; existing approvals remain enabled until the user revokes or disables them. Direct-services supports built-in permission approval, revocation, and toggle so plugin views/commands/status items can appear without the server route path once enabled. Community plugin install/uninstall is still unsupported in this mode. On the Hono and Vite API paths, approve/revoke/toggle operations use the loader's per-plugin transition coordinator, and uninstall delegates trust revocation, unload, filesystem removal, and removal tombstoning to one loader-owned transition. Vite plugin discovery initialization is cached per registered server/runtime closure, never at module scope, and a failed initialization clears only that runtime's promise so its next request can retry. Both `POST /api/plugins/commands/:id` handlers match exactly one encoded ID segment, decode that raw ID exactly once (including literal percent semantics), verify existence before execution, await synchronous or asynchronous callbacks, return typed `NOT_FOUND` for a missing command, and mask callback failures as typed `INTERNAL_ERROR`; extra literal slash segments are not aliases. Direct-services execution awaits and propagates the same registry promise. `PluginInfo` includes an optional `icon` field. `StorePluginInfo` includes optional `icon`, `downloads` count, and `longDescription` for the store detail view. Installable store entries carry `downloadUrl` plus `sha256`; the UI disables installation unless both are present and sends both to the Hono/Vite install contract. `getPluginStore` preserves non-2/malformed/unavailable registry failures as `ApiError` (the server and Vite middleware both return the typed `503` registry error) rather than converting them to `{ plugins: [] }`; only a valid empty v2 registry returns an empty success.

---

## ai.ts and ai/ submodules

- **Path:** `src/ui/api/ai.ts`
- **Purpose:** Re-export facade for AI API types and functions. Implementations live in `src/ui/api/ai/` so AI provider/config/chat/session/memory code can be maintained in smaller modules.
- **Implementation modules:**
  - `ai/ai-types.ts` -- shared AI API interfaces
  - `ai/ai-providers.ts` -- provider listing, model discovery, and model load/unload
  - `ai/ai-config.ts` -- current provider/model/base URL config using the shared inferred `AiConfigUpdate` contract
  - `ai/ai-chat.ts` -- chat messages and SSE streaming
  - `ai/ai-sessions.ts` -- multi-session chat management
  - `ai/ai-memories.ts` -- AI memory listing, update, and deletion
- **Key Exports:**

| Function               | Signature                                                   | Description                                   |
| ---------------------- | ----------------------------------------------------------- | --------------------------------------------- |
| `listAIProviders`      | `() => Promise<AIProviderInfo[]>`                           | List available AI providers                   |
| `fetchModels`          | `(providerName, baseUrl?) => Promise<ModelDiscoveryInfo[]>` | Discover available models                     |
| `loadModel`            | `(providerName, modelKey, baseUrl?) => Promise<void>`       | Load a model (LM Studio)                      |
| `unloadModel`          | `(providerName, modelKey, baseUrl?) => Promise<void>`       | Unload a model                                |
| `getAIConfig`          | `() => Promise<AIConfigInfo>`                               | Get current AI config                         |
| `updateAIConfig`       | `(config) => Promise<void>`                                 | Update AI config (clears chat session)        |
| `sendChatMessage`      | `(message, options?) => Promise<ReadableStream \| null>`    | Send chat message, returns SSE stream         |
| `getChatMessages`      | `() => Promise<AIChatMessage[]>`                            | Get chat history (restores session if needed) |
| `clearChat`            | `() => Promise<void>`                                       | Clear chat session                            |
| `listChatSessions`     | `() => Promise<ChatSessionInfo[]>`                          | List all chat sessions                        |
| `renameChatSession`    | `(sessionId, title) => Promise<void>`                       | Rename a chat session                         |
| `deleteChatSession`    | `(sessionId) => Promise<void>`                              | Delete a chat session                         |
| `switchChatSession`    | `(sessionId) => Promise<AIChatMessage[]>`                   | Switch to a session, returns its messages     |
| `createNewChatSession` | `() => Promise<string>`                                     | Create a new empty session                    |
| `getAiMemories`        | `() => Promise<AiMemoryRow[]>`                              | List persisted AI memories                    |
| `updateAiMemory`       | `(id, content, category) => Promise<void>`                  | Update memory content/category                |
| `deleteAiMemory`       | `(id) => Promise<void>`                                     | Delete one memory                             |
| `deleteAllAiMemories`  | `() => Promise<void>`                                       | Delete all memories atomically in direct mode |

- **Notes:** Frontend mutating AI calls send a bounded `Idempotency-Key`, and direct calls pass the same generated identity into their application service. The chat HTTP endpoint also accepts clients that omit the header: Hono and Vite assign a fresh server identity per request, so intentional identical messages remain distinct. Reusing an explicit key is reserved for retries. AI mutation services claim that identity with a payload fingerprint before preparation or writes; concurrent exact duplicates join one execution/outcome, changed-payload reuse returns HTTP 409 `CONFLICT`, and completed outcomes remain replayable until bounded least-recently-used eviction. Chat duplicates consume one shared in-flight event buffer, so providers, mutating tools, and assistant persistence run once. Distinct messages are admitted and executed in session order. `AiConfigUpdate` is inferred from the shared Zod schema, including `baseUrl?: string | null` and `authType?: "api-key" | "oauth"`; adapters do not widen those fields to arbitrary strings.

- **Key Interfaces:**

```typescript
interface AIConfigInfo {
  provider: string | null;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
}

interface AIChatMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: { id: string; name: string; arguments: string }[];
  toolResults?: { toolName: string; data: string }[];
  isError?: boolean;
  errorCategory?: string;
  retryable?: boolean;
}

interface ChatSessionInfo {
  sessionId: string;
  title: string;
  createdAt: string;
  messageCount: number;
}

interface AIProviderInfo {
  name: string;
  displayName: string;
  needsApiKey: boolean;
  optionalApiKey?: boolean;
  defaultModel: string;
  suggestedModels?: string[];
  defaultBaseUrl?: string;
  showBaseUrl?: boolean;
  pluginId: string | null;
}

interface ModelDiscoveryInfo {
  id: string;
  label: string;
  loaded: boolean;
}
```

- **REST Endpoints (server mode):**
  - `GET /api/ai/providers`
  - `GET /api/ai/providers/:name/models`
  - `POST /api/ai/providers/:name/models/load`
  - `POST /api/ai/providers/:name/models/unload`
  - `GET /api/ai/config`
  - `PUT /api/ai/config`
  - `POST /api/ai/chat`
  - `GET /api/ai/messages`
  - `POST /api/ai/clear`
  - `GET /api/ai/sessions`
  - `PUT /api/ai/sessions/:id/title`
  - `DELETE /api/ai/sessions/:id`
  - `POST /api/ai/sessions/:id/switch`
  - `POST /api/ai/sessions/new`
  - `GET /api/ai/memories`
  - `PUT /api/ai/memories/:id`
  - `DELETE /api/ai/memories/:id`

- **SSE Stream Format:** `sendChatMessage` returns a `ReadableStream<Uint8Array>`. In direct-services mode, this is constructed in-process by iterating over the chat session's async generator. Each SSE event is `data: {JSON}\n\n` with types: `token`, `tool_call`, `tool_result`, `done`, `error`. In fetch mode, `sendChatMessage` checks `Response.ok` first and parses a non-2xx canonical JSON body as `ApiError` before exposing any body as SSE. HTTP 409 identity conflicts and HTTP 503 durability/lifecycle failures therefore enter the same visible chat-error flow as direct-service stream errors instead of appearing as successful empty streams.
- **Notes:** Hono, Vite inline, and direct-services chat adapters delegate provider auth normalization, credential reads, executor/tool-context construction, latest restore, and session switch/start to `AiChatApplicationService`. AI routes match exact pathnames, decode raw identifiers once, and return the same `{ error, code, details? }` contract for malformed JSON/URL encoding and validation/conflict failures. Direct session and memory mutations await the runtime flush; invalidations occur only after durable success, and retained retries cannot duplicate a memory or event. A foreground send accepted before Tauri quiescence owns a scoped reservation and AI-only writer graph through provider/tool completion and final persistence; ordinary late work remains rejected. Session deletion advances a generation/tombstone before draining, invalidating delayed switch activation leases and late writer registration; only a definitely pre-publication failure may clear that tombstone. `AiConfigurationService` validates and encrypts first, commits every changed AI setting atomically, invalidates provider-bound chat, and emits one redacted post-commit event. Configuration reads continue to expose only `hasApiKey`/`hasOAuthToken`, never credentials. Direct delete-all remains one transaction, while fetch mode retains the existing per-item HTTP contract.

---

## settings.ts

- **Path:** `src/ui/api/settings.ts`
- **Purpose:** App settings persistence, storage info, and data export.
- **Key Exports:**

| Function         | Signature                                  | Description                 |
| ---------------- | ------------------------------------------ | --------------------------- |
| `exportAllData`  | `() => Promise<{ tasks, projects, tags }>` | Export all data             |
| `getAllSettings` | `() => Promise<Record<string, string>>`    | Get client-visible settings |
| `getAppSetting`  | `(key) => Promise<string \| null>`         | Get a single setting        |
| `getStorageInfo` | `() => Promise<{ mode, path }>`            | Get storage backend info    |
| `setAppSetting`  | `(key, value) => Promise<void>`            | Set a single setting        |

- **REST Endpoints (server mode):**
  - `GET /api/settings`
  - `GET /api/settings/:key`
  - `PUT /api/settings/:key`
  - `GET /api/settings/storage`
- **Notes:** Hono, Vite inline, and direct-services settings adapters all await `AppSettingsService.setForClient`. Generic writes share one allowlist/value-validation transaction, reads share one sensitive-key redaction policy, and events contain only the key. The internal direct adapter resolves only after the sql.js persistence flush; a post-commit disk failure rejects with an actionable pending-save error, withholds the event, and retains an idempotent result for retry. Hono and Vite use the same async service outcome with no external flush and preserve the retryable 503 envelope if a hook is configured. Dedicated authorized contracts (AI config and community-plugin mode) use trusted raw service writes rather than exposing those keys through the generic endpoint and are outside this bounded adapter change. In direct mode, `getStorageInfo` returns the packaged desktop SQLite location (`AppData/ASF Junban/junban.db`).

## Complete backup

Fetch mode exposes authenticated `GET /api/backup/complete` and `POST /api/backup/complete`; the POST requires `Idempotency-Key` and both responses use sensitive `Cache-Control: no-store` behavior. Hono, Vite-inline, and direct-services mode share strict `junban-complete-backup` v1 validation, canonical checksum, bounded size/category admission, restore-ready-only atomic restore, and exact replay/conflict outcomes. Complete backup is never routed through `/api/tasks/import`.

## 9+ remediation notes

- `apiFetch()` attaches only an operator-entered remote/API token. It does not retry 401 responses through `/api/session-token`, accept a runtime cookie, or read `VITE_API_TOKEN`; the removed network bootstrap cannot authorize mutations through Hono, Vite inline middleware, or a reverse proxy.
- Community-plugin mode is toggled through `POST /api/plugins/community-mode`, not the generic settings API. Plugin install, community-plugin enablement, and permission-approval requests include `localConfirmation: "trusted-local-plugin"` as a user-acknowledgement workflow marker; it is not a security boundary beyond local API authentication.
- AI configuration uses one browser-compatible application service across transports: it validates and encrypts before its atomic transaction, never includes secrets in invalidation payloads, and does not expose success before the direct sql.js flush completes.
