# Unified Desktop Storage and Hosted Access ExecPlan

## Purpose / Big Picture

Junban's packaged Tauri app and its hosted Hono server must stop behaving like two unrelated products with separate default databases. Packaged desktop, the local API, and Tailnet browsers will use one AppData SQLite database with one authoritative writer: a Junban-owned local server process bundled with the desktop app. The desktop webview becomes a client of that local server. Closing the window to the tray keeps the server available; a true Quit drains and stops it. Hosted web access and launch-at-login remain explicit, off-by-default Settings choices.

Source browser development may retain isolated development profiles and Vite-inline services. Those are test/development environments, not competing production owners of packaged AppData.

## Current Baseline and Evidence

Historical pre-cutover baseline commit: `80682b5` with a clean working tree. Its last broad gate passed 4,517 tests with 5 skipped, browser smoke 36/36, backup/accessibility E2E 23/23, packaged persistence 4/4, production build, Rust checks, audits, and specialist review. Reviewed Phase 2 implementation and resource-fix commits through `52460ae` replaced that split; this worktree hardens that integrated state.

Current integrated state:

- Packaged main and Quick Capture renderers install native runtime configuration before dynamically importing their respective graphs; packaged `useDirectServices()` is false.
- `src/bootstrap-web.ts` and `src/db/persistence.ts` remain internal/legacy sql.js characterization and cutover compatibility surfaces, not active packaged persistence.
- A bundled target-native Node 22/Hono process owns `AppData/ASF Junban/server/junban.db`; the explicitly started served-web host borrows the same authority under an exclusive owner lock.
- Rust owns sidecar startup, authenticated readiness, bounded restart/crash handling, tray/quit lifetime, native recovery, and controlled pre-cutover restore.
- The first startup validates and copies one eligible historical sql.js generation, retains a pre-cutover backup, installs a fail-closed legacy guard, then commits durable server authority.

A local prototype bundled `src/server.ts` with esbuild (2.4 MiB plus better-sqlite3), launched it under Node 22 against a private disposable SQLite path, and verified `/api/health`, authenticated `/api/tasks`, and frontend serving. This proves the TypeScript/Hono service graph can run as a desktop child; production packaging, migration, lifecycle, and cross-platform evidence remain required.

## Target Acceptance Contract

1. **One packaged data authority.** A packaged desktop process never initializes sql.js against AppData. Its bundled local server is the sole AppData database owner for normal application work and hosted clients.
2. **Existing data survives.** An upgrade first resolves any legacy sql.js save marker/temp/backup state with behavior equivalent to `loadDbFile()`, validates SQLite, creates a durable pre-cutover backup, records authority migration, and only then opens better-sqlite3. Ambiguous state fails closed with exact recovery guidance.
3. **No silent fallback.** Sidecar startup, protocol, token, migration, port, or health failure opens a bounded native recovery screen. It never silently opens the database through sql.js.
4. **Bundled and version-locked.** Windows x86_64, Linux x86_64, macOS arm64, and macOS x86_64 bundles carry a matching Node runtime, bundled server code, migrations, frontend assets, built-ins, and ABI-compatible better-sqlite3 binary. No packaged installation requires a checkout, pnpm, or system Node.
5. **Lifecycle correctness.** Startup verifies an authenticated protocol/version handshake. Tray close keeps the child alive. Quit/restart uses renderer preparation followed by a parent-child stdin drain request and bounded wait; force termination is a visible fallback only after the shutdown deadline.
6. **Hosted access is explicit.** Off by default. Enabling it serves the packaged frontend through the loopback server, admits only configured Host values, preserves bearer-token authentication, and provides a copyable `tailscale serve --bg` command. Junban does not install Tailscale or mutate Tailscale Serve automatically.
7. **Login start is explicit.** An independent off-by-default setting launches Junban hidden at OS login. Its app-lifetime server then starts normally. Explicit Quit stops hosting.
8. **Token safety.** A cryptographically random full-admin token is held in a private native file and passed in memory only after native admission to the trusted main or Quick Capture renderer. It is never placed in assets, URLs, localStorage, logs, or renderer-to-renderer messages. Runtime mutation, recovery, reveal, and rotation remain main-only; rotation is restart-bound and invalidates old clients.
9. **Recovery and updates.** Desktop/server protocol mismatch, occupied port, crashed child, failed migration, and interrupted authority transition are recoverable without two writers. Desktop and child resources update as one signed bundle.
10. **Parity.** Existing Hono API, backup/restore, reminders, AI, plugins, idempotency, task mutation, and accessibility behavior remain covered. Any intentional packaged-only behavior change is documented.

## Progress

- [x] Confirm Shikin's actual lifecycle and distinguish it from OS-login autostart.
- [x] Reproduce the architecture split and reject concurrent sql.js/better-sqlite3 ownership.
- [x] Prototype a bundled Hono server under Node 22.
- [x] Approve this plan through planning review; implementation architecture review remains a later integrated gate.
- [x] Build deterministic desktop-server resources, dormant against packaged AppData (Phase 1, Linux x86_64 host evidence only; native matrix and Tauri activation remain deferred).
- [x] Atomically land native ownership, legacy recovery, protocol handshake, and packaged renderer cutover so no intermediate build can activate both drivers.
- [x] Harden Phase 2 Quick Capture admission, existing-authority validation, downgrade-guard preservation, Windows-safe interrupted publication, and recursive Linux bundle evidence.
- [x] Close verified Phase 2 database-review findings UDS-DB-001 through UDS-DB-003 with guarded one-shot recovery, crash-resumable publication, and SQLite-authoritative owner reclamation.
- [x] Add Phase 3 native/backend hosted-access authority, restart-bound token/config mutation, exact Host/origin/static policy, and hidden OS-login autostart, plus typed frontend helpers.
- [x] Build the visual Hosted Web Access / login-start Settings card (jsdom coverage + production build; real packaged Tailnet dogfood and cross-platform accessibility review remain pending).
- [x] Repair the packaged sql.js-to-Drizzle migration-journal handoff and pass the real Node 22 Linux unified-runtime cutover/rollback acceptance harness.
- [ ] Complete the remaining cross-platform migration/lifecycle/recovery matrix, broad validation, and sequential specialist review.

## Surprises & Discoveries

- Both paths use the SQLite file format; the defect is separate drivers, paths, and ownership. sql.js rewrites whole images while better-sqlite3 uses live WAL connections, so sharing one file concurrently is unsafe.
- A bundled ESM server needs a `createRequire(import.meta.url)` banner for CommonJS dependencies such as `yaml` and must keep `better-sqlite3` external with its matching native addon.
- Built-in plugin entry points are dynamically loaded from disk and therefore need explicit compiled/bundled resources in addition to the main server bundle. The staged smoke imports every separately bundled entry under the staged Node runtime.
- Bundling changes `import.meta.url` for every included module. The migration CLI's former URL-only main check therefore ran during the first server prototype and created the mismatch-test database before protocol validation. A basename-plus-URL main guard now keeps bundled server startup dormant until `startServer()` validates the contract; focused coverage preserves direct `migrate.ts` execution.
- The bundled migration module resolves its default migration folder beside `server.mjs`, so migrations are staged at the resource root rather than under the source-only `db/` topology.
- The existing native shutdown handshake is reusable, but child drainage must happen before `app.exit()`/`app.restart()`, not in `RunEvent::Exit`.
- Phase 1 was built and smoked only on Linux x86_64 with Node 22.22.0/module ABI 127. Cross-target inputs and rejection checks exist, but Windows and macOS proof remains release-matrix work.
- Quick Capture intentionally has no Settings provider or application service graph. Reusing `TaskInput` after packaged fetch admission therefore required separating settings-free `TaskInputCore` from the application settings wrapper rather than importing `SettingsContext` into the capture graph.
- Runtime credential authorization must be per command, not per capability file alone: trusted `main` and `quick-capture` labels may call the read-only config command, while every retry/repair/restore/restart command still checks `main` in Rust.
- Windows cannot replace an existing destination with the same rename assumptions as POSIX. Interrupted cutover now treats already-published database/backup files as immutable claims, resumes only on an exact validated hash match, and preserves conflicting files.
- Staged-resource manifest verification alone cannot prove installer inclusion. Tauri must receive the recursive `resources/desktop-server/` directory, and the Linux release job now inventories the actual DEB for the nested manifest, runtime, server, frontend, and native addon.
- The owner guard was already stronger than its diagnostic JSON: successful SQLite `BEGIN EXCLUSIVE` proves no conforming owner remains. Consulting marker PID liveness after that proof created only false permanent blocks (PID reuse and partial publication), so the marker is now atomically replaceable diagnostics under the guard.
- Keeping explicit restore in Rust would have duplicated ownership and recovery semantics. The bundled server entry can admit a token-free exact one-shot operation before environment loading/service composition, allowing normal packaged and served startup to replay the same transition under the same Node guard.
- Quick Capture needs the bearer token for its loopback fetch transport but does not need hosting authority. A separate exact connection command/response keeps full config, hostname guidance, mutation authority, token reveal, and autostart permissions main-only without weakening Quick Capture startup admission.
- Initial native window visibility must be false for a flash-free login start. Normal setup explicitly reveals it, while exact `--hidden` leaves the renderer alive to start the ordinary sidecar in the tray; the single-instance callback reveals only launches without that exact argument.
- The authority cutover copied a valid full sql.js image, but migration authority did not cross drivers: `migrate-web.ts` records `__junban_web_migrations`, while Drizzle reads only `__drizzle_migrations`. The real unified harness therefore reached Node migration `0000` and failed on existing `app_settings`. Table existence cannot safely repair this because it cannot prove data migrations. The staged SQL/meta chain now authorizes an exact transactional journal handoff after backup.
- Once that defect was fixed, the unified harness exposed a representation-only inventory comparison: the canonical complete-backup checksum and all inventory values matched, but Node's parsed response used a different object-key insertion order than the sql.js fixture. The harness now compares the exact flat key/value shape independently of insertion order while retaining the checksum assertion; no data-parity assertion was removed.

## Decision Log

### D1 — Server authority rather than concurrent access

Accepted: packaged desktop always talks to a local Hono server that exclusively owns AppData SQLite.

Rejected: opening the same file through packaged sql.js and better-sqlite3. Whole-image publication can overwrite WAL-era changes and cannot provide safe shared ownership.

### D2 — App-lifetime child rather than an independent OS service

Accepted initially: Tauri owns the child. Tray close keeps it running; true Quit stops it. Optional OS-login launch starts Junban hidden.

Deferred: an independent service that survives explicit Quit. It adds install/uninstall privilege, updater ordering, stale-version, and orphan ownership risks. It can be reconsidered only after the bundled authority is stable.

### D3 — Bundled runtime rather than system Node

Accepted: stage one target-native Node runtime and ABI-matched better-sqlite3 addon in each desktop artifact. Bundle JS dependencies with esbuild and retain only the native package surface required at runtime.

Rejected: repository paths, pnpm, or system Node in packaged production.

### D4 — Fixed loopback API with explicit recovery

Accepted: configurable native port, default `4822`, bound only to loopback. Occupation fails closed into recovery rather than silently selecting a port that would break persistent Tailscale Serve configuration.

### D5 — Manual Tailscale Serve ownership

Accepted: Junban displays/copies a command targeting its loopback port and exact allowed hostname. Tailscale installation, login, ACLs, daemon startup, and Serve configuration remain user-owned.

Rejected: shelling out automatically and possibly overwriting unrelated Serve configuration.

### D6 — Restart-bound native configuration authority

Accepted: a versioned, native-owned `desktop-runtime.v1.json` outside SQLite is the sole authority for the port, hosted-enabled state, exact Host/origin allowlist, and configuration generation. A separate private native token file is the sole token authority. Both use atomic publication, private permissions, and immutable child-start snapshots. Trusted main and Quick Capture labels may read the in-memory loopback config only after Rust admission; all mutation/recovery/restart commands remain main-window-only. Complete backup never transfers or changes either file or OS autostart state. Corrupt native configuration fails closed into native recovery rather than importing defaults that could change exposure.

Authority, port, hosted Host allowlist, frontend serving, and token rotation apply through the existing durable restart handshake. No live handoff between drivers or partially updated authorization state.

### D7 — New authoritative path and downgrade guard

Accepted: cutover moves the validated legacy image into a new server-owned AppData namespace such as `ASF Junban/server/junban.db`; the legacy sql.js pathname is removed and protected by a valid fail-closed interrupted-save guard that old packaged versions already refuse to bypass. Before server readiness, rollback may restore the pre-cutover image and remove the guard. Once authority is committed before the first ready state, automatic downgrade is prohibited even if no user mutation is observed: recovery archives/checkpoints the current database and WAL, offers complete-backup export when the server can run, and requires explicit acknowledgement before restoring the older image. This conservative boundary prevents post-cutover writes from being silently discarded and prevents an old binary from opening a live WAL database.

### D8 — Parent liveness is part of server admission

Accepted: the child receives a dedicated piped stdin liveness channel. EOF or an explicit parent command immediately stops new admission and begins bounded graceful shutdown. Linux additionally uses a parent-death signal where supported; Windows uses kill-on-job-close containment; macOS relies on the non-inherited liveness pipe plus bounded relaunch cleanup. Abrupt-parent tests are release evidence on every target.

### D9 — Existing authority validates; it does not clean up evidence

Accepted: first-cutover code may remove generation-bound legacy candidates only after their data is durably represented in the retained backup/server database and a synced transition marker exists. Once final authority exists, startup accepts the exact guard unchanged, recreates it only from a wholly clean/missing namespace, and otherwise returns one stable downgrade-artifact error without removing final/temp/backup/marker/WAL/SHM or expected `.corrupt` evidence.

### D10 — Quick Capture receives read-only admission, not runtime ownership

Accepted: packaged Quick Capture must install the same fixed loopback URL/token before importing even its event-only graph, preventing future API imports from freezing `BASE` at `/api`. Its capability and Rust label check expose only `desktop_runtime_connection_config`; failed admission renders a focused instruction to use main-window recovery. Full runtime config, retry, repair, hosting/token mutation, restore, restart, autostart, Settings, sql.js, and direct services remain unreachable.

### D11 — Actual installer inventory is release evidence

Accepted: recursive staged resources remain manifest-verified before Tauri runs, and Linux additionally verifies the actual generated DEB. The bundle check is intentionally independent of the staging manifest and fails if nested runtime/server/frontend/addon files are absent.

### D12 — Guarded Node one-shot owns explicit recovery

Accepted: Rust stops only its managed child, then invokes `recover-pre-cutover` from the already verified target-native artifact. The one-shot validates exact protocol/build/path contracts, receives no API token, uses parent containment, acquires `owner.lock.sqlite`, writes a synced hash-bound transition before destructive work, and emits one bounded code-only result without opening the HTTP listener or service graph. Both normal packaged and served startup resolve pending recovery after acquiring that same guard and before bootstrap.

The SQLite exclusive transaction is ownership authority. `owner.lock` remains atomic bounded diagnostics; once the guard is acquired, bounded plain stale/partial/reused-PID state can be removed without interpreting PID liveness. Unsafe marker/guard entries remain fail-closed.

Rejected: duplicating SQLite lock semantics and crash recovery in Rust, or relying on recovery-button visibility while leaving the command boundary able to mutate a database owned by `share:host:start`.

### D13 — Split renderer admission and native-owned hosted config

Accepted: strict native config v2 owns port, hosted state, maximum-eight normalized exact ASCII DNS names, and generation; token authority remains a separate private atomic file. Main receives full authority and mutation/retry/autostart capability. Quick Capture receives one smaller exact connection response. Every mutation stops the child before atomic publication and authenticated restart; retry may explicitly replace stale renderer state after a post-write startup failure.

Accepted: hosted mode remains a loopback-only server behind user-managed Tailscale Serve. Off means no packaged static frontend route; on adds only exact configured Hosts and `https://hostname` origins. Junban returns display-only command/URL guidance and never executes Tailscale.

Rejected: wildcard binding/origins, deriving hostnames from requests, passing full hosting metadata to Quick Capture, reverting a newly written token after startup uncertainty, coupling login start to hosted access, or building the visual card in this backend wave.

### D14 — Migration authority crosses drivers by exact journal handoff

Accepted: standard web and Drizzle journal schemas and every row are strict canonical prefixes. A populated database with an absent or empty native journal is eligible for recovery only from a valid non-empty web prefix; a healthy native prefix is accepted alone or when equal to/extending an older web prefix. One bounded immutable migration snapshot reads strict `meta/_journal.json`, verifies the exact SQL inventory, reads every SQL file once, computes Drizzle-compatible SHA-256/splits, and is the sole resource authority. After the ordinary pre-mutation backup, `BEGIN IMMEDIATE` precedes a fresh read of all database journals; only that transaction-local state authorizes bound handoff rows and application of the same snapshot's suffix. Full prefixes execute no DDL twice, partial prefixes execute only remaining migrations, and reruns create no additional backup.

Rejected: table-existence-only journal admission; latest-row-only native admission; stale pre-transaction validation; re-reading resources through Drizzle `migrate()`; inferring applied migrations from application tables; replaying `0000`; accepting malformed/fabricated/gapped/future/unknown/conflicting authority; importing browser-only sql.js/raw modules into Node; mutating the retained legacy source/cutover backup; or creating a journal without a recoverable pre-mutation snapshot. A populated database without verifiable migration authority fails closed with explicit recovery guidance.

## Context and Orientation

Primary files:

- `src/server.ts`, `src/server-lifecycle.ts`, `src/server-app.ts`: child entry, drain behavior, API/static composition.
- `src/bootstrap.ts`, `src/db/client.ts`, `src/db/migrate.ts`: Node storage authority.
- `src/db/persistence.ts`, `src-tauri/src/durable_persistence.rs`: legacy sql.js publication/recovery semantics to preserve at cutover.
- `src/ui/main.tsx`, `src/ui/api/helpers.ts`, `src/ui/api/direct-services.ts`: transport initialization and packaged direct mode.
- `src/ui/views/settings/DataTab.tsx`: Server Connection, backup, and future hosted controls.
- `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, capabilities: child lifecycle, commands, resources, startup, tray, and autostart.
- `scripts/build-cli.mjs`, new desktop-runtime build scripts, `.github/workflows/release.yml`: target-native resource staging and release evidence.
- `docs/guides/{ARCHITECTURE,SETUP,SECURITY,RELEASES,TROUBLESHOOTING}.md`, `docs/frontend/{API_LAYER,VIEWS}.md`, `docs/backend/{DATABASE,STORAGE}.md`, `CLAUDE.md`, roadmap, changelog.

## Full Plan of Work

### Phase 1 — Deterministic desktop-server artifact, dormant for production data

1. Add a dedicated build script and sidecar protocol/version module.
2. Bundle `src/server.ts` for Node 22 with esbuild; stage migrations, frontend `dist`, registry seed, and separately built built-in extensions.
3. Stage a target-native Node executable and minimal better-sqlite3 runtime files. Verify target triple, Node ABI, native addon architecture, checksums, executable mode, and a real disposable startup before Tauri bundling.
4. Configure Tauri resources and update the release matrix so each target builds and tests its own runtime. Include all resources in immutable unsigned-artifact checksums and later platform signing.
5. Add a machine-readable ready handshake plus a dedicated parent-liveness stdin protocol. Explicit shutdown or pipe EOF stops admission and invokes bounded server drainage without polluting ordinary server/CLI stdout contracts.
6. Keep this artifact unreachable from packaged AppData in every Phase 1 build. All launch tests use disposable paths. Add a guard test proving no production startup branch can spawn it yet.

### Phase 2 — Atomic native authority and packaged renderer cutover

This phase is one activation milestone. Native AppData child startup and packaged `useDirectServices() === false` must land together. No intermediate commit or distributable build may spawn better-sqlite3 against AppData while packaged imports can initialize `bootstrapWeb()`.

1. Add a Rust `DesktopServerManager` with explicit `starting`, `running`, `failed`, `stopping`, and `stopped` states; one child generation; redacted bounded diagnostics; main-window-only commands; and a versioned native configuration snapshot.
2. Resolve the existing AppData database path exactly. Add Node-side legacy sql.js recovery with parity tests for marker/temp/backup combinations, SQLite validation, quarantine behavior, and fail-closed guidance.
3. On first cutover, acquire an authority transition marker, recover legacy state, create and validate a durable immutable backup, fsync publication into the new server-owned database namespace, install the old-version downgrade guard, and commit authority before any ready response. Interrupted steps resume idempotently.
4. Initialize native runtime configuration before importing or rendering any application module. Startup blocks at a minimal native bootstrap/recovery shell until authenticated child readiness; failure never imports packaged direct services.
5. Make packaged production use fixed native-managed fetch mode in the same activation commit. Keep arbitrary packaged remote URLs disabled. Tauri dev remains pinned to its development Hono server. Add static/intermediate-build tests proving no packaged execution path can open both drivers.
6. Spawn the bundled runtime with private environment, piped parent-liveness stdin, captured bounded diagnostics, loopback bind, server-owned AppData DB/plugin paths, resource paths, API token, and protocol expectations. Verify authenticated health and protocol before reporting ready.
7. Extend CSP and CORS narrowly for the loopback endpoint and known Tauri origins. Keep the token in memory; never persist it to renderer localStorage.
8. On renderer-approved Quit/restart, stop admission, write the drain command, wait through the server deadline, and only then exit/restart. Pipe EOF handles abrupt parent death. Add Linux parent-death and Windows job containment where available; relaunch verifies and cleans no stale generation before starting.
9. Replace packaged direct persistence tests with server-authority tests. Retain sql.js only for internal browser-compatible characterization and explicit legacy recovery/cutover tests.
10. Add a native startup/recovery view for sidecar health, protocol mismatch, occupied port, missing resources, migration ambiguity, corrupt native config, child crash, and interrupted cutover. Provide Retry, safe configuration repair, open-log-folder, archive/export where available, explicit rollback acknowledgement, and Quit; never expose secrets.
11. Reconcile complete-backup restore and restart barriers so packaged restore restarts the app/child while leaving native runtime configuration, token, Host authority, and OS autostart unchanged.
12. Add single-instance behavior so a second launch focuses the existing process rather than starting another child.

### Phase 3 — Settings and startup UX

1. Replace the packaged local-only explanatory block with a Hosted Web Access card showing local-server status, database path, port, and ownership.
2. Add off-by-default hosted frontend enablement and exact Tailnet/MagicDNS hostname validation. Apply via restart and configure Host/origin admission without wildcard binding.
3. Add copy/reveal/rotate controls for the full-admin token with accessible confirmation and warnings.
4. Display a copyable `tailscale serve --bg http://127.0.0.1:<port>` command, served URL guidance, and explicit notes that Tailscale install/login/ACL/Serve state are external.
5. Add Tauri autostart integration and an off-by-default “Launch Junban at login” switch. Login launches hidden/trayed; normal launches remain visible.
6. Ensure status, pending restart, errors, keyboard focus, announcements, and target sizes meet existing accessibility conventions.

### Phase 4 — Tests, documentation, and rollout

1. Unit-test config parsing, token generation/redaction, protocol, child state machine, legacy recovery matrix, authority marker, path permissions, shutdown joining, and restart idempotence.
2. Integration-test a staged child against a disposable copy of a real sql.js database; compare complete-backup inventories/checksums before and after cutover; exercise mutations from desktop and a second HTTP client.
3. Test lost startup response, child crash, occupied port, protocol mismatch, interrupted cutover, corrupt marker, corrupt native config, restore restart, token rotation, stale token recovery, tray lifetime, explicit Quit, and login setting. Complete-backup restore must leave native hosting/token/autostart authority byte-for-byte unchanged.
4. Kill the parent abruptly and prove stdin EOF/platform containment removes the listener, child, and SQLite lease before a clean relaunch. Run this on Linux x86_64, Windows x86_64, macOS arm64, and macOS x86_64.
5. Exercise pre-commit rollback and post-commit upgrade–mutate–rollback–relaunch fixtures, proving post-cutover work is archived and never silently replaced.
6. Build and smoke-test Linux locally. Require CI matrix evidence for Windows and both macOS architectures before release.
7. Update canonical architecture, storage, database, API, Settings, setup, security, troubleshooting, release, roadmap, changelog, and development guide documentation.
8. Run the sequential review gates in this plan, track every material finding by stable ID, and resume the same reviewer after material fixes where possible.

## Concrete Steps

Representative commands (use the repository's Node 22/pnpm 10 wrapper):

```bash
pnpm build
pnpm build:desktop-server
pnpm test:desktop-server
pnpm test:packaged-runtime
cargo test --manifest-path src-tauri/Cargo.toml
pnpm check
pnpm test:coverage
pnpm test:e2e:smoke
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm tauri:build
```

Native dogfood must use a disposable copied AppData directory first. Never point an experimental child at the user's live packaged database until migration and rollback evidence pass.

## Validation and Acceptance

Required evidence:

- Clean fresh install creates exactly one active AppData SQLite database plus only the exact non-SQLite temp/save-marker downgrade-guard pair in the historical namespace.
- Upgrade fixture inventories and complete-backup checksums match before/after authority cutover.
- Desktop mutation is immediately visible through the hosted endpoint and remote mutation is visible after UI reconciliation; both reference the same task IDs and operation receipts.
- No packaged call reaches `bootstrapWeb()` or `saveDbFile()`.
- Legacy recovery matrix matches prior eligibility rules and rejects ambiguous states without writes.
- Sidecar resources start without system Node or repository files.
- Explicit-recovery replay discards only bounded plain recognized temporaries after its current generation, retained backup, or archive source has exactly hash-verified; injected partial marker, archive, restore-to-active, and DB/WAL/SHM rollback stages deterministically finish or fully roll back, while invalid sources and symlink/directory/oversized states fail closed without deletion.
- Each release target loads its native addon and passes authenticated health/API smoke.
- Tray-close retains the child; Quit/restart drains it; crash produces recovery UI.
- Hosted-disabled rejects unapproved Host values and does not serve the remote frontend. Hosted-enabled admits only configured hostnames and still requires the token.
- Autostart enable/disable is reflected by the OS integration on supported platforms.
- Broad gates and required specialist reviews pass with no open material finding.

## Idempotence and Recovery

- Every cutover step is marker-driven and repeatable: recovery, backup publication, new-path publication, downgrade-guard installation, authority commit, and child startup.
- Before authority commit/ready, rollback may restore the validated legacy image automatically. Authority is conservatively committed before the first server-ready state. After that boundary, rollback is never automatic: prove child death, checkpoint and archive the current database plus WAL/SHM, validate it, offer complete-backup export when possible, and require explicit acknowledgement that restoring the pre-cutover image discards all later work.
- The old sql.js path remains guarded while server authority is active, so a downgraded binary fails closed instead of opening stale or WAL-incomplete data.
- Parent and child protocol versions are checked before database-serving readiness; mismatches do not open storage.
- Parent pipe EOF stops admission and starts bounded child shutdown. Platform containment and relaunch cleanup ensure abrupt parent loss cannot leave a listener or SQLite lease.
- Child restarts join one generation. Token and config changes publish atomically and become active only after restart.
- A second desktop instance cannot start a second storage owner.
- Failed hosted configuration leaves local loopback API authority intact and returns to Settings recovery; it never changes database ownership.

## Reviewers and Checkpoints

Run required checkpoints sequentially against integrated, testable milestones—one reviewer at a time, never a simultaneous reviewer stack:

1. **Plan gate:** planning reviewer for scope, authority, rollback, and cross-platform verifiability; resume the same reviewer after amendments.
2. **Architecture gate:** architecture reviewer after integrated packaged-server transport and migration tests.
3. **Database gate:** database reviewer for legacy recovery parity, cutover atomicity, WAL/checkpoint behavior, downgrade guard, backup, restore, and rollback.
4. **Reliability gate:** reviewer focused on child lifecycle, parent death, crash/relaunch, port conflict, update ordering, and cross-platform evidence.
5. **Security gate:** security auditor for token/config permissions, command/environment handling, local IPC, Host/origin exposure, logging, and Tailscale guidance.
6. **Red-team gate:** red-team reviewer for hostile backup/config/Host inputs, local-process attacks within the documented threat model, downgrade attempts, and orphan authority.
7. **API/integration gate:** API contract reviewer if Hono response/route contracts change; otherwise integrated contract tests plus the architecture gate must prove the transport-only cutover preserves public contracts.
8. **Frontend/accessibility gate:** frontend/accessibility review of bootstrap recovery and Settings UX after axe, keyboard, focus, status, and target-size coverage.
9. **Docs/test-CI gate:** docs auditor and test/CI review sequentially after the release matrix and canonical docs are complete.

Record every material finding and its `open`, `fixed`, `rejected`, or `deferred` resolution in the ledger. Resume the same reviewer for named material fixes where possible.

Findings ledger format:

| ID | Status | Evidence / resolution |
| --- | --- | --- |
| UDS-PLAN-001 | fixed | Phase 2 activates AppData sidecar authority and packaged fetch transport atomically; native readiness blocks application imports. |
| UDS-PLAN-002 | fixed | Parent stdin EOF plus platform containment and four-target abrupt-parent tests are required. |
| UDS-PLAN-003 | fixed | Versioned native config/token files are sole non-transferable runtime authority. |
| UDS-PLAN-004 | fixed | New server DB path, old-version guard, and conservative post-ready rollback boundary prevent silent loss. |
| UDS-PLAN-005 | fixed | Required reviews now run sequentially, one specialist at a time, with a stable ledger. |
| UDS-DB-001 | fixed | The recovery command now launches the bundled one-shot, which acquires the shared SQLite owner guard before filesystem mutation. A real competing owner returns protocol code `OWNER_ACTIVE`; `explicit-recovery.test.ts` hashes backup/authority/main/WAL/SHM before and after and proves no archive or transition marker was created. |
| UDS-DB-002 | fixed | `explicit-recovery.json` is synced and hash-binds the authorized backup plus exact current main/WAL/SHM generation before mutation. Under the acquired authoritative guard, bounded plain partial marker, archive-copy, restore-to-active, and DB/WAL/SHM rollback stages are discarded only after their authoritative source exactly hash-verifies; symlink/directory/oversized and source/archive tampering fail closed without deletion. Boundary-injection tests deterministically replay to completion or exact rollback, and normal startup resolves pending state before service bootstrap. |
| UDS-DB-003 | fixed | `BEGIN EXCLUSIVE` is authoritative; bounded plain stale, empty, partial, live-reused-PID, and atomic-temp diagnostics are reclaimed only afterward and replaced atomically. Focused tests preserve active-guard exclusion and fail closed for symlink, directory, and oversized marker entries. |
| JH-DB-001 | fixed | `migrate.ts` now strictly validates the standard Drizzle/web table schemas and every row as exact canonical prefixes. A populated absent/empty native journal recovers only from a valid web prefix; healthy native authority may extend an older web prefix; malformed, fabricated, gapped, future, and conflicting mixed states fail before migration. Focused controls preserve empty DB, healthy native, and idempotent post-handoff behavior. |
| JH-DB-002 | fixed | After the durable backup, migration starts `BEGIN IMMEDIATE`, re-reads both database journals, and derives handoff/suffix authority only from that transaction-local state. A deterministic second-connection mutation injected after backup is revalidated and rejected without creating the native journal. |
| JH-DB-003 | fixed | One bounded immutable snapshot strictly reads `_journal.json`, verifies the exact SQL inventory, and reads each SQL file once; its SHA-256 hashes and exact Drizzle statement splits drive both handoff and suffix in the same immediate transaction with bound inserts. Production no longer calls Drizzle `migrate()` to re-read resources. A deterministic post-snapshot file replacement cannot change the applied suffix or journal hash. |
| UDS-UI-001 | fixed | Hosted apply and token rotation failures now reconcile authority via `retryPackagedDesktopRuntimeConfig()` instead of re-running the mutation. Hosted apply failure enters a recovering state; recovery that confirms the desired config is live reports applied, recovery that confirms it was not applied preserves drafts with a retryable alert that distinguishes the live recovered authority from the retained unapplied drafts (rather than claiming the display reflects state), and recovery failure enters an unknown state directing to desktop server recovery. Unknown-state `Recover configuration` compares recovered authority to the retained drafts instead of silently discarding them, reporting desired-live when equal or retaining drafts with current-authority-recovered/request-still-unapplied otherwise; it never auto-repeats the mutation. Token rotation failure recovers without generating another token, compares the returned/recovered token to the pre-action token to truthfully report rotated, treating an unchanged token as not applied (error) rather than success, never claims the old token remains active unless confirmed, and enters an unknown state without revealing the token when recovery cannot confirm. Hostname drafts are canonicalized (lowercase/trim, deduplicate, deterministic lexical sort) before dispatch and every comparison to match native BTreeSet normalization, so an applied request with unsorted or duplicate hostnames recovers sorted/deduped and is recognized as live rather than falsely unapplied; native strict validation remains the authority. On token-rotation unknown, the token is immediately masked, reveal and copy are disabled, no token appears in alert/status, and a keyboard-reachable `Recover token status` action calls only `retryPackagedDesktopRuntimeConfig()` (never rotate), is generation/unmount-fenced, updates authority from the response, and truthfully reports recovered-rotated vs confirmed-unchanged by comparing to the pre-action token retained only in memory; focus is preserved through unknown → recovery → settlement. Tests model pre-write unchanged, nominal unchanged-token, post-write applied, unknown-state recovery matching and differing from drafts, recovery failure, unsorted/duplicate draft recognized as live, revealed-token masking with reveal/copy disabled, status-only recovery (retry not rotate), changed-token success, same-token confirmed-not-applied, and recovery-failure-remains-unknown. R1: token unknown-state status recovery now stores the pre-rotation token in a ref at the start of each explicit rotation, preserves it across ambiguous failure/unknown/status-only retry, uses it for all recovery comparisons (not the current shared `authority.apiToken`, which HostedAccessForm can update while status is unknown), clears it only after settled dismissal or replaces it on a new explicit rotation, and remains fail-closed unknown when unavailable. R2: client hostname canonicalization detects and rejects non-ASCII tokens before any normalization or dispatch with inline `role=alert` guidance and disabled Apply, and uses ASCII-only A-Z lowercasing (not Unicode `toLowerCase`) so characters like the Kelvin sign (U+212A) are never folded to `k`; native strict validation remains the final authority for all other grammar. |
| UDS-UI-002 | fixed | The inline rotation confirmation uses `role=group` semantics instead of `role=alertdialog`. Focus moves to Confirm when the confirmation opens, restores to Rotate token on cancel/dismiss, moves deliberately to the pending status during rotation rather than dropping focus, and focuses the recovery/success action on settlement. Focus assertions cover each transition. |
| UDS-UI-003 | fixed | `setPackagedDesktopAutostartEnabled` is split into `mutatePackagedDesktopAutostartEnabled` (mutation only, returns void) and `getPackagedDesktopAutostartEnabled` (status read). The UI reconciles actual OS state after every mutation outcome: a reconciled state that differs from the requested change surfaces a visible role=alert (not silent) while still displaying the exact toggle state, a rejected mutation already in the desired state reports reconciled success rather than error, a verification failure shows unknown rather than stale/unchanged, and the unknown state directs to retrying the OS status check (not desktop-server recovery); Retry reads status only and never repeats enable/disable. Tests cover mutation rejection with status reconciliation, mutation commit with verification failure, status-only retry, no repeated mutation, mismatch alert on a differing read, and reconciled success on rejection-with-desired-state. |
| UDS-UI-004 | fixed | When hosted access is off, the Tailscale Serve command and served URL CTA are gated behind `hostedAccess` and not presented as live. Retained hostname settings are clearly labeled inactive with guidance to enable and apply first. Tests cover both retained-hostname and no-hostname off states. |

## Artifacts and Notes

- Prototype only: `$HOME/.cache/junban-sidecar-proto` (disposable; never production data).
- Plan: `goals/unified-desktop-storage/execplan.md`.
- Future retained dogfood: `dogfood-output/<timestamp>-unified-desktop-storage/` with redacted logs and checksums.

## Outcomes & Retrospective

### Phase 1 — 2026-07-23

Implemented the dormant target-native artifact and parent-liveness harness without changing Tauri configuration/startup, `useDirectServices`, or packaged database paths. `.desktop-server/<target>/` remains ignored and unreachable from production startup. The Linux x86_64 artifact contains the target-suffixed Node runtime, Node 22 ESM server, native `better-sqlite3` runtime, migrations, built frontend, registry seed, and separately importable built-in entries/manifests. Its sorted manifest records target, Node version/ABI, application/protocol compatibility, mode, size, and SHA-256 for every payload file.

Recorded local evidence (Node 22.22.0, pnpm 10.29.1):

- `pnpm build` — passed; Vite production frontend and theme CSS verification completed.
- Focused Vitest (`tests/desktop-server`, build-script tests, lifecycle tests, and migration tests) — 6 files / 44 tests passed.
- `pnpm lint`, `pnpm typecheck`, and `pnpm format:check` — passed.
- `pnpm build:desktop-server` — passed for `x86_64-unknown-linux-gnu` and verified native ELF x86-64 runtime/addon plus the complete manifest.
- A second `pnpm build:desktop-server` produced the same manifest SHA-256, `dbb6cd48fd729043e2c12ba936846899f025a55f5d8c07ac2587a604d4c228b9`.
- `pnpm test:desktop-server` — passed public health, protected API authorization, built frontend, real SQLite migration inspection, every staged built-in import, explicit stdin shutdown, post-readiness and pre-bootstrap stdin-EOF shutdown, closed-listener checks, and protocol mismatch rejection before database creation.

This is not cross-platform evidence and is not a production-storage cutover. Phase 2 still owns native AppData authority/migration and rollback, Tauri child management/containment, authenticated renderer handoff, packaged fetch-mode activation, recovery UI, and release-matrix proof.

### Phase 2 integrated cutover and hardening — 2026-07-23

Integrated implementation through `52460ae` activates one Rust-managed packaged Node/Hono owner for `ASF Junban/server/junban.db`, authenticated packaged fetch transport, durable historical-image cutover/backup/guard authority, owner locking, joined shutdown, bounded restart/crash behavior, native recovery, controlled restore, served-web authority borrowing, and recursive target-native resources. This hardening closes the remaining reviewed gaps:

- Packaged Quick Capture now performs the same native runtime admission before its graph import. Its settings-free `TaskInputCore` keeps the graph event-only, the read-only command is authorized only for exact trusted renderer labels, and all runtime mutations remain main-only.
- Existing authority no longer rewrites or cleans suspicious legacy state. Exact guard validation, clean missing-guard recreation, stable fail-closed downgrade evidence, strict migrated-marker shapes, and preservation tests cover intact, absent, mixed, malformed, WAL/SHM, and `.corrupt` states.
- A durable authority transition marker and immutable hash-matched publication make interrupted backup/server/guard/authority replay safe when destination replacement is unavailable on Windows; conflicting destinations are preserved and rejected.
- Linux release packaging is checked after Tauri bundling by inventorying the actual DEB for the nested desktop-server manifest, target runtime, `server.mjs`, frontend `index.html`, and `better_sqlite3.node`.
- Canonical architecture, storage/database, API/component, recovery, release, and development documentation now describe server authority and retained sql.js characterization consistently.

Recorded local evidence (Node 22.22.0/module ABI 127, pnpm 10.29.1, Linux x86_64):

- `pnpm test:packaged-runtime` — 7 files / 45 tests passed; the broader focused desktop authority/artifact, runtime-config, Quick Capture protocol/UI/settings/receiver, and bundle-verification selection passed 15 files / 81 tests.
- `cargo test --locked --manifest-path src-tauri/Cargo.toml` — 22 Rust tests passed; `cargo fmt --check` passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm docs:check`, and `pnpm workflow:check` — passed.
- `pnpm build` — production Vite build and theme CSS verification passed.
- `pnpm prepare:tauri-desktop-server --target x86_64-unknown-linux-gnu`, `TAURI_ENV_TARGET_TRIPLE=... pnpm verify:tauri-sidecar`, and `pnpm test:desktop-server` — passed with the target-native Node 22 runtime/addon and disposable staged smoke.
- Unsigned `tauri build --ci --no-sign --config src-tauri/tauri.release.conf.json` produced Linux DEB, RPM, and AppImage bundles; `pnpm verify:tauri-bundle-resources --bundle-root src-tauri/target/release/bundle` passed against the generated DEB.

This is complete local Linux evidence for the scoped Phase 2 hardening, not Phase 3 completion or release-matrix proof. Full broad application/E2E/audit gates, Windows and both macOS native bundles and interruption behavior, real packaged upgrade/restore dogfood, real Tailnet access, hosted-access Settings, and login-start Settings remain pending.

### Phase 2 database-review remediation — 2026-07-23

Closed only UDS-DB-001 through UDS-DB-003. Explicit recovery moved from duplicated unguarded Rust filesystem mutation into an exact bundled Node one-shot. Rust still owns trusted UI admission, verified-artifact selection, managed-child stop/restart, parent containment, timeout, and bounded protocol handling. Node now owns the shared SQLite guard, atomic diagnostics, authority/backup validation, durable transition/archive/publication replay, and fail-closed rollback. Phase 3 Settings/login-start work remains untouched.

Recorded local evidence (Node 22.22.0/module ABI 127, pnpm 10.29.1, Rust 1.93.0, Linux x86_64):

- `pnpm test:packaged-runtime` — 8 files / 58 tests passed, including a real competing guard owner with byte-for-byte protected-file comparison, reused-live-PID/partial diagnostic reclamation, unsafe diagnostic rejection, every explicit-recovery boundary, complete post-publication rollback, malformed-transition rejection, normal-startup replay, and exact one-shot protocol.
- Focused protocol/served-host tests — 2 files / 15 tests passed.
- `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm docs:check`, and `pnpm workflow:check` — passed.
- `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked` — passed; 21 Rust tests passed.
- Rebuilt `x86_64-unknown-linux-gnu` target-native resources, prepared and manifest-verified the Tauri artifact, and passed `pnpm test:desktop-server`. The staged smoke ran recovery without an API token while its configured HTTP port was occupied, verified exact backup publication and DB/WAL/SHM archive bytes, received only the bounded completion message, and observed clean process exit.
- Broad `pnpm test` ran 4,580 tests: 4,573 passed and 5 skipped; two assertions in `tests/config/tauri-hardening.test.ts` failed because baseline `6a44075` already grants Quick Capture the read-only `allow-desktop-runtime-config` permission while those unchanged assertions still require it absent. Neither file is changed by this remediation; the scoped packaged-runtime, renderer-cutover, and Quick Capture tests pass. Per scope, this unrelated baseline inconsistency is reported rather than changed.

### Phase 3 native/backend authority — 2026-07-23

Implemented native runtime config v2 migration and validation, exact hostname authority, hosted-off/on child environment, restart-bound port/hosting mutation and token rotation, split main/Quick Capture runtime responses, static Host validation, typed frontend helper APIs, and Tauri autostart 2.5.1 with exact hidden-login behavior. Native config/token/autostart remain outside complete backup. The main window starts native-hidden and normal setup explicitly shows it; manual second-instance launch reveals a hidden app. No code invokes or configures Tailscale.

The visual Settings card and real Tailnet dogfood remain explicitly pending.

Recorded local evidence (Node 22.23.1, pnpm 10.29.1, Linux x86_64):

- Full Vitest run — 376 files passed; 4,592 tests passed and 5 skipped.
- Focused hosted/runtime/config/API suite — 5 files / 35 tests passed.
- `cargo test` — 28 Rust tests passed; `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check` passed.
- `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm docs:check`, `pnpm workflow:check`, and `pnpm db:check` passed.
- `pnpm build` passed, including the production theme-CSS check.
- Target-native resources were prepared and manifest-verified; `pnpm test:desktop-server` passed its staged smoke.
- `pnpm rust:audit` passed with zero vulnerabilities and the existing individually reviewed warning policy.

### UDS-DB-002 partial-temporary replay follow-up

Closed the final crash-resumption gap without expanding into Phase 3. Under the already-held owner guard, a bounded plain partial temp is discarded only after the exact live source, retained backup, or completed archive source has hash-verified. An unpublished malformed marker temp is discarded only when no final marker exists, before any destructive boundary can begin. Final markers, symlinks, directories, oversized entries, and tampered sources/archive generations remain fail-closed and are not deleted.

Recorded local evidence (Node 22.22.0, pnpm 10.29.1, Linux x86_64):

- `tests/desktop-server/explicit-recovery.test.ts` — 15/15 passed, including deterministic partial marker/archive/restore-to-active/DB-WAL-SHM rollback replay, source/archive tampering, and unsafe marker-temp rejection.
- `pnpm test:packaged-runtime` — 8 files / 67 tests passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm docs:check` — passed.
- `pnpm build`, `pnpm build:desktop-server`, and `pnpm test:desktop-server` — passed; the manifest-verified staged target-native smoke completed.

### Phase 3 visual Settings UX — 2026-07-24

Implemented the visual, accessible Hosted Web Access Settings card that replaces the stale packaged-desktop Server Connection placeholder. The new `HostedWebAccessSection` component renders only when `getDesktopRuntimeAuthorityConfig()` is present (main-window authority); Quick Capture and other non-authority renderers show nothing. Browser/source and Tauri-dev Server Connection behavior is unchanged.

The section displays local-server running status, the logical database location (never an absolute filesystem path), loopback port, and that desktop and hosted clients share one database. An off-by-default hosted toggle and exact Tailnet/MagicDNS hostname input use staged edits with an explicit Apply button; enabling without a hostname yields inline `role=alert` guidance; applying/restarting disables controls with `aria-busy` pending status and blocks repeat activation; success updates the displayed config and served URLs without reload; failure preserves drafts with a retryable inline alert. Copyable `tailscale serve` command and served URL guidance come from `tailscaleServeCommand`/`servedUrls` with `role=status`/`role=alert` copy feedback. Full-admin token controls are masked by default with accessible reveal/hide, copy, and an inline two-step rotation confirmation (not `window.confirm`); rotation is awaited/single-flight, preserves safe state on failure, updates the token only from the returned native config, and never logs or persists the token. An independent Launch Junban at login toggle loads with a layout-stable skeleton, awaits actual returned OS state, retains previous state with a retryable alert on failure, and explains login starts hidden in the tray while explicit Quit stops it. The `initialFocus="server-connection"` handoff focuses the hosted-access toggle after the lazy modal trap settles.

Recorded local evidence (Node 24.13.1, pnpm 10.29.1, Linux x86_64):

- `tests/ui/settings/DataTab.test.tsx` — 63/63 passed, including packaged vs browser/dev routing, initial focus, hosted enable validation, pending/single-flight/success/failure, exact command/URL copy, clipboard failure, token mask/reveal/copy/rotation confirm/success/failure, autostart loading/success/failure, no secret persistence/logging, and accessible roles/names.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check` — passed.
- `pnpm build` — production Vite build and theme CSS verification passed.

Real packaged Tailnet dogfood, cross-platform accessibility review with axe/keyboard/target-size, and sequential specialist review remain pending.

### Hosted-access Settings review remediation — UDS-UI-001 through UDS-UI-004

Closed verified frontend/accessibility review findings on the Hosted Web Access Settings section without reopening unrelated design or refactoring broadly. `src/ui/desktop-runtime-config.ts` splits autostart mutation from status read (`mutatePackagedDesktopAutostartEnabled` returns void; `getPackagedDesktopAutostartEnabled` remains the distinct status read). `src/ui/views/settings/HostedWebAccessSection.tsx` now: imports and uses `retryPackagedDesktopRuntimeConfig()` to reconcile authority before making any claim on hosted apply or token rotation failure; enters recovering/unknown states rather than re-running mutations; compares recovered tokens to pre-action tokens to truthfully report rotated vs unchanged; replaces the inline `alertdialog` with `role=group` disclosure semantics with deliberate focus management (Confirm on open, Rotate on cancel/dismiss, pending status during rotation, action on settlement); gates copyable Tailscale command and served URL CTA behind `hostedAccess` with clear inactive messaging; splits autostart mutation and verification with unknown state on verification failure and status-only retry; adds `motion-reduce:animate-none` to spinners/pulses; and fixes 320px overflow with `min-w-0`/`break-all`/`overflow-x-auto` on database and code rows.

Recorded local evidence (Node 22, pnpm 10.29.1, Linux x86_64):

- `tests/ui/settings/DataTab.test.tsx` — 80/80 passed, including hosted apply recovery (post-write applied, recovery failure/unknown), token rotation recovery (post-write rotated, recovery failure/unknown, pre-write unchanged), focus assertions (Confirm on open, Rotate on cancel, Rotate on dismiss), alertdialog→group semantics, autostart mutation/verification split (rejection+reconcile, verification failure→unknown, status-only retry, no repeated mutation), and hostedAccess-off Tailscale gating.
- `tests/ui/desktop-runtime-config.test.ts` — 6/6 passed, including the split autostart mutation/status-read helper.
- Full UI project (`pnpm exec vitest run --project ui`) — 165 files / 1,728 tests passed.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check` — passed.
- `pnpm build` — production Vite build and theme CSS verification passed.
- Full `pnpm test` pre-existing environment failures (68 files, ~897 tests with `window is not defined`) are unchanged from baseline `76be4a3` and unrelated to this remediation; the scoped UI, desktop-runtime-config, and helpers tests all pass.

### UDS-UI-001 focused follow-up — hostname canonicalization and token unknown-state recovery

Closed two verified remaining gaps on UDS-UI-001 without broadening scope. `parseHostnames` now canonicalizes parsed drafts (lowercase/trim, deduplicate, deterministic lexical sort) to match native BTreeSet normalization, so an applied request with unsorted or duplicate hostnames recovers sorted/deduped and is recognized as live rather than falsely reported unapplied; native strict validation remains the authority. On token-rotation unknown, the token is immediately masked, reveal and copy are disabled, no token appears in alert/status, and a keyboard-reachable `Recover token status` action calls only `retryPackagedDesktopRuntimeConfig()` (never rotate), is generation/unmount-fenced, updates authority from the response, and truthfully reports recovered-rotated vs confirmed-unchanged by comparing to the pre-action token retained only in memory; focus is preserved through unknown → recovery → settlement.

Recorded local evidence (Node 22, pnpm 10.29.1, Linux x86_64):

- `tests/ui/settings/DataTab.test.tsx` — 85/85 passed, including unsorted/duplicate draft recognized as live, revealed-token masking with reveal/copy disabled, status-only recovery (retry not rotate), changed-token success, same-token confirmed-not-applied, and recovery-failure-remains-unknown.
- `tests/ui/desktop-runtime-config.test.ts` — 6/6 passed.
- Full UI project (`pnpm exec vitest run --project ui`) — 165 files / 1,739 tests passed.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check` — passed.
- `pnpm build` — production Vite build and theme CSS verification passed.

### UDS-UI-001 R1/R2 focused subfinding remediation

Closed two verified remaining focused subfindings on UDS-UI-001 without broadening scope. R1: token unknown-state status recovery now stores the pre-rotation token in a `preActionTokenRef` at the start of each explicit rotation (`handleRotateConfirm`), preserving it across ambiguous failure/unknown/status-only retry. `handleRecoverTokenStatus` compares the recovered token against this retained ref rather than the current shared `authority.apiToken`, because `HostedAccessForm` can update the parent authority (and therefore `authority.apiToken`) while token status remains unknown. The ref is cleared only after settled dismissal (`handleRotationDismiss`) or replaced by a new explicit rotation, and recovery remains fail-closed unknown when the retained token is unavailable. R2: client hostname canonicalization detects and rejects non-ASCII hostname tokens before any normalization or dispatch. `parseHostnames` uses ASCII-only A-Z lowercasing (`asciiToLower`, matching Rust `to_ascii_lowercase`) instead of Unicode `toLowerCase`, so characters like the Kelvin sign (U+212A) are never folded to ASCII `k`. Non-ASCII tokens are surfaced with inline `role=alert` guidance and Apply is disabled, preventing dispatch of values native would reject. Native strict validation remains the final authority for all other grammar.

Recorded local evidence (Node 22, pnpm 10.29.1, Linux x86_64):

- `tests/ui/settings/DataTab.test.tsx` — 87/87 passed, including the new R1 test (rotation enters unknown, intervening hosted-access authority update contains the new token, `Recover token status` still recognizes new vs original and never offers duplicate rotation) and the new R2 test (Kelvin sign `\u212A.example.ts.net` rejected before normalization, inline `role=alert` shown, Apply disabled, no dispatch). Existing ASCII case/dedupe parity tests remain passing.
- Full UI project (`pnpm exec vitest run --project ui`) — 165 files / 1,741 tests passed.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check` — passed.
- `pnpm build` — production Vite build and theme CSS verification passed.

### Packaged sql.js-to-Drizzle journal handoff repair — 2026-07-25

The real unified-runtime fixture proved that authority publication and schema migration were not yet joined across drivers. The retained historical image correctly carried all application tables and the complete `__junban_web_migrations` prefix, but the published better-sqlite3 process saw no `__drizzle_migrations`, retried `0000_cool_spencer_smythe`, and failed at `table app_settings already exists`. `runMigrations()` now treats the staged SQL files and `meta/_journal.json` as the only cross-driver migration authority. It validates the exact web-journal schema, timestamps, unique known IDs, and original-order non-empty contiguous prefix before mutation; requires the ordinary on-disk backup; transactionally creates Drizzle's standard journal with bound exact hashes/`folderMillis`; and applies only the suffix. Handoff injection proves rollback leaves the original database bytes unchanged, and an idempotent rerun neither hands off nor rotates another backup. The retained legacy source and cutover backup remain untouched because migration still runs only after server-generation publication.

The acceptance harness then reached its next assertion: canonical backup checksums and every inventory key/value matched, while JSON object insertion order differed between the fixture result and parsed HTTP artifact. Its flat-record equality now sorts keys before exact shape/value comparison and retains the canonical checksum assertion; focused coverage proves reordered equality and rejects value or key-set divergence.

Recorded local evidence (Node 22.22.0/module ABI 127, pnpm 10.29.1, Linux x86_64):

- `tests/db/migrations.test.ts` plus `tests/db/migrate-web.test.ts` — 2 files / 44 tests passed, including full and partial web prefixes, exact hash/timestamp rows, unknown/gapped/out-of-order/duplicate/missing/malformed rejection, backup ordering, injected rollback with exact original bytes, idempotence, and native/empty controls.
- Focused migration/storage-authority/harness selection — 4 files / 64 tests passed.
- `pnpm test:packaged-runtime` — 8 files / 70 tests passed.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, and `pnpm db:check` — passed.
- `pnpm build`, `pnpm build:desktop-server`, `pnpm prepare:tauri-desktop-server --target x86_64-unknown-linux-gnu`, and `pnpm verify:tauri-sidecar` — passed with the rebuilt and prepared Node 22.22.0/ABI 127 artifact.
- `pnpm test:desktop-server` — passed the staged target-native smoke.
- `pnpm test:unified-desktop-runtime` — passed the real sql.js fixture cutover, exact complete-backup parity, API mutation, abrupt child loss, DB/WAL/SHM archival, explicit rollback, restored relaunch, hosted-client/token behavior, and listener/owner closure checks.

### Journal-handoff database review remediation — JH-DB-001 through JH-DB-003

Closed the three verified findings against `38d9314`. Migration resources now become one strict, bounded, immutable snapshot before database authority is inspected. Both journal tables and all rows are validated as canonical prefixes; empty native leftovers recover only from valid web authority after backup; valid native prefixes may extend older web prefixes. The post-backup `BEGIN IMMEDIATE` re-read is the sole database authority for handoff and suffix selection. Bound journal inserts and exact Drizzle-compatible SHA-256/statement splitting use the same snapshot, and production no longer calls the filesystem-reading Drizzle migrator. Source legacy/cutover backups, restore/owner locks, integrity/FK gates, diagnostics, and rollback guidance remain unchanged.

Recorded local evidence (Node 22.22.0/module ABI 127, pnpm 10.29.1, Linux x86_64):

- Focused migration tests — 2 files / 55 tests passed, including empty-leftover recovery after backup, exact healthy/mixed prefixes, malformed/fabricated/gapped/future/conflicting rejection, transaction-local interleaving rejection, immutable-source replacement, exact inventory rejection, rollback, idempotence, and empty/healthy native controls.
- `pnpm test:packaged-runtime` — 8 files / 70 tests passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm docs:check`, and `pnpm db:check` — passed.
- `pnpm build` — production TypeScript/Vite build and theme CSS verification passed.
- Rebuilt `.desktop-server/x86_64-unknown-linux-gnu`, prepared and verified Tauri resources, and passed `pnpm test:desktop-server` with Node 22.22.0/ABI 127.
- `pnpm test:unified-desktop-runtime` — passed the complete real sql.js cutover, backup parity, API mutation, abrupt-loss archive, explicit rollback/relaunch, hosted-client/token, and listener/owner-closure harness.
