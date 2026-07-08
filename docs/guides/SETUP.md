# Local Development Setup

Step-by-step guide to get ASF Junban running on your machine.

## Prerequisites

| Tool    | Version | Install                                                       |
| ------- | ------- | ------------------------------------------------------------- |
| Node.js | 22+     | [nodejs.org](https://nodejs.org/) or `nvm install 22`         |
| pnpm    | 10+     | `corepack enable && corepack prepare pnpm@10.29.1 --activate` |
| Git     | 2.x     | [git-scm.com](https://git-scm.com/)                           |

Junban depends on native Node packages such as `better-sqlite3`. Prebuilt binaries usually install automatically, but local compilation requires native build tools:

- Linux: Python 3, `make`, and a C/C++ compiler such as `g++`
- macOS: Xcode Command Line Tools (`xcode-select --install`)
- Windows: Visual Studio Build Tools with the Desktop development workload

### Optional (for desktop app)

| Tool                   | Version       | Install                                                       |
| ---------------------- | ------------- | ------------------------------------------------------------- |
| Rust                   | latest stable | [rustup.rs](https://rustup.rs/)                               |
| Tauri system libraries | Tauri v2      | [Tauri prerequisites](https://tauri.app/start/prerequisites/) |

Rust and Tauri system libraries are only needed if you want to build the desktop app. The web UI runs without them. You do not need to install a global Tauri CLI; the repo uses the local `@tauri-apps/cli` package through `pnpm` scripts.

## Setup

### 1. Clone the Repository

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
```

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

The defaults work out of the box. Edit `.env` if you want to change:

- `JUNBAN_PROFILE` — storage profile (`daily` by default; repo dev commands use `dev` automatically)
- `DB_PATH` — where the SQLite database is stored (default: `./data/junban.db`)
- `STORAGE_MODE` — `sqlite` (default) or `markdown`
- `LOG_LEVEL` — `debug`, `info`, `warn`, `error`
- `API_HOST` / `API_PORT` — standalone API bind address and port for server-backed use
- `API_TOKEN` — bearer token for self-hosted/non-loopback API access; loopback source runs bootstrap a per-run HttpOnly cookie token when this is omitted
- `JUNBAN_SECRET_KEY` / `JUNBAN_SECRET_KEY_FILE` — optional protected key material for `enc:v2` AI credential encryption
- `API_ALLOWED_ORIGINS` — comma-separated browser origins allowed to call the API directly
- `API_ALLOWED_HOSTS` — comma-separated Host header names allowed for LAN/Tailnet/reverse-proxy access

Repo-run development commands automatically use the `dev` profile, which keeps local testing data separate from your packaged desktop install. By default that means:

- `pnpm dev:full`, `pnpm server`, `pnpm db:migrate`, `pnpm cli`, `pnpm mcp`, and `pnpm tauri:dev` use `./data/dev/junban.db`
- `STORAGE_MODE=markdown` in those same commands uses `./tasks/dev/`
- Packaged desktop builds still store data in Tauri AppData

### 4. Set Up the Database

```bash
mkdir -p data/dev
pnpm db:migrate
```

This creates the SQLite database and runs all migrations for the active profile. With the default repo dev profile, that is `./data/dev/junban.db`.

### 5. Run the Dev Server

```bash
pnpm dev
```

The app is now running at `http://localhost:5173` with hot module replacement (HMR).

### 6. Share on LAN or Tailnet

Junban can run as an always-on self-hosted server for power users. This is a centralized server-backed mode, not offline multi-device replication: every client talks to the storage on the machine running the backend.

For development on your LAN, run both the API and Vite frontend on all interfaces:

```bash
pnpm dev:lan
```

Open `http://<server-ip>:5173` from another device. The API also listens on port `4822`; the Vite frontend is the intended entry point and proxies `/api` to it.

For a backend-only server that other frontends can connect to from Settings > Data > Server Connection:

```bash
pnpm server:lan
```

Set `API_TOKEN` in your `.env` first, or use the portable direct form if you need to pass it inline. The server refuses to bind to non-loopback hosts such as `0.0.0.0` without `API_TOKEN`; `API_ALLOW_UNAUTHENTICATED_LAN` no longer disables authentication.

```bash
node scripts/run-with-profile.mjs dev API_HOST=0.0.0.0 API_TOKEN="use-a-long-random-token" node --import tsx src/server.ts
```

Then enter `http://<server-ip>:4822` or `http://<server-ip>:4822/api` in the frontend settings. Use the same `API_TOKEN` as the access token. The settings test calls a read-only API endpoint and verifies both reachability and the token.

For one-port self-hosting of a production build:

```bash
pnpm build
node scripts/run-with-profile.mjs dev API_HOST=0.0.0.0 API_TOKEN="use-a-long-random-token" API_SERVE_FRONTEND=true node --import tsx src/server.ts
```

Open `http://<server-ip>:4822`. The Hono server serves the built frontend and `/api` from the same origin.

For Tailscale, use the same commands and browse to the server's Tailnet IP or MagicDNS name. For a separate frontend origin, set `API_ALLOWED_ORIGINS` to that exact origin, for example `http://192.168.1.20:5173` or `http://junban.tailnet.ts.net:5173`. If clients reach the API with a LAN IP, MagicDNS name, or reverse-proxy hostname, add that host to `API_ALLOWED_HOSTS` so Host validation can distinguish expected local access from DNS-rebinding attempts.

Do not expose `API_HOST=0.0.0.0` to the public internet without HTTPS, an `API_TOKEN`, and a reverse proxy or firewall policy. The token is a shared secret, not a user account system.

`API_ALLOW_UNAUTHENTICATED_LAN=true` is retained only as a legacy environment knob and does not bypass the authentication requirement. Use an explicit `API_TOKEN` for all LAN, Tailnet, and reverse-proxy access.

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

The CLI companion shares the same database as the web UI.

```bash
# Add a task
pnpm cli add "review PR by Friday p2 #dev"

# List tasks
pnpm cli list
pnpm cli list --today
pnpm cli list --project=work

# Complete a task
pnpm cli done <task-id>

# Edit a task
pnpm cli edit <task-id> --priority=1

# Delete a task
pnpm cli delete <task-id>
```

## Development Commands

`package.json` is the canonical script list. This annotated list mirrors the common development and verification commands used in this repository:

```bash
pnpm dev             # Start browser dev server under the isolated dev profile
pnpm dev:full        # Start standalone API plus Vite frontend on localhost
pnpm dev:lan         # Start standalone API plus Vite frontend on LAN interfaces
pnpm server          # Start standalone API on localhost
pnpm server:lan      # Start standalone API on LAN interfaces
pnpm build           # Build for production
pnpm start           # Preview production build
pnpm lint            # Run ESLint
pnpm lint:fix        # Fix lint issues
pnpm format          # Format source/test/root TS, JS, and JSON files
pnpm format:check    # Check formatting
pnpm docs:check      # Validate docs ownership targets and markdown links
pnpm typecheck       # TypeScript type checking
pnpm test            # Run tests
pnpm test:watch      # Run tests in watch mode
pnpm test:coverage   # Run tests with coverage
pnpm test:e2e        # Run full end-to-end tests with Playwright
pnpm test:e2e:smoke  # Run the CI Playwright smoke subset (inbox, today, closure-smoke)
pnpm test:perf       # Run Playwright performance-budget checks
pnpm check           # Run lint + format:check + docs:check + typecheck + test
pnpm check:ci        # Run pnpm check + coverage + smoke e2e + npm audits + build
pnpm check:full      # Run check:ci plus the performance e2e suite
pnpm db:generate     # Generate a new migration after schema change
pnpm db:migrate      # Apply migrations to the dev-profile database by default
pnpm cli             # Run CLI companion against the dev-profile database
pnpm mcp             # Start MCP server against the dev-profile database
pnpm tauri:dev       # Run desktop app in dev mode with isolated dev-profile data
pnpm tauri:build     # Build desktop app binary (requires Rust)
pnpm plugin:create   # Scaffold a plugin
```

Playwright specs that use the shared E2E setup freeze browser time to a fixed mid-month date through `tests/e2e/helpers.ts`; use the helper date functions there for focused date-sensitive tests instead of ambient wall-clock dates. The API server clock is not frozen, so reuse helpers such as `completeTaskViaApi()` when asserting server-generated timestamps. For PR verification recipes, smoke/full E2E strategy, and single-test commands, see [CONTRIBUTING.md](CONTRIBUTING.md#testing).

## Using the MCP Server

The MCP server lets external AI agents (Claude Desktop, personal assistants, other apps) manage your tasks over the Model Context Protocol.

```bash
pnpm mcp
```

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

Produces platform-specific installers in `src-tauri/target/release/bundle/`.

Packaged installers use Tauri AppData rather than the repo's dev-profile paths, so you can keep a stable daily-use install alongside active development.

If you want to override the defaults in `.env`, leave `DB_PATH` and `MARKDOWN_PATH` commented out unless you intentionally want a custom shared location.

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

### Database errors on startup

```bash
# Delete only the dev-profile database and re-migrate
rm -f data/dev/junban.db
mkdir -p data/dev
pnpm db:migrate
```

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
