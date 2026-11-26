# Security

Security implementation lands with the phases that introduce each surface. This document states the standing posture so later work stays aligned.

## Standing rules

- All shipped backend, domain, storage, server, CLI, MCP, AI orchestration, reminder, backup, and plugin-host runtime code is Rust.
- Node.js is frontend development and build tooling only. Releases must not require or launch Node.
- SQLite is the only live database. Markdown is import/export, not a second live backend.
- Plugins are capability-limited portable packages. Unrestricted in-process native plugin APIs are out of scope.
- Optional AI, voice, and plugin subsystems must not inflate default startup or idle memory when unused.

## Hosted server

The hosted Rust server implements:

- `127.0.0.1:4219` as the default bind, with explicit bind override;
- exact raw `Host` allowlisting on every request; `Forwarded` and `X-Forwarded-Host` are ignored;
- unauthenticated health (includes non-secret `instance_id` for runtime matching), unauthenticated recovery status for the recovery UI, and static shell/assets; every other `/api/v1` request requires a bearer, including fetch-parsed SSE;
- a persistent random bearer token in the private profile's operator-readable `access-token` file; rotation first durably records one private recovery receipt, and the immediately previous token is accepted only for an exact retry of `POST /api/v1/auth/rotate` with that receipt's operation ID; tokens are never placed in runtime metadata or logs;
- private hashed automation credentials in `automation-credentials.json` (at most 32 entries). Each credential stores id, label, created-at, optional expiry, exact sorted scopes (`read`, `write`, `data` — none implies another), and a SHA-256 digest of the full presented bearer compared with `subtle` constant-time equality. The bearer format is `jba_<uuid>_<64-hex>`; raw secrets are never stored. Startup fails closed on malformed authority. Create/list/revoke are operator-only; create is client-secret-generated and hash-only on the server;
- route authorization resolves an immutable principal (operator or automation id/scopes) after Host/origin checks and before body limits or maintenance admission. Unknown API routes default operator-only. Restore, recovery mutation, hostname policy, operator-token rotation, credential administration, diagnostics clear/read, and reminder delivery lease/claim/settle/owner-lost remain operator-only;
- a process-wide window for classifying authentication failures: the first eight invalid attempts within 30 seconds return `401`; additional invalid attempts return `429`. Every protected request still undergoes authentication. This bounds the rejection history, not authentication work, and does not lock out valid credentials;
- authenticated bearer holders are untrusted for availability: concurrent SSE connections are hard-capped at 64 per process with a retryable `503 sse_connection_limit` overflow, and SSE forwarders cancel on client disconnect and graceful shutdown so open streams cannot pin the process;
- rejection of unsafe browser mutations when an optional `Origin` does not exactly match the raw Host, while clients with no Origin remain usable;
- a 512 KiB JSON body limit with JSON errors, independent 4 MiB receipt-material and 512 KiB event limits, global CSP/frame/content-type/referrer headers, and generated request IDs returned in `x-request-id` and error envelopes;
- explicit `/api` fallback routes before the static SPA fallback, so unknown API paths never return HTML;
- startup rejection when the static web directory and private profile directory overlap, preventing accidental token/database serving;
- bounded task cascades/bulk actions, event catch-up pages, retained event history, undo receipts, and WAL checkpoint work so an authenticated client cannot request unbounded transaction or stream material;
- durable atomic replacement of the persisted Host policy and one process-wide staged-artifact permit: while a backup download, restore upload/cutover, or task export is active, another staged operation fails with `409 staged_artifact_conflict` before creating a temporary file.

Static assets remain public because URL fragments are not sent to the server. The browser accepts only one nonempty, correctly decoded `#access_token=<value>` fragment, moves it to `sessionStorage`, and immediately removes the fragment. Any fragment shape outside that exact form is discarded; `access_token` query parameters are removed without being used, while unrelated query parameters remain. Query-string tokens and native `EventSource` are not supported.

Junban never invokes, installs, or configures Tailscale. Setup guidance may be displayed only. Restore/maintenance barriers arrive with backup/restore.

## Profile files and secrets

The profile directory is owner-only (`0700`) and its database, lock, access token, token-rotation receipt, automation credentials, AI provider/speech secrets (`ai-secrets.json`), persisted Host policy, and runtime metadata files are owner-only (`0600`) on Unix. Default profiles use the per-user application-data location for the host OS (`$XDG_DATA_HOME/junban` or `$HOME/.local/share/junban` on Linux/BSD, `$HOME/Library/Application Support/Junban` on macOS, `%LOCALAPPDATA%/Junban` on Windows), falling back to `./data` only when required environment data is missing. Existing custom output parents are never chmodded or assigned a new ACL. A newly created CLI token file receives a protected Windows DACL containing one full-access ACE for the file owner before secret bytes are written; failure removes the empty file and stops before server registration. Windows atomic private-file replacement applies the same protected owner-only DACL to its new file and uses `MoveFileExW` with write-through and conditional replacement; in-memory credential authority changes only after that call succeeds. CLI exports, complete backups, token-rotation reservations, and other private artifacts use the same owner-only temporary-file and atomic publication boundary. Unix replacement remains file fsync, atomic rename or no-replace publication, then parent-directory fsync. Runtime metadata contains only the bound address and process ID and is removed on graceful shutdown (Ctrl-C everywhere; SIGTERM on Unix as well).

The Windows implementation follows the official [`GetSecurityInfo`](https://learn.microsoft.com/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo), [`SetSecurityInfo`](https://learn.microsoft.com/windows/win32/api/aclapi/nf-aclapi-setsecurityinfo), and [`MoveFileExW`](https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-movefileexw) contracts. `PROTECTED_DACL_SECURITY_INFORMATION` prevents inherited ACEs on the newly opened file, and `MOVEFILE_WRITE_THROUGH` requires the move to be flushed before success is reported.

- Provider API keys and speech credentials are secrets in `ai-secrets.json` only. Settings and APIs expose credential **ids** and presence flags — never secret bytes. Complete SQLite backups do not include that file; restore clears AI enablement and credential bindings and does not read or write `ai-secrets.json`.
- Confirmed provider/context/credential preflight completes before a daily or history-rewrite transaction; exact terminal action replay is provider-free.
- Daily briefing and edit/retry/regenerate routes are operator-only. Strict bodies, deterministic action identities, 30-day removed-run tombstones, and one transaction per suffix rewrite prevent stale operation receipts from reviving deleted AI authority.
- Daily provider prompts are ephemeral server-owned user messages that request the read-only `plan_my_day` tool first, include the exact date and confirmed default energy when configured, and prohibit schedule apply. They are not persisted and contain no profile/session/operation identifier or credential; custom instructions remain system messages.
- AI tool mutations require an approval bound to canonical tool name and arguments; trusted tool result envelopes omit receipts, tokens, and raw upstream bodies. Chat SSE exposes versioned local envelopes only.
- Built-in chat provider base URLs are fixed official HTTPS origins (or loopback for Ollama/LM Studio). Custom bases allow HTTPS anywhere or loopback HTTP and reject userinfo, query, and fragment material.
- Browser-local voice downloads use pinned HTTPS manifest entries with SHA-256 admission; workers and support assets are same-origin. Cloud speech audio leaves the host only through authenticated server speech routes when cloud speech is enabled.
- Diagnostics and error logs must redact secrets and sensitive URLs.
- Scoped automation credentials are private-file-backed and non-admin; the same-user local threat boundary is honest: filesystem access to the operator token remains full administrator authority.

Operator-facing AI/voice configuration and egress expectations: [`ai-and-voice.md`](ai-and-voice.md).

## Plugin sandbox and control plane

The optional adjacent `junban-plugin-host` is the only crate linked to Wasmtime. The parent `PluginRuntimeSupervisor` discovers only the exact sibling binary, authenticates the private protocol/product version, owns one bounded child for at most 16 selected plugins, and kill/reaps it on compile/load deadline, transport failure, restore, or shutdown. Every load, invocation, callback, effect, render, and action is fenced by exact package generation, activation epoch, host session, invocation/callback identity, kind, and body hash. The plugin event worker starts lazily only for a non-dormant graph; an empty/default profile starts no child, worker, Engine, or Wasmtime compilation pool.

Before compilation, the child revalidates actual imports against the exact runtime profile and canonical grants and builds a deny-by-default linker. TypeScript receives no WASI. Rust receives only `wasi:io/error`, `wasi:io/streams`, `wasi:cli/environment`, `wasi:cli/exit`, and `wasi:cli/stderr` at exact version 0.2.6, linked individually with empty environment/arguments, closed input, no stdout, and bounded sink stderr. Ambient WASI network, filesystem/preopens, random, clocks, processes, inherited stdio/environment, HTTP, and broad linker helpers are absent. Wasmtime 36.0.23 compilation is parallel only through one lazily constructed Rayon pool bounded to two workers with 1-MiB stacks.

Each plugin has a limited retained Store/instance. Calls reset finite profile-specific fuel and an epoch deadline. Watchdogs own the frozen 1-second command/lifecycle/UI deadline or 250-millisecond event/render/validation/resync deadline; the parent owns the exact 30-second synchronous compile/load deadline and kills/reaps the whole child on expiry. Trap, fuel, interruption, limit failure, invalid/oversized output, cancellation, and abort destroy the failed Store before terminal acknowledgement and permit only a clean re-instantiation. Memory, tables/instances, stack, host resources, IPC/callback copies, output, stderr, and guest logs are bounded. Stable errors never return Wasmtime trap strings, guest stderr, callback bodies, package bytes, credentials, or private paths.

Server callback adapters, not the guest or child, are the product capability authority. They recheck current lifecycle fences and grants before bounded task/project/tag queries, validated AppService effects, isolated KV/settings, logs, pinned public-IPv4 HTTPS, clock, and service calls. Plugins never receive SQLite, profile paths, bearer tokens, signing material, or arbitrary application mutation bytes. The server exposes only operator-authorized package/trust/policy/grant/setting/lifecycle/registry/contribution routes; automation bearers are rejected even with every scope. The bundled registry and references are verified from public keys and exact content-addressed bytes. The browser renders bounded declarative trees and never executes plugin React, HTML, or JavaScript.

Restore drains and reaps the runtime, disables restored plugins, advances activation fences, requires package re-verification and event resync, and never replays pre-restore hooks. Uninstall commits authority deletion before removing only unreferenced package/cache objects. Complete backups exclude package/cache files and signing material. Operational and author guidance: [`plugins.md`](plugins.md).

Signing proves artifact integrity, not safety. `junban-plugin-artifact` accepts private seed bytes only from an owner-private file, rejects Git checkouts, `target`, evidence output, and common package-cache paths, and rejects symlinks, multiple hard links, or permissive Unix metadata. Ceremony policy additionally keeps keys outside profiles, all build roots, logs, CI, and release output. Signing intentionally fails closed on Windows because the tool has no reviewed owner-only DACL verifier. Public verification, component/reference builds, and the isolated Windows product runtime remain supported; the signing-host restriction does not reduce cross-platform runtime support.

## TypeScript plugin authoring audit disposition

The standalone TypeScript SDK consumer and the `import-typescript` reference each pin `@bytecodealliance/componentize-js@0.22.0 → @bytecodealliance/weval@0.4.1 → decompress@4.2.1`. Both package-local `npm audit --audit-level=high` checks fail, including critical advisories against `decompress`. A successful root `pnpm audit` does not cover either lockfile.

The exposure is bounded to an author/build host: all versions and the package-local npm lock are exact, the authoritative invocation disables AOT (`--disable all` and `enableAot:false`), and the build consumes no untrusted archive. Node and this dependency graph are absent from Junban inspection, installation, server, host, and plugin runtime. Reassess and remove or replace the disposition before enabling AOT, accepting any untrusted archive/build input, changing Node/npm/JCO/ComponentizeJS/weval/decompress versions or invocation paths, or when the advisory or an applicable patched dependency changes. The repository's mandatory root `pnpm audit --audit-level high` gate is unchanged and must not be suppressed, filtered, or weakened by this disposition.

## Supply chain

- Pin GitHub Actions to full commit SHAs.
- Dependabot groups routine patch/minor Cargo, npm, and GitHub Actions updates. Major upgrades require an explicit migration decision instead of automatic churn.
- `cargo-audit` and `cargo-deny` are mandatory CI checks. CI installs exact pinned tool versions from checksum-verified prebuilt binaries before running the checked `deny.toml` policy.
- Frontend production dependencies stay limited to browser UI libraries.

## Reporting

See [`../SECURITY.md`](../SECURITY.md).
