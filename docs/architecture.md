# How Junban runs

A profile has **one live owner**. A phone, a desktop window and an assistant can see the same tasks because they send requests to that owner, not because they synchronize copies of a database. Node builds and tests the frontend; it is not part of the shipped runtime.

```mermaid
flowchart LR
  web[Browser] -->|HTTP + SSE| api[Owner: junban-server library]
  view[Desktop webview] -->|HTTP + SSE| api
  view -->|Native actions only| shell[Tauri shell]
  shell -->|Hosts in-process| api
  cli[CLI or MCP session] -->|Authenticated HTTP| api
  api --> app[junban-app]
  app -->|Repository port| worker[Storage worker]
  worker --> db[(Profile SQLite)]
  api -. optional private IPC .-> child[Plugin host child]
```

## Who opens the database?

- **Hosted:** the [server binary](../crates/junban-server/src/main.rs) starts a [HostedOwner](../crates/junban-server/src/hosted_owner.rs) and serves the built UI and `/api/v1` on the same listener. Binding is loopback by default. [Tailnet access](setup.md#use-over-tailnet) forwards to that owner; it is not another deployment of the data.
- **Desktop:** the [Tauri shell](../src-tauri/src/shell.rs) starts that same owner **inside the desktop process**. Its main and Quick Capture webviews use HTTP for workspace data; the [native bridge](../src/ui/desktop/bridge.ts) is for OS/window operations. Closing the window can leave the owner running in the tray. Quit shuts it down.
- **CLI and MCP:** the [session](../crates/junban-cli/src/session.rs) either uses an explicit server and credential file, or discovers the local owner using private `runtime.json`. Local discovery verifies loopback identity and the owner's per-start TLS key **before** sending the bearer. A health response alone is not proof. If no owner is available, the client can start an API-only owner in its process, but only after obtaining the same exclusive profile lock. A busy profile is not permission to open a parallel writer. CLI releases its temporary owner when the command ends; MCP retains its session until shutdown.

The [storage owner](../crates/junban-storage/src/lib.rs) takes `profile.lock` before opening `junban.sqlite3`. Normal operation uses a bounded command queue and a dedicated thread with one SQLite connection (WAL, foreign keys); async HTTP handlers do not run SQL themselves. Recovery mode keeps the lock but offers a restricted router, not a second live workspace.

## Where the boundaries are

| Source                                                        | Owns                                                                                                                          | Keep out                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| [junban-domain](../crates/junban-domain/src/lib.rs)           | Validated values, tasks, calendar/recurrence, planning, capture and filter rules                                              | HTTP, SQL, async orchestration                                 |
| [junban-app](../crates/junban-app/src/lib.rs)                 | Use cases, repository port, mutation receipts and event types                                                                 | Transport or driver code                                       |
| [junban-storage](../crates/junban-storage/src/lib.rs)         | Owner lock, command worker, migrations, queries, atomic changes, backup and restore                                           | Presentation policy                                            |
| [junban-server](../crates/junban-server/src/lib.rs)           | Owner composition, Host/origin and principal checks, routes, OpenAPI, live updates, reminder coordination, plugin supervision | Native window controls, Wasmtime engine                        |
| [junban-cli](../crates/junban-cli/src/lib.rs)                 | Discovery, HTTP session, automation catalog and terminal output                                                               | A second path to SQLite                                        |
| [junban-mcp](../crates/junban-mcp/src/lib.rs)                 | Stdio tools, resources and prompts over that session                                                                          | Operator-only tools and logs on stdout                         |
| [junban-ai](../crates/junban-ai/src/lib.rs)                   | Lazy provider clients, chat/speech adapters, bounded streams and cancellation                                                 | Workspace mutation or secret persistence                       |
| [junban-plugin-sdk](../crates/junban-plugin-sdk/src/lib.rs)   | Typed plugin interfaces (WIT), signed package inspection, grants and private protocol                                         | Guest execution                                                |
| [junban-plugin-host](../crates/junban-plugin-host/src/lib.rs) | On-demand child process with bounded Wasmtime stores and typed callbacks                                                      | Database, bearer or policy authority; the parent checks grants |
| [junban-desktop](../src-tauri/src/main.rs)                    | Owner lifecycle, windows, tray, clipboard, shortcuts, updates and native reminders                                            | Task mutation via Tauri commands                               |
| [React](../src/App.tsx)                                       | Drafts, views, user feedback, presentation of confirmed state; optional browser speech                                        | SQL or a separate application server                           |

## Follow one click: add a task

1. [TaskInput](../src/ui/components/TaskInput.tsx) previews quick entry, resolves its project/tags and freezes the submitted draft. [useTaskMutations](../src/ui/hooks/useTaskMutations.ts) gives the task write a stable operation ID. New tags, when needed, have their own writes.
2. [The renderer API client](../src/ui/api/client.ts) sends `POST /api/v1/tasks` with an `Idempotency-Key`. [Server middleware](../crates/junban-server/src/lib.rs) checks Host, origin, principal and [route access](../crates/junban-server/src/authz.rs). The [handler](../crates/junban-server/src/routes.rs) converts the wire request to a domain draft and calls [the application service](../crates/junban-app/src/service.rs).
3. The service supplies a task identity and timestamp to its repository. On the worker, [task creation](../crates/junban-storage/src/task_ops.rs) and the [transaction helpers](../crates/junban-storage/src/tx.rs) commit the write, receipt, activity, revision and event together. Exact replay returns the original result; reusing a key with different input conflicts.
4. **After commit**, the worker notifies subscribers even if the original HTTP client disconnected. The submitter can learn the outcome from its receipt or the committed event. [WorkspaceContext](../src/ui/context/WorkspaceContext.tsx) coordinates view refresh and Undo. Other windows catch up through [SSE](../crates/junban-server/src/sse.rs); an event outside retained history requires a fresh snapshot. A dropped response is not proof the save failed.

The desktop Quick Capture window has no preview, so it sends the typed text and one operation ID to `POST /api/v1/tasks/capture` instead. The owner reads the text and saves the task in a single transaction, using the same task creation as above:

- **Dates** are relative to the owner's clock when the task is first saved. A caller can set `today_default` to put an otherwise unscheduled task on the owner's current day; Quick Capture does not.
- **A project** is matched by name, ignoring case and surrounding spaces ([one rule](../crates/junban-storage/src/rows.rs) for capture, filters and imports). Capture must match exactly one project; an unknown or shared name is rejected with a sentence the window shows as written, and nothing is saved.
- **A new tag** is created in the same transaction, so a rejected capture leaves no tag behind.
- **A retry** with the same operation ID and text returns the original task and tags, even after midnight or a rename, because the receipt is checked before the text is read again. A definite rejection of that retry therefore proves nothing was saved, and the window unlocks the draft.
- **Undo** removes the task. A tag created with it stays in the catalog.

The main-window task input still previews, resolves names and creates tags in TypeScript before `POST /api/v1/tasks`.

Continue with [the data model and change recipes](changing-junban.md), [testing and debugging](../CONTRIBUTING.md), or the [glossary](glossary.md).
