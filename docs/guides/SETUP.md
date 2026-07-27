# Local Development Setup

Step-by-step guide to get ASF Junban running on your machine.

## Prerequisites

| Tool    | Version                                              | Install                                                       |
| ------- | ---------------------------------------------------- | ------------------------------------------------------------- |
| Node.js | 22+ for web-only work; 22.x for desktop/released CLI | [nodejs.org](https://nodejs.org/) or `nvm install 22`         |
| pnpm    | 10+                                                  | `corepack enable && corepack prepare pnpm@10.29.1 --activate` |
| Git     | 2.x                                                  | [git-scm.com](https://git-scm.com/)                           |

Junban depends on native Node packages such as `better-sqlite3`. Prebuilt binaries usually install automatically, but local compilation requires native build tools:

- Linux: Python 3, `make`, and a C/C++ compiler such as `g++`
- macOS: Xcode Command Line Tools (`xcode-select --install`)
- Windows: Visual Studio Build Tools with the Desktop development workload

### Optional (for desktop app)

| Tool                   | Version       | Install                                                       |
| ---------------------- | ------------- | ------------------------------------------------------------- |
| Rust                   | latest stable | [rustup.rs](https://rustup.rs/)                               |
| Tauri system libraries | Tauri v2      | [Tauri prerequisites](https://tauri.app/start/prerequisites/) |

Rust and Tauri system libraries are only needed if you want to build the desktop app. The web UI runs without them. **Desktop/repository desktop work requires Node.js 22.x exactly**: its desktop-server artifact is built for Node ABI 127, so Node 21 or Node 24 fails the desktop build contract. Web-only work may use Node.js 22 or newer. You do not need to install a global Tauri CLI; the repo uses the local `@tauri-apps/cli` package through `pnpm` scripts.

Packaged desktop also pins Tauri autostart 2.5.1. Login start is off until the main-window setting enables it, is independent from hosted access and complete backup, and launches the ordinary app/server with exact `--hidden` tray behavior. A normal/manual launch remains visible; launching a second instance manually reveals the already-running hidden app.

Packaged hosted-web authority is also off by default. When the main-window Settings control enables it with at least one exact Tailnet/MagicDNS hostname, Junban continues to bind only `127.0.0.1`, serves the packaged frontend through that same AppData server/database, and admits only exact configured Hosts and HTTPS origins. Junban displays `tailscale serve --bg http://127.0.0.1:<port>` but does not install, invoke, log into, or configure Tailscale. Tailscale installation, ACLs, certificates, hostname choice, and Serve state remain operator-owned.

To enable hosted web access on a packaged desktop install:

1. Open **Settings > Data > Hosted web access**.
2. Turn on the hosted web access toggle.
3. Enter your exact Tailscale MagicDNS hostname (for example `junban.tailnet.ts.net`).
4. Click **Apply**. Junban restarts its local server with the new configuration.
5. After Tailscale is connected on this machine, run the displayed `tailscale serve --bg http://127.0.0.1:<port>` command once in a terminal.
6. Open the served `https://<hostname>` URL from any device on your Tailnet.

Hosted access stays active while Junban is running (including in the tray) and stops when you explicitly quit the app. The full-admin API token can be revealed, copied, or rotated from the same section; rotation disconnects all remote clients and invalidates the old token. Enroll the token only in Settings (or the documented source-web / share-host flows)—never append it to a browser URL or store it in cookies for convenience. Tailscale controls network reachability only; the 256-bit application token still authorizes every protected API call. Invalid credentials are rate-limited per client address, but a correct token is checked first and clears that failure bucket so a shared Tailscale Serve loopback address cannot lock authorized clients out. **Launch Junban at login** is an independent toggle that starts Junban hidden in the tray at OS login.

Desktop reminder banners use the pinned Rust `tauri-plugin-notification` implementation. On Windows, install Junban through its installer before testing notifications; a development or portable executable may not have the app identity/Start-menu registration Windows expects. The native API submits immediate notifications only. Scheduled notifications, actions, and notification-click task routing are not part of the current desktop contract; the in-app toast **View** action opens the task while Junban is running. See [Reminder Notification Delivery](NOTIFICATIONS.md).

### Web and desktop runtime requirements

The production frontend targets ES2022 and uses WebAssembly. A browser or system WebView must support that baseline independently of its CSS feature set. Packaged Windows builds use the installed Microsoft Edge WebView2 runtime, macOS builds use the system WKWebView, and Linux packages require WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`, declared by the DEB package). Keep the applicable system WebView current; the desktop bundle does not ship a replacement browser engine.

Relative OKLCH color syntax is **not** an additional minimum requirement. The oldest otherwise-compatible Safari/WebKit or Tauri WebView that lacks `oklch(from ...)` ignores Junban's relative-color feature query and uses fixed, theme-specific semantic fallbacks for actions, readable accent foregrounds, hover states, boundaries/selections, and focus. A custom accent remains visible in decorative, hidden-from-assistive-technology swatches but does not recolor content-bearing roles on that engine. Forced-colors behavior is unchanged. See [Frontend Themes](../frontend/THEMES.md#dynamic-accent-color).

## v2.0.8 source and release package matrix

This source is **v2.0.8**, the first public v2 candidate. Use the exact [v2.0.8 release page](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8) to determine whether v2.0.8 packages are public, and use [`releases/latest`](https://github.com/Artificial-Source/Junban/releases/latest) to identify the current live release. Until that exact page is public, [v1.0.19](https://github.com/Artificial-Source/Junban/releases/tag/v1.0.19) remains the prior stable release. The immutable `v2.0.0` through `v2.0.7` tags were not published and have no packages. `v2.0.7` run `30230788946` passed Verify, CLI, and all five unsigned native build rows; Linux x64 and macOS ARM64 verified updater signatures against restored `4BCB` authority, then macOS Intel failed because the official Minisign macOS asset is ARM64-only and both Windows rows failed while GNU tar treated Tauri `.tgz` drive-letter paths as remote hosts. Its eight internal artifacts (`8640243900`, `8640347455`, `8640446806`, `8640467169`, `8640480938`, `8640509246`, `8640515696`, and `8640516100`) are non-reusable. No draft, release, package, updater signature, checksum, SBOM, attestation, or updater metadata exists for `v2.0.7`. Source version metadata is not proof that any package has been published.

The v2 release workflow is configured for the matrix below. An asset is available only when the exact public v2.0.8 page lists it:

| Platform | Architecture          | v2 workflow package            | Required installation validation                                            |
| -------- | --------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| Windows  | x64                   | `Junban_2.0.8_x64-setup.exe`   | Fresh install; v1.0.19 users must manually replace the install.             |
| Windows  | x64                   | `Junban_2.0.8_x64_en-US.msi`   | Fresh install; v1.0.19 users must manually replace the install.             |
| Windows  | ARM64                 | `Junban_2.0.8_arm64-setup.exe` | First-channel **fresh install** only; v1.0.19 had no Windows ARM64 package. |
| Windows  | ARM64                 | `Junban_2.0.8_arm64_en-US.msi` | First-channel **fresh install** only; v1.0.19 had no Windows ARM64 package. |
| macOS    | Apple Silicon (arm64) | `Junban_2.0.8_aarch64.dmg`     | Fresh install; v1.0.19 users must manually replace the app.                 |
| macOS    | Intel (x64)           | `Junban_2.0.8_x64.dmg`         | Fresh install; v1.0.19 users must manually replace the app.                 |
| Linux    | x64 (amd64)           | `Junban_2.0.8_amd64.AppImage`  | Portable AppImage fresh install; v1.0.19 users must manually replace it.    |
| Linux    | x64 (amd64)           | `Junban_2.0.8_amd64.deb`       | Debian/Ubuntu fresh install; v1.0.19 users must manually replace it.        |
| Linux    | x64 (x86_64)          | `Junban-2.0.8-1.x86_64.rpm`    | RPM fresh install; v1.0.19 users must manually replace it.                  |

**v1.0.19-to-v2 is not an in-app updater path.** Tags v1.0.11 through v1.0.19 embed unavailable A774 updater authority, so their clients cannot verify v2. Download the appropriate v2 package manually, replace the existing installation, and verify a [Complete backup](../backend/COMPLETE_BACKUP.md) plus retained data before and after the replacement.

**v2.0.8 trust policy:** Tauri updater signatures are mandatory and separate from OS code signing. macOS packages are intentionally not Apple-signed or notarized, and Windows packages are intentionally not Authenticode-signed. Gatekeeper or SmartScreen may show a trust prompt; do not bypass operating-system protections. Every published v2 package set must still pass Tauri updater-signature verification and include `SHA256SUMS`, the SPDX SBOM, and GitHub attestations. Do not claim or rely on those assets until the exact public v2.0.8 page lists them; the protected PR/merged-SHA, five-row native, signer, assembly, draft, and manual-package evidence remain pending.

## Setup

### 1. Clone the Repository

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
```

### Linux source installer

After cloning the repository, Linux users can build and install either source surface without `sudo`:

```bash
./install.sh --desktop  # verified target-native AppImage
./install.sh --web      # built frontend plus loopback API
./install.sh --all      # attempt both; reports either partial failure and exits nonzero
./install.sh --all --dry-run
```

The desktop path determines the native target from `rustc -vV`, invokes Tauri with that target explicitly, requires exactly one `Junban_<version>_*.AppImage`, extracts and validates its exact desktop-server manifest/resources, and only then atomically replaces `~/.local/bin/junban`. It does not install the bare Tauri executable. The desktop entry and icon also remain under `~/.local`, so installation itself needs no `sudo`; distro build libraries may still require a one-time system package install. A source-built AppImage is a packaged desktop runtime and uses the same OS AppData namespace and server-owned SQLite database as another packaged Junban desktop installation.

The web path retains and serves the checkout's built `dist/` and `src/server.ts`; keep that checkout, its `node_modules`, and its build after installing. It creates or reuses:

- launcher: `~/.local/bin/junban-web`
- private config/token: `${XDG_CONFIG_HOME:-$HOME/.config}/junban/source-web.json` (`0600`, with a `0700` parent)
- private SQLite data: `${XDG_DATA_HOME:-$HOME/.local/share}/junban/source-web/junban.db` (under a `0700` directory)

This source-web database is deliberately separate from both repository dev-profile data and packaged AppData. Reinstalling from the same or a newer retained checkout replaces the launcher but reuses the valid config, token, and data. A symlinked, wrong-owner, wrong-mode, malformed, or noncanonical config fails closed instead of being sourced as shell code. The launcher owns the loopback host, port `4822`, exact local Host/origin defaults, frontend serving, SQLite path, and API token from that validated config; an ordinary shell `LOG_LEVEL` remains available, but shell attempts to override those authority fields are ignored. The build refuses any shell or Vite production env-stack definition of `VITE_API_TOKEN`, and neither the generated config nor static frontend receives `VITE_API_TOKEN`.

First source-web run:

```bash
junban-web status
junban-web token   # intentionally reveals the private full-admin token
junban-web
```

Open `http://127.0.0.1:4822`, then open **Settings > Data > Server Connection**, choose **Remote server**, enter `http://127.0.0.1:4822`, paste the output of `junban-web token`, and save. The browser stores that token at runtime; do not append it to a URL or add it to a Vite environment file. Treat it as full-admin access.

`./uninstall.sh` removes the launchers, desktop entry, and icon but preserves source-web config and data. After stopping `junban-web`, explicit destructive cleanup is:

```bash
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/junban/source-web.json"
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/junban/source-web"
```

Review both expanded paths before running those commands. Removing the config loses the retained token; removing the data directory deletes source-web tasks and settings. Neither command affects packaged AppData.

### 2. Install Dependencies

```bash
corepack enable
corepack prepare pnpm@10.29.1 --activate
pnpm install
```

This repository is pnpm-first. Use `pnpm`, `pnpm exec`, and `pnpm dlx` for local commands so scripts run against the locked dependency graph.

### 3. Configure Environment

```bash
cp .env.example .env
```

The defaults work for local storage and packaged desktop use. Source-run HTTP development additionally needs an explicit `API_TOKEN` as described below. Edit `.env` if you want to change:

- `JUNBAN_PROFILE` — storage profile (`daily` by default; repo dev commands use `dev` automatically)
- `DB_PATH` — where the SQLite database is stored (default: `./data/junban.db`)
- `STORAGE_MODE` — `sqlite` (default) or `markdown`
- `JUNBAN_MARKDOWN_PRIVATE` — keep the default `true` for private Markdown files; set `false` only when an intentionally shared vault has an external umask/ACL policy
- `LOG_LEVEL` — `debug`, `info`, `warn`, `error`
- `API_HOST` / `API_PORT` — standalone API bind address and port for server-backed use
- `API_TOKEN` — explicit bearer token required for protected standalone and Vite-inline API access; Junban never derives or issues one from a network request
- `JUNBAN_SECRET_KEY` / `JUNBAN_SECRET_KEY_FILE` — optional protected key material for `enc:v2` AI credential encryption
- `API_ALLOWED_ORIGINS` — comma-separated browser origins allowed to call the API directly
- `API_ALLOWED_HOSTS` — comma-separated Host header names allowed for LAN/Tailnet/reverse-proxy access
- `PLUGIN_DIR` — community plugin install/discovery directory
- `PLUGIN_REGISTRY_URL` — optional local registry JSON path or public HTTPS registry URL (defaults to `sources.json`)
- `PLUGIN_MAX_SIZE_MB` — maximum downloaded/compressed plugin archive size in MiB (default: `10`)

Repository `pnpm` Node/backend commands load the root `.env` through Node's built-in loader; values already exported by the invoking shell take precedence. Direct Vite children are deliberately not preloaded by that launcher. Vite therefore keeps its native order: true shell values, then `.env.<mode>.local`, `.env.<mode>`, `.env.local`, and finally root `.env`. The multi-process `dev:full`, `dev:lan`, and Tauri-dev graphs resolve that same development-mode stack for their Hono child so its backend values stay aligned with Vite; standalone `pnpm server`, CLI, MCP, and migration commands continue to use root `.env` plus shell overrides. Only `VITE_*` values are exposed to renderer code, and `API_TOKEN` remains server-side. The installed `junban` CLI intentionally does not search for a repository `.env`; configure its process environment in your shell, service manager, or launcher.

Repo-run development commands automatically use the `dev` profile, which keeps local testing data separate from your packaged desktop install. By default that means:

- `pnpm dev:full`, `pnpm server`, `pnpm db:migrate`, `pnpm cli`, `pnpm mcp`, and `pnpm tauri:dev` use `./data/dev/junban.db`
- `STORAGE_MODE=markdown` in those same commands uses `./tasks/dev/`
- Production packaged desktop builds still store data in Tauri AppData
- `pnpm tauri:dev` deliberately uses the dev Hono backend/profile rather than installed AppData

Boolean environment variables accept only `true` or `false` after trimming and case normalization. Values such as `1`, `0`, `yes`, and empty strings are rejected so malformed security configuration fails closed.

### 4. Set Up the Database

```bash
pnpm db:migrate
```

This privately creates the SQLite directory/database and runs all migrations for the active profile. With the default repo dev profile, that is `./data/dev/junban.db`. On POSIX the Node path enforces `0700` directories and `0600` database/WAL/SHM files even under umask `022`; existing owned paths are repaired. Do not pre-create the directory with broad modes.

When an existing file has pending repository migrations, Junban first creates and validates a consistent snapshot under `<DB directory>/backups/` and retains the newest three. Packaged upgrades do the same before converting a published legacy sql.js `__junban_web_migrations` journal into Drizzle's native journal, even when the legacy journal is already current and no DDL remains. Junban strictly reads the staged metadata and exact SQL inventory once, validates both standard database journals as canonical prefixes, then uses that immutable snapshot for authorization and execution. After backup, one `BEGIN IMMEDIATE` transaction re-reads both journals before any handoff or suffix SQL. An absent or empty native journal can recover only from a valid web prefix; a healthy native prefix may extend an older web prefix. Missing, malformed, unknown, future, duplicate, out-of-order, gapped, or conflicting authority blocks startup with recovery guidance. Junban does not guess from existing tables or re-read replaced migration resources. A resource or backup failure aborts before handoff or migration. Use `pnpm cli -- recovery list --db /absolute/path/to/junban.db` to inspect snapshots plus restore marker/lock state, and `pnpm cli -- recovery restore <snapshot> --db /absolute/path/to/junban.db` only after stopping every process and copying the live database set. The restore command acquires a per-database owner lock before marker recovery; startup and migrations honor it, fail closed after a bounded wait for a live owner, and reclaim it only after proving a killed/PID-reused owner stale. The marked protocol still moves main/WAL/SHM aside together so crash recovery finishes before SQLite opens. See [Troubleshooting](TROUBLESHOOTING.md#sqlite-migration-or-startup-failure) before restoring.

### 5. Run the Dev Server

Protected development APIs also require an operator-chosen token. Generate one in your shell, keep that shell open, and start Vite:

```bash
export API_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
pnpm dev
```

The app is now running at `http://localhost:5173` with hot module replacement (HMR). For browser/source runs, open **Settings > Data > Server Connection**, choose **Remote server**, enter `http://localhost:5173` and the value of `API_TOKEN`, save, and reload. `pnpm dev:full` uses the same browser credential flow. `pnpm tauri:dev` is deliberately narrower: it hides arbitrary Remote Server URLs, stays on the local Hono dev backend/profile selected by `VITE_USE_BACKEND=true`, and exposes only a token field for that fixed backend. Paste the same `API_TOKEN`, save, and reload. The token is never embedded in Vite client assets.

### 6. Remote Server Mode For Trusted Devices

Junban can run as an always-on Remote Server for power users. This is centralized single-owner remote access: one host owns the backend and storage, and every client device talks to that host. It is not offline multi-device sync, peer-to-peer sync, conflict resolution, collaboration, or per-user authorization.

Recommended host setup on the always-on machine:

```bash
pnpm share:host -- --host <tailnet-name-or-lan-ip>
pnpm build
pnpm share:host:start
```

`pnpm share:host` writes `.env.remote-server.local`, which is ignored by git, generates or reuses a long `API_TOKEN`, sets `API_HOST=0.0.0.0`, configures `API_ALLOWED_HOSTS`, and defaults to `API_SERVE_FRONTEND=true` so the API and built frontend can share one port. It also selects the packaged AppData `ASF Junban/server/junban.db` and the same single-owner authority used by the desktop app. Close the packaged app before `share:host:start`; starting either surface while the other owns the database fails closed. The helper creates or repairs its config as `0600` on POSIX and refuses a symlink target. It rejects legacy `VITE_API_TOKEN` configuration; remove that old build-time variable and rebuild so no previously embedded full-admin token remains in static assets. Use `--origin <origin>` when a separate browser frontend origin must call the API, `--no-serve-frontend` for API-only hosting, and `--reset-token` to rotate the shared remote-access token.

Source-run client setup on another development machine:

```bash
pnpm share:client -- --url http://<tailnet-name-or-lan-ip>:4822
pnpm dev
```

`pnpm share:client` writes only `VITE_API_URL` and `VITE_USE_BACKEND=true` to `.env.local`. It never writes a token. After the source-run browser app loads, Settings > Data shows the effective `VITE_API_URL` as an environment-managed, read-only Remote Server URL; paste the host token there and save it to that browser's runtime `localStorage`. The local/remote selector is intentionally unavailable while the env URL controls requests. To return to local data, remove `VITE_API_URL` and `VITE_USE_BACKEND` from `.env.local` (or the shell source that defines them), restart Vite, and reload Junban. Every Tauri runtime hides and ignores arbitrary Remote Server configuration. Production packaged Tauri uses only its verified token-protected loopback server and server-owned AppData SQLite. `pnpm tauri:dev` instead stays pinned to the repository's local Hono backend and `./data/dev/junban.db`; its token-only control cannot select another host, so it is not a Remote Server client.

For one-port hosting, open `http://<tailnet-name-or-lan-ip>:4822`. For Tailscale, use the host's Tailnet IP or MagicDNS name. For a separate frontend origin, set `API_ALLOWED_ORIGINS` to that exact origin, for example `http://192.168.1.20:5173` or `http://junban.tailnet.ts.net:5173`. If clients reach the API with a LAN IP, MagicDNS name, or reverse-proxy hostname, that host must appear in `API_ALLOWED_HOSTS` so Host validation can distinguish expected private access from DNS-rebinding attempts.

For development on a trusted LAN where you intentionally want both the API and Vite frontend on all interfaces, `pnpm dev:lan` still exists. Set a long `API_TOKEN` first; the server refuses non-loopback binds without it.

Security model:

- Prefer Tailscale, WireGuard, or private HTTPS. Plain HTTP on a LAN exposes task data and the bearer token to that network.
- Treat the shared `API_TOKEN` as full administrator access, including plugin/admin API actions. Anyone with the token can read and modify Junban data.
- `VITE_API_TOKEN` is no longer a supported client configuration. If it was ever set, remove it and run `pnpm build` again before serving the frontend.
- `/api/session-token`, `API_LOCAL_DEV_SESSION`, and `API_ALLOW_UNAUTHENTICATED_LAN` were removed. Socket addresses, Host/origin values, and forwarding headers never establish local-user identity or mint credentials.
- Do not expose `API_HOST=0.0.0.0` to the public internet without HTTPS, an `API_TOKEN`, and a reverse proxy or firewall policy.

### 7. Create Your First Task

Open the app in your browser. You should see the inbox view. Type a task in the input field:

```
buy milk tomorrow at 3pm p1 #groceries +shopping
```

Press Enter. The task is created with:

- Title: "buy milk"
- Due: tomorrow at 3:00 PM
- Priority: P1 (highest)
- Tag: groceries
- Project: shopping (auto-created)

## Using the CLI

`pnpm cli` runs against the repository **dev** profile (alongside other `pnpm` dev backend commands). It does **not** automatically open packaged desktop AppData. The installed release binary `junban` uses daily/`DB_PATH` defaults you configure—see [CLI.md](../backend/CLI.md#install-the-released-cli).

```bash
# Human task commands (dev profile via pnpm cli)
pnpm cli add "review PR by Friday p2 #dev"
pnpm cli list
pnpm cli list --today
pnpm cli list --project=work
pnpm cli done <task-id>
pnpm cli edit <task-id> --priority=1
pnpm cli delete <task-id>

# Shared ToolRegistry surfaces (JSON on stdout; logs on stderr)
pnpm cli -- tools --json
pnpm cli -- create-task --title "Ship docs" --priority 2
pnpm cli -- tool call query_tasks --input-json '{"status":"pending"}'
```

Discover tools with `junban tools` / `pnpm cli -- tools` rather than memorizing counts. Plugin tools are exact-call only after activation. Full grammar, packaging, and storage isolation: [CLI.md](../backend/CLI.md). Combined agent skill: [junban skill](../../.agents/skills/junban/SKILL.md).

## Development Commands

`package.json` is the canonical script list. This annotated list mirrors the common development and verification commands used in this repository:

```bash
pnpm dev             # Start token-protected inline API + Vite under the dev profile
pnpm dev:full        # Start token-protected Hono API + Vite on localhost
pnpm dev:lan         # Start standalone API plus Vite frontend on LAN interfaces
pnpm server          # Start standalone API on localhost (API_TOKEN protects routes)
pnpm server:lan      # Start standalone API on LAN interfaces
pnpm share:host      # Write Remote Server host env with API_TOKEN and allowed hosts
pnpm share:host:start  # Start the configured one-port Remote Server host
pnpm share:client    # Write source-run client env pointing at a Remote Server URL
pnpm build           # Build for production and verify emitted semantic-theme CSS fallbacks
pnpm build:desktop-server # Stage the host-target Node 22/Hono runtime after pnpm build
pnpm test:desktop-server  # Smoke-test only the staged runtime with disposable private data
pnpm test:tauri-bundle-resources # Unit-test portable final-package resource discovery/validation
pnpm test:unified-desktop-runtime # Phase 4 staged acceptance (run after prepare:tauri-desktop-server)
pnpm start           # Preview production build
pnpm lint            # Run ESLint
pnpm lint:fix        # Fix lint issues
pnpm format          # Format source/test/root TS, JS, and JSON files
pnpm format:check    # Check formatting
pnpm docs:check      # Validate docs ownership targets and markdown links
pnpm typecheck       # TypeScript type checking
pnpm test            # Run tests
pnpm test:packaged-runtime  # Verify packaged authority, renderer gate, credentials, and restart integration
pnpm test:direct-runtime  # Characterize the internal direct-service/sql.js harness
pnpm test:watch      # Run tests in watch mode
pnpm test:coverage   # Run tests with coverage
pnpm test:e2e        # Run full end-to-end tests with Playwright
pnpm test:e2e:accessibility # Run the focused axe + semantic accessibility gate
pnpm test:e2e:smoke  # Run the CI smoke subset, including accessibility
pnpm test:perf       # Run Playwright performance-budget checks
pnpm measure:markdown-transactions # Enforce Markdown refresh/transaction scaling budgets (also runs in performance CI)
pnpm check           # Run lint + format:check + docs:check + workflow pin check + typecheck + test
pnpm check:ci        # Run pnpm check + coverage + smoke e2e + npm audits + build
pnpm check:full      # Run check:ci plus the performance e2e suite
pnpm db:generate     # Generate a new migration after schema change
pnpm db:migrate      # Apply migrations to the dev-profile database by default
pnpm cli             # Run CLI companion against the dev-profile database
pnpm cli -- storage migrate --source /vault --destination /new/junban.db --dry-run # Validate full Markdown migration without active-storage bootstrap
pnpm cli -- recovery list --db /path/to/junban.db  # List snapshots without bootstrapping app storage
pnpm mcp             # Start MCP server against the dev-profile database
pnpm tauri:dev       # Run desktop app in dev mode with isolated dev-profile data
pnpm tauri:build     # Build resource-complete desktop packages (requires Rust)
pnpm plugin:create   # Scaffold a plugin
```

The standalone `server` commands run the executable `src/server.ts`; reusable tests and integrations should import `createServerApplication()` or `createServerApp()` from `src/server-app.ts` instead. Injected services are borrowed and neither factory tears down the shared plugin/event runtime; both forms retain an idempotent app-local `dispose()` handle. Code that bootstraps services must retain the separate owned handle from `createServerRuntime()` and dispose it exactly once. Importing the application factory never opens a port, installs signal/fatal handlers, or exits the process.

On `SIGINT` or `SIGTERM`, repeated signals join one shutdown. The executable first stops accepting work and gives active requests up to 5 seconds to drain. Only a successful drain callback permits runtime/plugin disposal, which has its own 11-second budget (longer than the configured 10-second plugin unload timeout). If request drain times out or fails, the executable logs the failed phase and forces a failure exit without unloading plugins or clearing shared events, because an active handler may still be borrowing those services. A 17-second final deadline guards the normal drain-and-disposal sequence. Structured logs identify `request-drain`, `runtime-disposal`, or `final-deadline` failures and include each applicable budget; disposal errors after a confirmed drain also exit with failure.

### Active packaged desktop-server artifact

After `pnpm build`, `pnpm build:desktop-server` stages `.desktop-server/<rust-target>/` with a target-suffixed Node 22 executable, bundled server and built-ins, frontend, migrations, registry seed, minimal `better-sqlite3` runtime, and a bytewise-sorted SHA-256 manifest. The builder defaults to the native host target. Cross-target CI must provide `--target`, `--node`, `--addon`, `--node-version`, `--node-abi`, `--addon-abi`, `--node-platform`, and `--node-arch` after the package script's `--` separator; mismatches fail rather than silently packaging host binaries. `pnpm test:desktop-server` starts only those staged files against mode-`0700` disposable cache data and verifies readiness, HTTP/API/frontend behavior, SQLite migrations, explicit drain, parent-EOF drain, and pre-storage protocol rejection.

Ordinary Tauri builds use `beforeBuildCommand` to run `scripts/build-tauri-hook.mjs`, which builds the frontend, rebuilds/stages the effective target's server artifact, and verifies it; `beforeBundleCommand` verifies the exact staged resource again. The secretless release workflow keeps Tauri hooks disabled and performs the same build, `prepare:tauri-desktop-server --target ...`, staged smoke, unified/packaged runtime harnesses, target-native Rust gates, and verification as explicit reviewed steps before Tauri. After packaging, `pnpm verify:tauri-bundle-resources --target <rust-target> --bundle <package-or-app>` verifies exactly one manifest-checked artifact in a Linux DEB, pre-DMG macOS `.app`, or Windows NSIS setup executable; it does not claim MSI verification. `pnpm test:unified-desktop-runtime` is the deterministic Phase 4 staged acceptance harness: it requires that prepared target-native artifact (and fails clearly if absent), uses private disposable non-`/tmp` data, and never starts Tauri or uses live AppData. It exercises staged sidecar parent-EOF cleanup/relaunch, hosted Host/origin/token rotation, two authenticated HTTP clients, a real sql.js-image cutover and explicitly acknowledged rollback, and the complete-backup native-runtime-file boundary. The harness models the autostart boundary as a private fixture file; actual OS autostart and Tauri/window containment remain release-matrix evidence. Packaged startup then verifies protocol/build/manifest/mode/ABI contracts before spawn and resolves the server-owned AppData namespace. Generated executable/addon trees remain ignored build output. The `JUNBAN_DESKTOP_SIDECAR*` and `JUNBAN_DESKTOP_*` environment names are private parent/child protocol inputs, not supported operator configuration; do not add them to `.env` or normal server launch commands.

Vite dependency pre-bundling intentionally overrides only the incompatible edge of Vite 6's default target set: `safari14` becomes `safari14.1`, while `chrome87`, `edge88`, `es2020`, and `firefox78` remain unchanged. With the pinned esbuild 0.28, removing the override reproducibly stops `pnpm dev:full` before startup with `Transforming destructuring ... (safari14) is not supported yet`; direct esbuild probes and a clean Vite cache show Safari 14 fails while Safari 14.1 starts successfully. Do not broaden this back to `esnext`.

Install Chromium once with `pnpm exec playwright install chromium` before running browser tests locally. The accessibility gate is documented in [ACCESSIBILITY.md](ACCESSIBILITY.md), including its no-exception axe policy and full scan evidence.

Playwright specs that use the shared E2E setup freeze browser time to a fixed mid-month date through `tests/e2e/helpers.ts`; use the helper date functions there for focused date-sensitive tests instead of ambient wall-clock dates. `setupPage()` acquires the authenticated local API session before app navigation and calls the test-only loopback reset, which clears E2E-owned tasks/projects/tags, writable settings and saved filters, plugin approvals, plugin settings, and active plugin runtime state. Optional built-in views must then be activated with the plugin approval helpers instead of legacy feature flags. The API server clock is not frozen, so reuse helpers such as `completeTaskViaApi()` when asserting server-generated timestamps. For PR verification recipes, smoke/full E2E strategy, and single-test commands, see [CONTRIBUTING.md](CONTRIBUTING.md#testing).

Playwright uses the server-backed `dev:full` path; it does not launch a packaged Tauri binary. Run `pnpm test:packaged-runtime` for authority cutover, exclusive ownership, renderer import gating, runtime credentials, and controlled restart coverage, plus `cargo test --manifest-path src-tauri/Cargo.toml` for the native manager/recovery layer. Release GitHub runners execute those gates natively for Linux x64, macOS Intel/ARM64, and Windows x64/ARM64; the Windows ARM64 runner remains preview. `v2.0.7` run `30230788946` passed all five unsigned native rows and two signer rows, but three host-tooling signer rows failed; a complete all-green signed v2.0.8 matrix remains pending. `pnpm test:direct-runtime` retains the separate internal sql.js direct-service flush/dispose/recreate harness. All use disposable storage and never read repo development or installed desktop data.

## Using the MCP Server

The MCP server lets external AI agents (Claude Desktop, personal assistants, other apps) manage your tasks over the Model Context Protocol. It is **source-checkout launched** (`pnpm mcp`); there is no packaged `junban mcp` command. `pnpm mcp` uses the **dev** profile and does not automatically share packaged AppData or an installed CLI database.

```bash
pnpm mcp
# or: pnpm --dir /absolute/path/to/junban mcp
```

Prefer `tools/list` before calling tools. Static today/overdue resources use the **UTC** calendar day. Same ToolRegistry as the CLI catalog—see [MCP.md](../backend/MCP.md) and the [junban skill](../../.agents/skills/junban/SKILL.md).

### Claude Desktop Integration

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "junban": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/junban", "mcp"]
    }
  }
}
```

Restart Claude Desktop. You can now ask Claude to manage your tasks:

- "Create a task to review the PR by Friday"
- "What's on my plate today?"
- "Mark the groceries task as done"

### Custom Agent Integration

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "pnpm",
  args: ["--dir", "/path/to/junban", "mcp"],
});
const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(transport);

// Call tools, read resources, use prompts
await client.callTool({ name: "create_task", arguments: { title: "Hello from MCP" } });
```

See [MCP documentation](../backend/MCP.md) for the full tool, resource, and prompt reference.

## Building the Desktop App (Optional)

Requires Rust and Tauri CLI (see [Prerequisites](#prerequisites)).

```bash
# Development
pnpm tauri:dev

# Build distributable
pnpm tauri:build
```

Produces platform-specific installers in `src-tauri/target/release/bundle/` when no explicit target is supplied; explicit-target output is under `src-tauri/target/<rust-target>/release/bundle/`. On Linux, run `./install.sh --desktop` rather than copying `target/.../release/asf-junban`: the bare executable omits required bundled desktop-server resources.

Packaged installers and the source-built AppImage use Tauri AppData rather than the repo's dev-profile or source-web paths, so you can keep a stable daily-use install alongside active development or source-web data.

If you want to override the defaults in `.env`, leave `DB_PATH` and `MARKDOWN_PATH` commented out unless you intentionally want a custom location. Use a dedicated per-user directory: on POSIX Junban repairs Node-owned storage roots to `0700`, while on Windows ACL inheritance remains OS-managed. For a cross-account shared Markdown vault only, set `JUNBAN_MARKDOWN_PRIVATE=false` and configure group permissions/ACLs yourself.

## Working with Plugins

### Installing a Plugin

Place plugin directories in `plugins/`:

```bash
plugins/
└── my-plugin/
    ├── manifest.json
    └── index.mjs
```

Restart the dev server. The plugin appears in Settings > Extensions.

### Creating a Plugin

See [Plugin API](../plugins/API.md) for the full API reference and [Plugin Examples](../plugins/EXAMPLES.md) for walkthroughs.

Quick start:

```bash
mkdir -p plugins/my-plugin
```

Create `plugins/my-plugin/manifest.json`:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "Does something cool",
  "main": "index.mjs",
  "minJunbanVersion": "1.0.0",
  "permissions": ["commands"]
}
```

Create `plugins/my-plugin/index.mjs`:

```javascript
export default class MyPlugin {
  async onLoad() {
    this.app.commands.register({
      id: "my-plugin:hello",
      name: "Say Hello",
      callback: () => alert("Hello!"),
    });
  }

  async onUnload() {}
}
```

You can also scaffold the same structure with `pnpm plugin:create my-plugin`.

## Troubleshooting

See the canonical [Troubleshooting guide](TROUBLESHOOTING.md) for SQLite migration backup/restore, corruption/open diagnostics, packaged Tauri recovery, and Markdown recovery. Do not delete a database to address a startup error: preserve the file and diagnostics first.

### Onboarding cannot finish

If the first-run onboarding finish step fails because the server connection is not configured, the wizard offers **Open Server Connection settings**. This suspends onboarding without marking it complete and opens Settings > Data. A fresh local browser focuses **Remote server**, the first required action before entering the server URL and token; when a remote or fixed Tauri-development connection already exposes its token input, that input receives focus instead (see [Remote Server Mode](#6-remote-server-mode-for-trusted-devices)). Closing Settings restores the wizard so you can retry setup, and later normal Settings openings return to their standard focus behavior. The token is entered only in Settings > Data and is never embedded in client assets.

### Port already in use

Edit `PORT` in `.env` or kill the process using port 5173:

```bash
lsof -i :5173 | grep LISTEN
kill <PID>
```

### pnpm install fails

```bash
# Clear pnpm cache and retry
pnpm store prune
rm -rf node_modules
pnpm install
```

### TypeScript errors after pulling

```bash
# Regenerate types
pnpm typecheck
# If schema changed, re-migrate
pnpm db:migrate
```
