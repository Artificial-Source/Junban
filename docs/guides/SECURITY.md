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

| Surface                  | Threat                                | Mitigation                                                                                          |
| ------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Plugin system            | Arbitrary code execution              | Restricted runtime, permission model, community plugins treated as trusted until stronger isolation |
| Plugin event bus         | Task data exfiltration                | Task event access requires task permissions and must be documented as task-data access              |
| Plugin registry          | Supply malicious plugin               | Manual review, signature verification (future)                                                      |
| Natural language parser  | Input injection                       | Parser produces structured data, no eval                                                            |
| SQLite database          | SQL injection                         | Drizzle ORM parameterized queries                                                                   |
| CLI arguments            | Command injection                     | Commander.js argument parsing, no shell exec                                                        |
| MCP stdio server         | Local process reads/writes all data   | Local-only stdio transport; treat MCP clients as fully trusted                                      |
| Self-hosted API/frontend | Unauthorized task access over network | Localhost default, explicit LAN bind, required bearer token for non-loopback binds, explicit CORS   |
| Sync (future)            | MITM, data tampering                  | TLS required, integrity checks                                                                      |

## Plugin Sandboxing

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

| Feature              | Requires Permission | Notes                                  |
| -------------------- | ------------------- | -------------------------------------- |
| Read tasks           | `task:read`         | Via Plugin API and task event hooks    |
| Write tasks          | `task:write`        | Via Plugin API only                    |
| Register commands    | `commands`          | Command palette integration            |
| Add UI panels        | `ui:panel`          | Rendered in designated slots           |
| Add views            | `ui:view`           | Full-page views in the app             |
| Add status bar items | `ui:status`         | Bottom status bar                      |
| Plugin storage       | `storage`           | Isolated key-value store per plugin    |
| Plugin settings      | `settings`          | Defined in manifest, managed by Junban |
| HTTP requests        | `network`           | Prompted per-domain, user must approve |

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

The `network` permission is special because it lets a plugin make outbound HTTP requests through the Plugin API. Current enforcement is coarse-grained: plugins must declare `network`, obvious local/private hosts are blocked, and redirects are rechecked. It is not a DNS-aware egress firewall and should not be treated as per-domain approval until that model is implemented end-to-end.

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

| Data                  | Location                         | Encrypted         |
| --------------------- | -------------------------------- | ----------------- |
| Tasks, projects, tags | `data/junban.db` or `tasks/*.md` | No (local files)  |
| Plugin settings       | `data/junban.db`                 | No                |
| App settings          | `data/junban.db`                 | No                |
| AI credentials        | `data/junban.db`                 | Local obfuscation |
| Plugin storage        | `data/junban.db`                 | No                |

### What Junban Does NOT Do

- **No telemetry**: Zero analytics, crash reports, or usage tracking
- **No network calls by default**: The core local app makes no network requests unless the user enables a remote server mode (plugins can also request network permission)
- **No accounts by default**: Local and self-hosted modes do not require ASF accounts; self-hosted API access can be protected with a shared bearer token
- **No cloud storage**: Data is local by default. Sync is opt-in via plugins.

### Data at Rest

Task data is stored unencrypted in local files. AI provider secrets are encrypted with a local derivation helper, but this should be treated as protection against casual inspection rather than strong protection against malware or an attacker who can read the database and local environment. This is a deliberate trade-off:

- **Pro**: Users can read/edit data with external tools (SQLite browsers, text editors)
- **Pro**: No risk of losing data due to a forgotten encryption key
- **Con**: Anyone with filesystem access can read task data

For users who need encryption at rest, we recommend:

- Full-disk encryption (FileVault, BitLocker, LUKS)
- Encrypted containers (VeraCrypt) for the `data/` directory

### Future: Sync Security

When sync plugins are available, they must:

- Use TLS for all network communication
- Support end-to-end encryption (the sync server never sees plaintext)
- Handle conflicts without data loss (last-write-wins with conflict log)
- Allow users to revoke sync access and delete remote data

## Self-hosted Server Exposure

The standalone Hono server is local-only by default. Binding `API_HOST=0.0.0.0` intentionally exposes the backend to other devices on reachable networks. Startup refuses non-loopback binds unless `API_TOKEN` is set or `API_ALLOW_UNAUTHENTICATED_LAN=true` is provided as an explicit danger override.

Recommended controls:

- Use `API_TOKEN` for any LAN, Tailnet, reverse-proxy, or public access path. This is required by default for non-loopback binds.
- Keep `API_ALLOWED_ORIGINS` narrow when browsers call the API directly from a separate frontend origin.
- Prefer Tailscale, WireGuard, or a private LAN over raw public exposure.
- Use HTTPS at the reverse proxy for any non-private network.
- Treat `VITE_API_TOKEN` as suitable only for private deployments because it is embedded in the frontend bundle.
- Treat remote-server tokens saved from Settings > Data as browser-local secrets stored in plaintext `localStorage`.
- Do not use `API_ALLOW_UNAUTHENTICATED_LAN=true` outside disposable, trusted development networks.
- Use a long random token. The server logs failed token checks and applies a basic in-memory failure limit, but this is not a replacement for a firewall or reverse-proxy controls.

The self-hosted server shares one backend and storage location. It does not provide per-user authorization, conflict resolution, or offline multi-device sync.

## Supply Chain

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
