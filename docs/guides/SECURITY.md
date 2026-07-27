# Security

## Overview

Junban is a local-first application. By default, no data leaves the user's machine. The primary security concerns are:

1. **Plugin trust boundaries** — community plugins must not be over-trusted or misrepresented as strongly isolated
2. **Data integrity** — task data must not be corrupted or lost
3. **Supply chain** — dependencies must be audited and minimal

## Threat Model

### What We Protect

| Asset            | Value                      | Location                       |
| ---------------- | -------------------------- | ------------------------------ |
| Task data        | Personal/work task content | Local SQLite or Markdown files |
| Plugin settings  | Plugin configuration       | Local database                 |
| User preferences | App settings, themes       | Local database                 |
| AI credentials   | Provider API/OAuth tokens  | Local database                 |
| Plugin code      | Third-party JavaScript     | Local `plugins/` directory     |

### Threat Actors

| Actor                           | Motivation                        | Risk Level                                             |
| ------------------------------- | --------------------------------- | ------------------------------------------------------ |
| Malicious plugin author         | Data exfiltration, code execution | High                                                   |
| Compromised dependency          | Supply chain attack               | Medium                                                 |
| Local attacker (shared machine) | Read sensitive task data          | Low                                                    |
| Network attacker                | Intercept API/sync data           | Low by default; Medium when self-hosted API is exposed |

### Attack Surfaces

| Surface                  | Threat                                                                     | Mitigation                                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plugin system            | Arbitrary code execution                                                   | Restricted runtime, permission model, community plugins treated as trusted until stronger isolation                                                                                |
| Plugin event bus         | Task data exfiltration                                                     | Task event access requires task permissions and must be documented as task-data access                                                                                             |
| Plugin registry          | Package substitution or malicious code                                     | Required external SHA-256 before extraction, bounded/link-free extraction, manual review; signatures and publisher verification remain future work                                 |
| Natural language parser  | Input injection                                                            | Parser produces structured data, no eval                                                                                                                                           |
| SQLite database          | SQL injection                                                              | Drizzle ORM parameterized queries                                                                                                                                                  |
| CLI arguments            | Command injection                                                          | Commander.js argument parsing, no shell exec                                                                                                                                       |
| MCP stdio server         | Local process reads/writes all data                                        | Local-only stdio transport; treat MCP clients as fully trusted                                                                                                                     |
| AI tool calling          | Provider returns an unauthorized call                                      | Execute only tools in the effective advertised set; memory extraction gets a recall/save-only registry facade                                                                      |
| Self-hosted API/frontend | Unauthorized task access over network                                      | Explicit bearer token for all protected routes, exact Host validation including static assets, explicit CORS; no network-derived credential bootstrap                              |
| Sync (future)            | MITM, data tampering                                                       | TLS required, integrity checks                                                                                                                                                     |
| Tauri desktop shell      | Overbroad filesystem/network reach or native notification markup injection | App-owned data FS capability scope, no committed private updater key, explicit CSP connect-src allowlist; bounded task titles are XML/Pango-escaped at the Linux notification sink |

## AI Tool Authorization

Provider output is untrusted control data. Registering a tool does not authorize it for every AI request: chat computes the effective tool set after provider/local-model restrictions, advertises only that set, and checks the same set again immediately before registry execution. A provider call for a registered but unadvertised tool is converted to a denied tool result and never reaches the executor.

Background memory extraction is more restricted than interactive chat. It receives a deny-by-default registry facade containing only `recall_memories` and `save_memory`; `forget_memory`, task/project mutations, and plugin-contributed tools cannot execute from the extraction prompt. This is an authorization boundary, not merely prompt guidance.

## Plugin Runtime Trust Model

### Execution Environment

Community plugins run in a restricted JavaScript context with controlled access, but the current Node `vm`-based runtime is not a strong security boundary for hostile code. Treat community plugins as trusted local code unless and until they are moved to process-level or equivalent isolation.

```
┌───────────────────────────────────────────┐
│              Host Environment             │
│                                           │
│  ┌─────────────────────────────────────┐  │
│  │        Restricted Plugin Runtime     │  │
│  │                                     │  │
│  │  ┌───────────┐  ┌───────────────┐  │  │
│  │  │  Plugin A  │  │   Plugin B    │  │  │
│  │  │           │  │              │  │  │
│  │  │  Can see: │  │  Can see:    │  │  │
│  │  │  - API    │  │  - API       │  │  │
│  │  │  - Own    │  │  - Own       │  │  │
│  │  │    store  │  │    store     │  │  │
│  │  └───────────┘  └───────────────┘  │  │
│  │                                     │  │
│  │  Not intentionally provided:         │  │
│  │  - process, require, __dirname      │  │
│  │  - fs, path, child_process          │  │
│  │  - Other plugins' storage           │  │
│  │  - DOM outside plugin UI slots      │  │
│  │  - eval(), new Function()           │  │
│  └─────────────────────────────────────┘  │
│                                           │
│  Full access:                             │
│  - Database                               │
│  - Filesystem                             │
│  - Network                                │
│  - OS APIs (via Tauri)                    │
└───────────────────────────────────────────┘
```

### What Plugins CAN Access

| Feature              | Requires Permission | Notes                                                           |
| -------------------- | ------------------- | --------------------------------------------------------------- |
| Read tasks           | `task:read`         | Via Plugin API and task event hooks                             |
| Write tasks          | `task:write`        | Via Plugin API only                                             |
| Register commands    | `commands`          | Command palette integration                                     |
| Add UI panels        | `ui:panel`          | Rendered in designated slots                                    |
| Add views            | `ui:view`           | Full-page views in the app                                      |
| Add status bar items | `ui:status`         | Bottom status bar                                               |
| Plugin storage       | `storage`           | Isolated key-value store per plugin                             |
| Plugin settings      | `settings`          | Defined in manifest, managed by Junban                          |
| HTTP requests        | `network`           | Policy-enforced external egress with DNS/private-address checks |

### What Plugins Are Not Intentionally Given

These capabilities are withheld from the normal plugin API surface. This is useful containment for mistakes and low-trust plugins, but it must not be described as a hard guarantee against a malicious plugin escaping the in-process JavaScript runtime.

| Feature                                   | Why                      |
| ----------------------------------------- | ------------------------ |
| Filesystem (`fs`, `path`)                 | Data exfiltration risk   |
| Process APIs (`process`, `child_process`) | Arbitrary code execution |
| `require()` / dynamic `import()`          | Module system escape     |
| `eval()` / `new Function()`               | Code injection           |
| `__dirname`, `__filename`                 | Path disclosure          |
| Other plugins' storage                    | Plugin API scoping       |
| DOM outside allocated slots               | UI hijacking             |
| `window.location` modification            | Navigation hijacking     |
| `localStorage` / `sessionStorage`         | Uncontrolled state       |

### Network Permission

The `network` permission is special because it lets a plugin make outbound HTTP requests through the Plugin API. Plugins must declare `network`; runtime and installer egress share the same URL policy. The policy allows only `http:`/`https:` URLs, rejects localhost/private/link-local/internal hostnames, resolves DNS before connecting, pins Node runtime requests to an already-validated address, and blocks redirects instead of following them. Installer, API diagnostics, and support logs render URLs without userinfo, query, or fragment data so signed URLs and API-key query values are not copied into logs. This is still not an untrusted-plugin sandbox or a public marketplace trust model: plugins remain trusted local code until process isolation, signatures, publisher reputation, and review are added.

### Permission Enforcement

Permissions are enforced at the API layer, not at the plugin level:

```typescript
// Inside the Plugin API proxy
function createTaskAPI(pluginId: string, permissions: string[]) {
  return {
    list: permissions.includes("task:read")
      ? () => taskService.list()
      : () => {
          throw new PermissionError("task:read required");
        },
    create: permissions.includes("task:write")
      ? (data) => taskService.create(data)
      : () => {
          throw new PermissionError("task:write required");
        },
    // ...
  };
}
```

Plugins receive a proxy object with only the methods their permissions allow. Attempting to access unauthorized APIs throws a `PermissionError`.

## Data Privacy

### What Junban Stores

| Data                  | Location                                                                               | Encrypted                 |
| --------------------- | -------------------------------------------------------------------------------------- | ------------------------- |
| Tasks, projects, tags | Source: `data/junban.db`/`tasks/*.md`; packaged: AppData `ASF Junban/server/junban.db` | No (local files)          |
| Plugin settings       | Active backend database/vault                                                          | No                        |
| App settings          | Active backend database/vault                                                          | No                        |
| AI credentials        | Active backend database/vault                                                          | `enc:v2` local encryption |
| Plugin storage        | Active backend database/vault                                                          | No                        |

### What Junban Does NOT Do

- **No telemetry**: Zero analytics, crash reports, or usage tracking
- **No external network calls by default**: Packaged desktop uses an authenticated loopback-only server; external calls require user-enabled providers, Remote Server mode, updates, or permitted plugins
- **No accounts by default**: Local and self-hosted modes do not require ASF accounts; self-hosted API access can be protected with a shared bearer token
- **No cloud storage**: Data is local by default. Sync is opt-in via plugins.

### Data at Rest

Task data is stored unencrypted in local files. AI provider secrets are encrypted with the `enc:v2` helper using protected key material from `JUNBAN_SECRET_KEY`, `JUNBAN_SECRET_KEY_FILE`, a per-install key file, or an origin-local browser/Tauri random key. Legacy `enc:v1` values remain readable for migration. This should be treated as protection against casual database inspection rather than strong protection against malware, a compromised plugin, or an attacker who can read both the database and the local key material. This is a deliberate trade-off:

- **Pro**: Users can read/edit data with external tools (SQLite browsers, text editors)
- **Pro**: No risk of losing data due to a forgotten encryption key
- **Con**: Anyone with filesystem access can read task data

Packaged desktop has one storage authority: a target-native, manifest-verified Node 22/Hono resource owns AppData `ASF Junban/server/junban.db`; renderer/sql.js code cannot open that active path. Rust validates protocol/build compatibility, file hashes, modes, and the native addon ABI before spawn. It then establishes parent containment, takes piped stdio, starts bounded redacted readers, and writes plus flushes the exact `{"kind":"admit","protocol":2}` frame. Node awaits the first complete exact admit line before the SQLite `BEGIN EXCLUSIVE` process guard, recovery, storage authority, environment/bootstrap/plugin loading, or listener; consuming that line irrevocably authorizes startup regardless of input chunking or later bytes. Pre-admission EOF or valid shutdown exits cleanly with empty stdout and no owner/database/listener effects; malformed, oversized, unknown, or mismatched first frames fail closed through the bounded protocol error with the same zero-effect guarantee. Later valid shutdown is terminal and graceful, while duplicate or malformed post-admission control fails closed without revoking authority or claiming zero prior effects; bytes after a terminal shutdown may be ignored. Admission write/flush failure makes Rust kill and wait for the child. The SQLite guard database—not a PID claim in the adjacent diagnostic JSON marker—is the shared packaged/served process authority. Only after acquiring that OS-released guard may startup replace bounded plain stale/partial diagnostic bytes; unsafe marker or guard path types remain fail-closed. Startup remains a blocking recovery surface until the server proves ready. A top-level sidecar startup failure preserves stdout's exact bounded protocol error. Its separate stderr diagnostic is one JSON line within the same 1,024-byte bound and contains only constant level/module fields, the protocol error code, and at most four narrow errno `code`/`syscall` token pairs from the cause chain. Messages, stacks, paths, tokens, environment values, task content, and malformed token values are never serialized.

Native runtime config and the separate 256-bit full-admin token live in private atomic AppData files outside the database and complete-backup projection. Valid v1 port config migrates to strict hosted-off v2 while retaining its token; unknown fields, unsafe path types, interrupted temps, invalid hostnames, and ambiguous bytes block startup. Only `main` can receive full hosting authority, reveal the in-memory token, mutate port/hosting, rotate the token, retry, or use login-start enable/disable/status. `quick-capture` receives only its exact loopback connection response. Rotation stops the prior child before atomically replacing the token and authenticating a new child, so the previous credential no longer has a listener; failed restart recovery reloads the new native authority rather than reverting to stale renderer state. Credentials are never placed in assets, URLs, localStorage, logs, child protocol messages, renderer-to-renderer events, or complete backup.

Hosted access is off by default. Both modes bind only `127.0.0.1`; hosted-off also disables static frontend serving. Hosted-on requires at least one normalized exact ASCII DNS hostname, keeps a maximum-eight sorted allowlist, and adds only those Host values and `https://hostname` origins to loopback/Tauri defaults. Static frontend requests receive the same Host rejection as API requests, and wildcard Host/origin/bind values are never generated. Junban produces display-only Tailscale Serve guidance and does not invoke, install, log into, or alter Tailscale. The child wire/control protocol is exactly version `2` and carries only bounded codes and readiness metadata, never credentials or paths. Persisted storage-authority and explicit-recovery marker protocol remains independently fixed at `1`; wire changes do not migrate or rewrite user storage. The child watches parent PID and control-pipe EOF; Linux also uses a parent-death signal and Windows assigns the child to a kill-on-close Job Object. Post-admission EOF or shutdown keeps the accepted-request drain gate before shared-service disposal, while invalid post-admission control fails closed. Crash restart is bounded and final failures are emitted to the main renderer as redacted codes.

The main-window **Settings > Data > Hosted web access** section provides the full-admin token UI: the token is masked by default with an accessible reveal/hide toggle, a copy button, and an inline two-step rotation confirmation (never `window.confirm`). Rotation is awaited and single-flight, disconnects all remote clients by invalidating the old token, updates the displayed token only from the returned native config, preserves safe state on failure, and announces success or error. The token is never logged, persisted to localStorage, or included in accessible status or error text. Copy buttons expose `role=status` success and `role=alert` failure. The same section independently loads and toggles OS-login autostart; both hosted access and token rotation remain main-window-only.

Node server/CLI/MCP storage adds a local privacy boundary around that plaintext. On POSIX, Junban-owned SQLite/Markdown/support directories default to `0700`; databases, WAL/SHM sidecars, Markdown task/metadata files, diagnostics, generated Remote Server env files, and generated secret-key files default to `0600`. `O_NOFOLLOW` protects only a final component, so Junban also walks every existing private-path ancestor through no-follow directory descriptors before writes, SQLite opens/sidecars, Markdown startup, and recovery copy/rename/removal operations. Ancestor symlinks and non-sticky group/other-writable parents fail closed. Every private ancestor must be owned by root or the effective user, so sticky scratch roots such as `/tmp` are permitted only under that ownership rule; uid, mode, device, and inode are revalidated at the end of the walk. Relevant SQLite and recognized Markdown paths are then opened without following final symlinks and preflighted as a set. Effective-user ownership is validated from each opened descriptor before `fchmod`; foreign-owned paths are never chmodded, and earlier modes are restored if a later repair fails. Permission failures on existing user-selected data report a corrective error without deleting the data. Sensitive file updates never truncate the live inode: Junban writes every byte to an unguessable exclusive no-follow sibling, applies required private or shared metadata, syncs and closes it, and only then atomically renames it over the destination and syncs the parent where supported. The shared Node fsync policy omits directory-handle fsync only on Windows. Ordinary-file fsync—including changed Markdown files during transaction commit/rollback and the closed staged Markdown-to-SQLite database—stays active through read/write handles on Windows and read-only no-follow handles on POSIX. These sync-only opens never request create or truncate; POSIX directory sync and injected durability errors remain fail-closed. Pre-publish write, sync, close, and rename failures preserve existing bytes and safely clean the identity-checked temp. A new sensitive path is not populated if it cannot be prepared privately.

Markdown transaction provenance is kept in the effective user's application-state directory rather than inferred from names beside the vault. Private recovery requires an exact versioned marker bound to the resolved vault path and independent random transaction/promotion identities. On POSIX, every authoritative recovery directory must be effective-user-owned `0700` and the marker must be an effective-user-owned regular `0600` file. Symlinks, wrong types, wrong ownership, wrong modes, malformed markers, ambiguous transactions, and unexpected entries fail closed before the live vault is moved. Same-parent staging names are taken only from the private marker, backup/restore copies retain exact relative symlink targets, and a failed promotion restores the original live path before returning an error. If an operation and its rollback both fail, the backend preserves both errors, poisons the instance, and rejects all later reads and writes until authenticated recovery plus reinitialization succeeds.

Predictable legacy siblings such as `<vault>.transaction-*`, `.rollback-*`, `.restore-*`, and `.failed-*` are never recovery authority and Junban neither promotes nor deletes them. This prevents another account with write access to the vault parent from planting startup instructions that replace committed private data. Operators should inspect old artifacts manually and remove them only after verifying the live vault.

`JUNBAN_MARKDOWN_PRIVATE=false` is an explicit portability override for a deliberately shared Markdown vault. It leaves directory/file modes to the caller's umask/ACL policy; data remains unencrypted and the operator is responsible for group access. Junban does not chmod unrelated files during normal startup. Before metadata capture, a running process exclusively creates one fixed per-vault shared transaction lock, then creates an unguessable shared recovery notice while its transaction is active and can roll back its own failed transaction. An overlapping process fails before its callback; the lock is released last only after commit or rollback cleanup is verified, and remains with the notice after a crash, rollback failure, or ambiguous cleanup. Shared rollback does not force private-root validation. On POSIX, transaction setup snapshots the complete tree metadata before the operation callback runs; rollback restores and verifies nested owner/group, full modes including setgid, timestamps, and each symlink's verbatim target and link ownership. Unsupported object types or ownership/group values the effective user cannot reproduce fail before mutation. Startup never trusts a shared notice enough to apply an interrupted transaction: any matching notice is only a fail-closed stop signal, so even a planted notice can cause denial of startup but cannot select, move, or delete the live vault. Junban preserves all paths so the originating account/operator can copy the live tree aside and reconcile it against the private backup manually.

On Windows, Node's mode flags do not configure NTFS ACLs beyond limited read-only behavior. Junban does not shell out or add a platform ACL dependency: it performs Node-supported path/type checks, rejects detected symlinks, relies on inherited OS ACLs, skips only unsupported directory fsync, and keeps ordinary-file `FlushFileBuffers` active through existing-file `O_RDWR` sync handles. The permanent native Windows CI context runs focused real Markdown commit/rollback and Markdown-to-SQLite migration operations before packaged-runtime validation. Because an existing shared tree's inherited ACLs cannot be copied and verified exactly with this Node-only implementation, shared-vault transactions on existing Windows vaults fail before their operation callback mutates storage rather than silently broadening or locking access. Use a per-user storage and application-state directory and tighten their ACLs with normal Windows administration when required.

For users who need encryption at rest, we recommend:

- Full-disk encryption (FileVault, BitLocker, LUKS)
- Encrypted containers (VeraCrypt) for the `data/` directory

### Future: Sync Security

When sync plugins are available, they must:

- Use TLS for all network communication
- Support end-to-end encryption (the sync server never sees plaintext)
- Handle conflicts without data loss (last-write-wins with conflict log)
- Allow users to revoke sync access and delete remote data

## First-run onboarding recovery

Protected first-run onboarding does not persist `onboarding_completed` when its finish step cannot reach the configured server. It keeps the wizard uncompleted and opens **Settings > Data** with a one-shot Server Connection focus: a fresh local browser focuses the **Remote server** radio, while an already configured remote or fixed Tauri-development connection focuses its visible token input. Normal Settings openings retain their standard Close-button focus. The token is always entered by the user at runtime; it is never embedded in renderer assets, source, diagnostics, or logs. Onboarding recovery must not infer credentials from the URL, host, socket, or browser environment.

## Remote Server Exposure

The standalone Hono server is local-only by default, but a loopback bind alone does not grant API access or establish local-user identity. Every protected standalone and Vite-inline route requires an explicit `API_TOKEN`; when it is omitted, protected reads and mutations fail closed. `/api/session-token`, its runtime cookie, `API_LOCAL_DEV_SESSION`, and `API_ALLOW_UNAUTHENTICATED_LAN` have been removed. Socket addresses, Host/origin values, and `Forwarded`/`X-Forwarded-*` headers are never credential sources, including behind a local reverse proxy. Binding `API_HOST=0.0.0.0` additionally refuses startup without `API_TOKEN`.

Remote Server mode means one trusted host owns the backend and storage, while trusted client devices control it over a private network, Tailnet/WireGuard, or HTTPS. It is centralized single-owner remote access, not offline sync, peer-to-peer replication, multi-user collaboration, or per-user authorization.

Recommended controls:

- Use `API_TOKEN` for every protected standalone or Vite-inline API path, including loopback development. Non-loopback binds also refuse startup without it.
- Enter the token at runtime in Settings > Data. Do not put administrator credentials in client build variables or static assets.
- Do not rely on `NODE_ENV=test` or `E2E_MODE=true` as an auth bypass. Test and E2E API routes still require the normal API credential; `/api/test-reset` is only registered in test/E2E mode and is additionally restricted to loopback clients.
- Keep `API_ALLOWED_ORIGINS` narrow when browsers call the API directly from a separate frontend origin. Standalone Hono and Vite-inline preflights allow authenticated idempotent browser mutations explicitly (`Authorization` and `Idempotency-Key`); no wildcard origin or credential bootstrap is implied.
- Set `API_ALLOWED_HOSTS` for LAN IPs, Tailnet/MagicDNS names, or reverse-proxy hostnames that should pass Host-header validation.
- Prefer Tailscale, WireGuard, or a private LAN over raw public exposure.
- Use HTTPS at the reverse proxy for any non-private network.
- `VITE_API_TOKEN` is unsupported. Remove it from shell/repo env files and rebuild any frontend that previously embedded it.
- Treat remote-server tokens saved from Settings > Data in browser/source-run clients as browser-local secrets stored in plaintext `localStorage`. Every Tauri runtime hides and ignores arbitrary Remote Server settings. Packaged production instead receives a separately stored 256-bit token from a main-window-only Rust command after its verified loopback server is ready; that token stays in memory and is not placed in URLs, localStorage, assets, diagnostics, Quick Capture, or the line protocol. `tauri dev` is pinned to Vite's proxy and the source dev Hono profile, with a token-only control for that fixed backend.
- Treat every shared token holder as a full administrator, including plugin install, approval, settings, and data mutation paths.
- Use a long random token (packaged hosted access uses a mandatory 256-bit full-admin token even when Tailscale provides reachability).
- `/api/health` is intentionally unauthenticated for liveness checks, but it returns only `{ ok: true }`; diagnostics remain in authenticated app/support surfaces.

### Tailnet reachability vs application authorization

Tailscale (or another private network) only decides **who can open a TCP path** to Junban's loopback-served UI/API. Junban's **API token** remains the application authorization boundary for every protected mutation and authenticated read. Junban does **not** consume a validated Tailnet-user identity header contract and must never treat spoofable `Forwarded` / `X-Forwarded-*` values, socket peer addresses alone, or "it arrived over Tailscale Serve" as proof of authorization.

Invalid bearer credentials are counted per immediate client address with a short in-memory window (20 failures / 60 seconds) and then answered with HTTP 429. Correct tokens are validated **before** that throttle: a valid credential clears the address bucket and proceeds, so one noisy peer that shares Tailscale Serve's collapsed loopback proxy address cannot lock authorized desktop or hosted clients out. Keep rotating/enrolling tokens through the supported Settings and host-setup flows; do not put tokens in URLs, cookies, query strings, markdown examples, or logs. Rotation invalidates the previous full-admin credential for remote clients.

The Remote Server shares one backend and storage location. `pnpm share:host` configures the same server-owned packaged AppData SQLite path used by the desktop app; close the app before `share:host:start`. A private exclusive SQLite owner guard rejects concurrent desktop/served ownership. The adjacent JSON marker is bounded diagnostics only, so PID reuse or partial marker publication cannot permanently block a later owner after the guard is acquired; symlinked, wrong-type, oversized, or unsafe entries remain fail-closed. Explicit packaged pre-cutover recovery uses a token-free, parent-contained, exact-version one-shot from the verified artifact and must acquire this same guard before any database/archive/transition-marker mutation. This mode does not provide per-user authorization, conflict resolution, or offline multi-device sync.

## Supply Chain

### Desktop and CLI releases

Release signing, draft staging, and publication use three separate protected GitHub Environments. Secretless tag verification runs first; every desktop matrix job must pass required-reviewer approval for `release-signing` before updater, Apple, or Windows signing credentials become available. Signing credentials belong only in that Environment and are never passed to verification, assembly, draft, or publication jobs. The secretless `release-staging` Environment separately gates the first `contents: write` job. Public release activation is blocked until administrators configure the mandatory Environment and `v*` tag protections in [Releases & Updates](./RELEASES.md#required-github-environment-protection).

Tauri v2 updater signatures remain mandatory even when optional OS signing is disabled. Collection accepts only exact Junban installer/updater filenames in Tauri bundle output directories, so arbitrary Cargo target executables cannot become release assets. The immutable tagged updater public key is carried as non-secret, checksum-sealed signing input. After every OS-level byte mutation and detached signature generation, an independently SHA-512-pinned Minisign verifier cryptographically checks each signature against that exact key and exercises a fixed wrong-key rejection before upload. A wrong updater private key therefore cannot silently produce a publishable candidate. The static updater manifest binds every built Linux and Windows installer-specific target to its matching payload/signature and exposes only same-payload macOS base fallbacks. Ambiguous Linux/Windows base targets are rejected.

A draft Release and its checksum manifest are mutable by collaborators and are therefore not sufficient provenance. Assembly uploads one immutable, ID-addressed Actions release-candidate artifact and obtains GitHub build provenance attestations. The write-token staging and publication jobs have no source checkout and execute no tagged repository scripts. Fixed workflow-inline tooling binds the exact artifact ID to its Actions API digest/name/run, validates complete checksum coverage, uploads only inventoried candidate files, and byte-compares the complete re-downloaded remote file set against that candidate. Publication is one protected step: it verifies attestations against assets downloaded by remote numeric ID, snapshots IDs/names/sizes/update timestamps and ETags after those downloads, conditionally rechecks the assets/list/draft, rechecks the tag, and immediately changes `draft` to `false`. It additionally requires a separate manual dispatch, `production-release` approval, and literal `IMMUTABLE_RELEASES_ENABLED=true` / `RELEASE_ACCESS_REVIEWED=true` configuration-variable affirmations; signing secrets are not re-exposed there.

This remains an external GitHub authorization/platform limitation, not a code-level atomicity guarantee. GitHub has no conditional or atomic verify-and-publish API, built-in Write collaborators can mutate a draft, unsafe REST `PATCH` requests do not support ETag preconditions, and release immutability begins only after publication. The single step and final conditional reads minimize the last-read-to-publish window but cannot eliminate it. Administrators must enable immutable releases, keep protected immutable `v*` tags and a required `production-release` reviewer, and restrict create/edit-release authority to trusted release maintainers. On Enterprise, non-release writers should use custom roles that exclude release authority; a dedicated release repository/identity is the alternative. The exact activation and recurring verification procedure is in [Releases & Updates](./RELEASES.md#blocking-github-release-authorization-and-immutability-activation).

### Community plugin packages

Community plugins remain disabled by default and are trusted local code when enabled. Registry schema v2 (`sources.json` with `"version": 2`) requires every installable entry with `downloadUrl` to include the final archive's external 64-hex-character `sha256`; direct install requests require the same digest. Schema-v1/install metadata without SHA-256 is no longer installable. Junban hashes downloaded bytes within the compressed-size limit and compares before any extraction. It also streams the complete decompressed tar representation through a hard limit before extraction, covering headers, PAX/GNU metadata, padding, and payload rather than trusting only surfaced file sizes. It rejects links/devices/unsupported or unsafe paths, separately bounds surfaced entry count/depth/per-entry/expanded-file size, and only publishes a validated stage with an atomic rename.

This integrity check is not a signature: anyone who can replace both package and digest can still substitute code. Junban does not yet establish publisher identity, signed provenance, key revocation, transparency-log inclusion, or independent package review.

### Dependencies

Junban uses a minimal dependency set. Each dependency was chosen intentionally:

| Dependency     | Purpose             | Risk Mitigation                            |
| -------------- | ------------------- | ------------------------------------------ |
| React          | UI framework        | Facebook-maintained, massive audit surface |
| better-sqlite3 | Database            | Native module, well-audited                |
| Drizzle ORM    | Type-safe DB access | SQL-close, no hidden magic                 |
| chrono-node    | NLP date parsing    | Pure JS, no native code                    |
| Commander.js   | CLI framework       | Industry standard, minimal                 |
| Zod            | Validation          | Pure TS, no native code                    |
| Tailwind CSS   | Styling             | Build-time only, no runtime                |
| Vite           | Build tool          | Dev dependency only                        |
| Vitest         | Testing             | Dev dependency only                        |

### Practices

- **Lock file committed**: `pnpm-lock.yaml` is committed to ensure reproducible installs
- **No post-install scripts**: Dependencies with install scripts are reviewed
- **Regular audits**: CI enforces production and full `pnpm audit --audit-level low`; Rust/Tauri audits are reviewed during release and security work, and Dependabot tracks Cargo updates
- **Tracked upstream residuals**: `glib` GHSA-wrw7-89jp-8q8g remains in the Linux Tauri GTK/WebKit stack through `tauri -> wry -> gtk 0.18 -> glib 0.18`; `gtk` requires `glib ^0.18`, so this cannot be overridden safely in Junban until Tauri/gtk-rs move to a patched binding line
- **Minimal production deps**: Dev tools are devDependencies, not bundled

## Reporting Vulnerabilities

If you discover a security vulnerability in Junban:

1. **Do NOT open a public issue**
2. Email security concerns to the ASF maintainers (see repository for contact)
3. Include a description of the vulnerability, steps to reproduce, and potential impact
4. We will acknowledge within 48 hours and provide a timeline for a fix

For plugin vulnerabilities, open an issue in the plugin's repository and notify us so we can flag it in the registry.

## Complete backup security boundary

Complete backup is sensitive and uses authenticated `GET`/`POST /api/backup/complete` with `no-store` responses; restore POST requires `Idempotency-Key`. The `junban-complete-backup` v1 projection excludes API tokens, encryption keys, plugin permissions/trust grants, packages/external files, and live reminder claims. AI API/OAuth secrets are included only as current `enc:v2` ciphertext, with a portability warning because device key material is never exported. Restore is fresh/restore-ready only, validates exact identity/checksum conflicts before writes, and records no task content in diagnostics.
