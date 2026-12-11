# Security

These are the trust boundaries for the hosted server, desktop and optional subsystems.

## Standing rules

- All shipped backend, domain, storage, server, CLI, MCP, AI orchestration, reminder, backup, and plugin-host runtime code is Rust.
- Node is for development, verification and optional TypeScript plugin builds. Releases must not require or launch Node.
- SQLite is the only live database. Markdown is import/export, not a second live backend.
- Plugins are capability-limited portable packages. Unrestricted in-process native plugin APIs are out of scope.
- Optional AI, voice, and plugin subsystems must not inflate default startup or idle memory when unused.

## Hosted server

The hosted Rust server implements:

- `127.0.0.1:4219` as the default bind, with explicit bind override;
- exact raw `Host` allowlisting on every request; `Forwarded` and `X-Forwarded-Host` are ignored;
- unauthenticated health, recovery status for the recovery UI, and static shell/assets; every other `/api/v1` request requires a bearer, including fetch-parsed SSE. The public health `instance_id` identifies a process but does not authenticate it. Auto-discovered CLI/MCP connections verify a per-start TLS key against the pin in the private profile before transmitting credentials;
- a persistent random bearer token in the private profile's operator-readable `access-token` file; rotation first durably records one private recovery receipt, and the immediately previous token is accepted only for an exact retry of `POST /api/v1/auth/rotate` with that receipt's operation ID; tokens are never placed in runtime metadata or logs;
- the private `automation-credentials.json` registry stores metadata and SHA-256 digests, not raw credentials. The issuing CLI writes the raw bearer to a new private file chosen by the operator. There are at most 32 live credentials with independent `read`, `write` and `data` scopes. Malformed authority fails closed. Revoked IDs cannot be reused; the 65,536 lifetime-ID limit rejects new registrations rather than evicting revocations;
- authorization distinguishes the durable operator bearer, the native desktop session and scoped automation. It runs after Host/origin checks and before reading the body or admitting maintenance work. Unknown API routes default to operator-only. Native desktop can perform normal operator actions such as restore, but raw token rotation and credential administration require durable operator authority. Automation cannot restore, change hostnames, administer credentials, read diagnostics, read or switch off automatic backups, or control reminder delivery leases. The automatic backup setting is deliberately absent from the general settings update, which assistants with write access can use;
- every presented bearer is hashed with SHA-256 before it is compared. Live operator, desktop and automation credentials, and the previous operator token accepted only to replay an exact rotation, are compared in constant time, so response timing reveals neither a matching prefix nor a token's length;
- `junban-mcp` offers no tool that changes the workspace unless its host passes `--allow-writes`, whatever the credential allows. An assistant acts on the text it reads, so by default that text finds nothing that can change data. With writes on, a client that can show an MCP elicitation form asks the person before each delete and every undo, showing the whole request. Other clients, including URL-only ones, cannot ask, and the call runs on the assistant's request. See [`mcp.md`](mcp.md#let-the-assistant-make-changes);
- a process-wide window for authentication failures: the first eight invalid attempts within 30 seconds return `401`; additional invalid attempts return `429`. Every protected request still undergoes authentication, so the limit never locks out a valid credential while someone else sends bad ones. Tokens are long random values, so the limit is not what stops guessing. It bounds what a flood of invalid attempts costs: once it is reached, each further attempt gets a `429` and no entry of its own. Diagnostics keep one running count of them instead;
- operator diagnostics keep refused requests (wrong Host or Origin, failed authentication, missing authority) in their own 100-entry ring. A flood of them cannot push out the up to 1,000 entries the server recorded about its own work;
- workspace and reminder SSE streams are bound to the admitted Host and credential that opened them. Removing a host, revocation, operator-token rotation (for operator streams), expiry, disconnect or shutdown stops delivery, including queued events. The shared 64-stream limit returns retryable `503 sse_connection_limit` when full;
- rejection of unsafe browser mutations when an optional `Origin` does not exactly match the raw Host, while clients with no Origin remain usable;
- a 512 KiB JSON body limit with JSON errors, independent 4 MiB receipt-material and 512 KiB event limits, global CSP/frame/content-type/referrer headers, and generated request IDs returned in `x-request-id` and error envelopes;
- explicit `/api` fallback routes before the static SPA fallback, so unknown API paths never return HTML;
- a limit of 128 admitted connections per listener, a 10-second HTTP header deadline and a 10-second no-progress deadline on finite request bodies and blocked response writes. A quiet SSE stream is not an incomplete upload;
- static assets are opened beneath the configured web root, including the SPA index. The server rejects overlapping web/profile directories and does not serve linked files outside the asset root;
- bounded task cascades/bulk actions, event catch-up pages, retained event history, undo receipts, and WAL checkpoint work so an authenticated client cannot request unbounded transaction or stream material;
- durable atomic replacement of the Host policy. Only one disk-staged transfer (backup, backup check, restore, task export or plugin package staging) runs at a time; another receives `409 staged_artifact_conflict` before creating a temporary file. The one exception is the daily automatic backup: a transfer you start waits for it to finish rather than failing, and an automatic backup never starts while a transfer or restore holds the slot.

Static assets remain public because URL fragments are not sent to the server. The browser accepts only one nonempty, correctly decoded `#access_token=<value>` fragment, moves it to `sessionStorage`, and immediately removes the fragment. Any fragment shape outside that exact form is discarded; `access_token` query parameters are removed without being used, while unrelated query parameters remain. Query-string tokens and native `EventSource` are not supported.

Hosted tabs and the desktop workspace use the same authenticated event endpoint. One tab per origin can hold a Web Lock and follow workspace changes, reminder wakes and authorized plugin invalidations in one response. Other tabs, and browsers without Web Locks, read finite catch-up pages with their own bearers. Closing the live reader lets another tab take over. No tab receives credentials or event data from another: each advances its own workspace revision only after applying it, and compares reminder and plugin counters within the server process that issued them. This leaves HTTP/1 connections available for saves and chat cancellation.

Junban never invokes, installs, or configures Tailscale. Restore retains exclusive admission through cutover even if the initiating client disconnects; health, recovery status and authenticated maintenance status remain readable.

Hosted Settings lists startup CLI hosts separately from persisted custom hostnames. The former are read-only, including port-bearing loopback addresses. Add or remove only plain custom hostnames in the editable list; removing one does not revoke a host supplied at startup.

## Desktop and hosted access

The desktop launch bearer lasts one owner session, is restricted to its exact loopback address and stays in renderer memory. It is not the operator token. Only the owned main window can ask native code to copy or rotate the operator token; the **native window** does not receive its raw value. Copy puts it on the system clipboard. The hosted operator browser is different: rotation returns the new token to that browser. Use a scoped credential rather than sharing full operator access with an assistant.

Granting microphone access in the operating system does not enable AI or voice. Only an explicit interaction in the owned main document can request the desktop microphone; the hosted and capture documents do not inherit that permission. External links open outside the workspace rather than giving another origin desktop access.

## Profile files and secrets

The managed profile is owner-only (`0700` on Unix); its database, security files and runtime metadata are private (`0600` on Unix). Windows protects the managed profile directory and its children. Choosing an output file does not secure an existing parent directory. See [Find your data](setup.md#find-your-data-upgrade-or-uninstall) for default locations. [Automatic daily backups](backup-restore.md#automatic-daily-backups) are private files in the profile's `automatic-backups/` folder, published atomically like other backups. They keep deleted task content until the backup holding it is rotated out (after 7 newer backups, one per day Junban runs) or deleted with **Delete automatic backups…**, and turning the setting off does not delete them; anyone who can read the profile can read them. The delete action, like the other automatic backup routes, is operator-only.

A new Windows private file denies sharing until its owner-only DACL is installed, before writing secret bytes. Atomic replacement uses `MoveFileExW` with write-through and conditional replacement. Unix publication syncs the file, atomically replaces or publishes without overwriting, and syncs the parent directory. A failure before publication differs from failure to confirm directory durability **after** publication: in the latter case the destination has changed. Keep the file rather than assuming old bytes survived. These rules cover exports, backups and credential delivery.

Private `runtime.json` contains the format version, bound address, PID, instance ID and owner key pin—not a bearer or private key. It is removed on graceful shutdown (Ctrl-C everywhere; SIGTERM on Unix as well).

The Windows implementation follows the official [`GetSecurityInfo`](https://learn.microsoft.com/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo), [`SetSecurityInfo`](https://learn.microsoft.com/windows/win32/api/aclapi/nf-aclapi-setsecurityinfo), and [`MoveFileExW`](https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-movefileexw) contracts. `PROTECTED_DACL_SECURITY_INFORMATION` prevents inherited ACEs on the newly opened file, and `MOVEFILE_WRITE_THROUGH` requires the move to be flushed before success is reported.

- Provider API keys and speech credentials are secrets in `ai-secrets.json` only. Settings and APIs expose credential **ids** and presence flags — never secret bytes. Complete SQLite backups do not include that file; restore clears AI enablement and credential bindings and does not read or write `ai-secrets.json`.
- Confirmed provider/context/credential preflight completes before a daily or history-rewrite transaction; exact terminal action replay is provider-free.
- Daily briefing and edit/retry/regenerate routes are operator-only. Strict bodies, deterministic action identities, 30-day removed-run tombstones, and one transaction per suffix rewrite prevent stale operation receipts from reviving deleted AI authority.
- Daily provider prompts are ephemeral server-owned user messages that request the read-only `plan_my_day` tool first, include the exact date and confirmed default energy when configured, and prohibit schedule apply. They are not persisted and contain no profile/session/operation identifier or credential; custom instructions remain system messages.
- AI tool mutations require an approval bound to canonical tool name and arguments; trusted tool result envelopes omit receipts, tokens, and raw upstream bodies. Chat SSE exposes versioned local envelopes only.
- Built-in chat provider base URLs are fixed official HTTPS origins (or loopback for Ollama/LM Studio). Custom bases allow HTTPS anywhere or loopback HTTP and reject userinfo, query, and fragment material. A stored key stays bound to the provider and base URL it was entered for: changing either is refused with `422` until that key is deleted, so a key is never sent to a different host.
- Browser-local voice downloads use pinned HTTPS manifest entries with SHA-256 admission; workers and support assets are same-origin. Kokoro reads its voice style directly from verified storage and uses a bundled BSD-licensed English dictionary. Piper and the former Kokoro wrapper were removed because both included GPL-licensed eSpeak NG. No remote pronunciation service replaces them. See `public/licenses/sources.json` for pinned inputs. Cloud speech audio leaves the host only through authenticated server speech routes when cloud speech is enabled.
- Diagnostics and error logs must redact secrets and sensitive URLs.
- Scoped automation credentials are private-file-backed and non-admin; the same-user local threat boundary is honest: filesystem access to the operator token remains full administrator authority.

Operator-facing AI/voice configuration and egress expectations: [`ai-and-voice.md`](ai-and-voice.md).

## Plugin sandbox and control plane

The optional adjacent `junban-plugin-host` is the only crate linked to Wasmtime. The parent `PluginRuntimeSupervisor` discovers only the exact sibling binary, authenticates the private protocol/product version, owns one bounded child for at most 16 selected plugins, and kill/reaps it on compile/load deadline, transport failure, restore, or shutdown. Every load, invocation, callback, effect, render, and action is fenced by exact package generation, activation epoch, host session, invocation/callback identity, kind, and body hash. The plugin event worker starts lazily only for a non-dormant graph; an empty/default profile starts no child, worker, Engine, or Wasmtime compilation pool.

Before compilation, the child revalidates actual imports against the exact runtime profile and canonical grants and builds a deny-by-default linker. TypeScript receives no WASI. Rust receives only `wasi:io/error`, `wasi:io/streams`, `wasi:cli/environment`, `wasi:cli/exit`, and `wasi:cli/stderr` at exact version 0.2.6, linked individually with empty environment/arguments, closed input, no stdout, and bounded sink stderr. Ambient WASI network, filesystem/preopens, random, clocks, processes, inherited stdio/environment, HTTP, and broad linker helpers are absent. Wasmtime 36.0.24 compilation is parallel only through one lazily constructed Rayon pool bounded to two workers with 1-MiB stacks.

Each plugin has a limited retained Store/instance. Calls reset finite profile-specific fuel and an epoch deadline. Watchdogs own the frozen 1-second command/lifecycle/UI deadline or 250-millisecond event/render/validation/resync deadline; the parent owns the exact 30-second synchronous compile/load deadline and kills/reaps the whole child on expiry. Trap, fuel, interruption, limit failure, invalid/oversized output, cancellation, and abort destroy the failed Store before terminal acknowledgement and permit only a clean re-instantiation. Memory, tables/instances, stack, host resources, IPC/callback copies, output, stderr, and guest logs are bounded. Stable errors never return Wasmtime trap strings, guest stderr, callback bodies, package bytes, credentials, or private paths.

Server callback adapters, not the guest or child, are the product capability authority. They recheck current lifecycle fences and grants before bounded task/project/tag queries, validated application-service effects, isolated KV/settings, logs, pinned public-IPv4 HTTPS, clock, and service calls. Plugins never receive SQLite, profile paths, bearer tokens, signing material, or arbitrary application mutation bytes. The server exposes only operator-authorized package/trust/policy/grant/setting/lifecycle/registry/contribution routes; automation bearers are rejected even with every scope. The bundled registry and references are verified from public keys and exact content-addressed bytes. The browser renders bounded declarative trees and never executes plugin React, HTML, or JavaScript.

Restore drains and reaps the runtime, disables restored plugins, advances activation fences, requires package re-verification and event resync, and never replays pre-restore hooks. Uninstall commits authority deletion before removing only unreferenced package/cache objects. Complete backups exclude package/cache files and signing material. Operational and author guidance: [`plugins.md`](plugins.md).

Signing proves artifact integrity, not safety. `junban-plugin-artifact` accepts private seed bytes only from an owner-private file, rejects Git checkouts, `target`, evidence output, and common package-cache paths, and rejects symlinks, multiple hard links, or permissive Unix metadata. Ceremony policy additionally keeps keys outside profiles, all build roots, logs, CI, and release output. Signing intentionally fails closed on Windows because the tool has no reviewed owner-only DACL verifier. Public verification, component/reference builds, and the isolated Windows product runtime remain supported; the signing-host restriction does not reduce cross-platform runtime support.

For the built-in catalog, only the release owner holds the registry-root and publisher seeds. They are backed up together under a strong passphrase in an encrypted offline archive; possession of both the archive and passphrase compromises both keys. Use a trusted owner-controlled signing host with encrypted or disabled swap, no memory snapshots or terminal recording, and a fresh private temporary directory. Keep the passphrase in a password manager and two independent copies of the encrypted archive, with at least one offline. Never give CI, support, or an assistant the archive, passphrase or seeds. Keep only public artifacts and non-secret verification evidence in Junban. If custody is lost or suspect, stop signing, notify users, and review a new rotation; never disable signature checks. See [operator procedure](rust-rewrite/evidence/phase-7-wave-5-protocol.md#current-maintainer-procedure).

## TypeScript plugin build tools

Use the current package-local `package-lock.json` and run `npm audit` for each TypeScript build. The SDK consumer and signed import reference use a pinned `@bytecodealliance/weval` 0.5.1 with `tar` 8.0.3; neither lock installs `decompress`. These packages run on the build host, not when Junban inspects, installs or runs a plugin.

The retained components were built with [the original locks](https://github.com/Artificial-Source/Junban/tree/b19608248ac82334f470f114e44ccb2ed490234c): SHA-256 `12a5185df8d2d60bbc5508645feb3bf6f0c09bd0b212a64efbe4b5c03ebf1a55` (SDK) and `2f18437728947a6069517ec61492a5587bcb6b82ca6d62c704fa3a4cab13ddcc` (import reference). Those locks pulled `decompress@4.2.1` through weval 0.4.1, including the [critical archive extraction advisory](https://github.com/advisories/GHSA-mp2f-45pm-3cg9). Do not install them to build new plugins. The current build checks compare the WIT interfaces of fresh and retained components; they do not promise byte reproducibility. The signed package continues to verify against its original component hash.

## Supply chain

- Pin GitHub Actions to full commit SHAs.
- Dependabot groups routine patch/minor Cargo, npm, and GitHub Actions updates. Major upgrades require an explicit migration decision instead of automatic churn.
- `cargo-audit` and `cargo-deny` are mandatory CI checks. CI installs exact pinned tool versions from checksum-verified prebuilt binaries before running the checked `deny.toml` policy.
- Frontend production dependencies stay limited to browser UI libraries.

## Reporting

See [`../SECURITY.md`](../SECURITY.md).
