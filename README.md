<div align="center">

<img src="public/images/logo.svg" alt="Junban logo" width="80" />

# ASF Junban

**A local-first task manager with AI, voice, and plugins.**<br />
Fast for everyday task management, flexible when you need more power,<br />
and private by default because your data stays on your machine.

No accounts. No tracking. No mandatory cloud.

<p>
  <a href="https://github.com/Artificial-Source/Junban">Home</a> &nbsp;&middot;&nbsp;
  <a href="docs/guides/SETUP.md">Setup</a> &nbsp;&middot;&nbsp;
  <a href="docs/guides/ARCHITECTURE.md">Architecture</a> &nbsp;&middot;&nbsp;
  <a href="docs/guides/PERFORMANCE.md">Performance</a> &nbsp;&middot;&nbsp;
  <a href="docs/guides/RELEASES.md">Releases</a> &nbsp;&middot;&nbsp;
  <a href="docs/plugins/API.md">Plugin API</a> &nbsp;&middot;&nbsp;
  <a href="docs/planning/ROADMAP.md">Roadmap</a>
</p>

[![CI](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml/badge.svg)](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Artificial-Source/Junban?style=social)](https://github.com/Artificial-Source/Junban/stargazers)

An open-source project by the [AI Strategic Forum (ASF)](https://github.com/Artificial-Source) community.

</div>

---

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/today-dark.png" />
  <img src="screenshots/today-light.png" alt="Junban Today view showing release tasks, priorities, projects, and tags" width="100%" />
</picture>

<details>
<summary>More screenshots</summary>

<table>
  <tr>
    <td width="50%"><img src="screenshots/inbox-light.png" alt="Junban Inbox in light mode" width="100%" /></td>
    <td width="50%"><img src="screenshots/inbox-dark.png" alt="Junban Inbox in dark mode" width="100%" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/upcoming-dark.png" alt="Junban Upcoming view in dark mode" width="100%" /></td>
    <td width="50%"><img src="screenshots/calendar-dark.png" alt="Junban Calendar week view in dark mode" width="100%" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/matrix-dark.png" alt="Junban Matrix view in dark mode" width="100%" /></td>
    <td width="50%"><img src="screenshots/stats-dark.png" alt="Junban productivity stats in dark mode" width="100%" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/task-detail-dark.png" alt="Junban task detail dialog in dark mode" width="100%" /></td>
    <td width="50%"><img src="screenshots/settings-dark.png" alt="Junban settings appearance tab in dark mode" width="100%" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/command-palette-dark.png" alt="Junban command palette in dark mode" width="100%" /></td>
    <td width="50%"><img src="screenshots/today-dark.png" alt="Junban Today view in dark mode" width="100%" /></td>
  </tr>
</table>

</details>

## Install

### Desktop Release

Download the latest desktop release here:

<https://github.com/Artificial-Source/Junban/releases/latest>

Pick the file for your platform:

| Platform                | Download this file         |
| ----------------------- | -------------------------- |
| Windows                 | `.exe` installer or `.msi` |
| macOS (Apple Silicon)   | `.dmg` with `aarch64`      |
| macOS (Intel)           | `.dmg` with `x64`          |
| Linux (in-app updates)  | `.AppImage` with `amd64`   |
| Linux (Debian/Ubuntu)   | `.deb` with `amd64`        |
| Linux (Fedora/openSUSE) | `.rpm` with `x86_64`       |

Install notes:

- Windows: download the installer and open it.
- macOS: download the `.dmg`, open it, and move Junban to `Applications`.
- Linux: use the `.AppImage` if you want Settings -> About in-app updates. The `.deb` and `.rpm` packages install system-wide and should be updated manually from GitHub Releases or your package manager; replacing them can require an admin password.

Linux terminal download with the GitHub CLI:

```bash
# Portable AppImage with in-app updates
mkdir -p junban-release
gh release download --repo Artificial-Source/Junban --pattern '*amd64.AppImage' --dir junban-release --clobber
chmod +x ./junban-release/*amd64.AppImage
./junban-release/*amd64.AppImage

# Debian/Ubuntu package, updated manually
mkdir -p junban-release
gh release download --repo Artificial-Source/Junban --pattern '*amd64.deb' --dir junban-release --clobber
sudo apt install ./junban-release/*amd64.deb

# Fedora/openSUSE package, updated manually
mkdir -p junban-release
gh release download --repo Artificial-Source/Junban --pattern '*.rpm' --dir junban-release --clobber
sudo dnf install ./junban-release/*.rpm
```

If you do not use `gh`, download the same asset from the release page in your browser.

### Source Install For Linux

The source installer is for Linux users who want to build from a checkout instead of using a release asset:

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
chmod +x install.sh uninstall.sh
./install.sh --desktop
```

If your shell still reports a permission error, run the installer through Bash: `bash install.sh --desktop`.

Use `./install.sh --web` for the source-run web server launcher. The web launcher points at this checkout, so keep the repository directory after installing it.

## Why Junban

Most task managers force a tradeoff: simple but limited, or powerful but bloated. Junban is built to stay fast for everyday use while still giving you AI, voice, and extensibility when you want them.

- Capture tasks in plain English: `buy milk tomorrow 3pm p1 #groceries +shopping`
- Use an optional AI assistant that can work with your real tasks, projects, and schedule
- Talk instead of type with built-in voice features
- Extend the app with plugins instead of waiting for core features
- Keep your data local and portable with SQLite or Markdown storage
- Use the same core across the desktop app, API server, CLI, and MCP server

## Features

### Natural language input

Dates, priorities, tags, recurrence, and projects can be parsed from plain text.

```text
buy milk tomorrow 3pm p1 #groceries +shopping
finish report next friday p2 #work
call dentist 9am #health
```

### AI assistant

Junban includes an optional AI assistant with:

- Chat-driven task and project management
- Built-in tool calling for planning, querying, organization, and updates
- Pluggable providers, including cloud and local options
- Task-aware responses grounded in your actual Junban data

Nothing AI-related runs unless you configure it.

### Voice

Voice support includes speech-to-text, text-to-speech, and voice activity detection.

Current built-in providers include browser, hosted, and local model paths. See `docs/backend/VOICE.md` for the up-to-date provider matrix.

### Plugins

Junban has an Obsidian-style plugin system with:

- Manifest-based discovery
- Restricted plugin runtime
- Permission-gated APIs
- Commands, views, panels, settings, and AI extension points

Plugin author docs:

- `docs/plugins/API.md`
- `docs/plugins/EXAMPLES.md`

### Interfaces

- React desktop/web UI
- Standalone Hono API server
- Commander-based CLI
- MCP server for external AI agents

### API compatibility notice (unreleased 1.x)

The next 1.x release contains **breaking task API success-payload and success-status changes**. Task/resource creation and restoration use HTTP 201, relation removal uses 204, and bulk complete/update/delete now return compact `{ results, completionDelta }`, `{ results, updateDelta }`, or `{ results, deleteDelta }` envelopes instead of bare arrays or the previous delete object. See `docs/frontend/API_LAYER.md` for the exact typed contracts and migration details.

Explicit task `Idempotency-Key` values use `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>`. The issued-at value is Unix-epoch milliseconds and may be at most five minutes ahead of the server clock. Generate one with `generateOperationIdentity()` per logical action and retain it across uncertain retries; remote clients must use a synchronized clock and cryptographically secure nonce. Malformed/header-policy or too-far-future keys return `VALIDATION_ERROR`, `committed: false`, before work starts; see `docs/frontend/API_LAYER.md` for exact messages and generation guidance. `IDEMPOTENCY_OUTCOME_EXPIRED` means replay authority has expired; `IDEMPOTENCY_OUTCOME_UNVERIFIABLE` means the action may have committed but cannot safely be replayed; `IDEMPOTENCY_CAPACITY_EXCEEDED` is pre-commit; and `POST_COMMIT_DURABILITY_FAILED` means the change was applied and only persistence should be retried under the same identity. Task HTTP/Vite post-commit responses carry the exact committed value/delta needed for applied UI state and undo.

## Development

See `docs/guides/SETUP.md` for the full setup guide.

Prerequisites: Node.js 22+, pnpm 10+, Git, and native build tools for Node packages. Desktop builds also require Rust and Tauri system libraries. This repository is pnpm-first: use `pnpm`, `pnpm exec`, and `pnpm dlx` for local commands.

Quick start:

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
corepack enable
corepack prepare pnpm@10.29.1 --activate
pnpm install
cp .env.example .env
pnpm db:migrate
export API_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
pnpm dev
```

Repository Node/backend commands load root `.env` automatically and preserve exported shell values. Vite preserves its native precedence: true shell values, then local/mode-specific env files, then root `.env`. The `API_TOKEN` above can instead be placed in `.env`; enter it at runtime under **Settings > Data > Server Connection**. Browser/source-run protected APIs require this explicit operator credential; Junban does not bootstrap one from network metadata or embed one in client assets. A source client configured with `VITE_API_URL` shows that effective URL as environment-managed/read-only; remove it from the env source and restart Vite to return local. Tauri dev hides arbitrary server URLs and is pinned to the local Hono dev backend/profile, exposing only a token field for that fixed backend.

Useful commands (short list; `package.json` is canonical and `docs/guides/SETUP.md` has the annotated list):

```bash
pnpm dev
pnpm dev:full
pnpm dev:lan
pnpm server
pnpm share:host
pnpm share:host:start
pnpm share:client
pnpm build
pnpm test
pnpm test:coverage
pnpm test:e2e
pnpm test:e2e:smoke
pnpm docs:check
pnpm check
pnpm check:ci
pnpm tauri:dev
pnpm mcp
pnpm cli
```

Source-run dev commands use an isolated dev profile by default. Packaged desktop installs use one bundled Node/Hono owner for `ASF Junban/server/junban.db` in Tauri AppData; the renderer never owns that database. `pnpm share:host:start` intentionally serves the same AppData database and must not run at the same time as the packaged app.

## Tech Stack

| Area     | Choice                                                 |
| -------- | ------------------------------------------------------ |
| Runtime  | Node.js 22, TypeScript                                 |
| Frontend | React 19, Tailwind CSS 4, Vite 6                       |
| Desktop  | Tauri v2                                               |
| API      | Hono                                                   |
| Database | SQLite via better-sqlite3 and sql.js                   |
| ORM      | Drizzle                                                |
| AI       | Provider abstraction with cloud and local integrations |
| Voice    | Browser, hosted, and local adapters                    |
| CLI      | Commander.js                                           |
| Tests    | Vitest, Testing Library, Playwright                    |

## Docs

| Doc                           | Purpose                                 |
| ----------------------------- | --------------------------------------- |
| `docs/guides/SETUP.md`        | Local development setup                 |
| `docs/guides/ARCHITECTURE.md` | System architecture and data flow       |
| `docs/guides/RELEASES.md`     | Packaging and release workflow          |
| `docs/guides/CONTRIBUTING.md` | Contribution workflow                   |
| `docs/guides/SECURITY.md`     | Security model                          |
| `docs/frontend/API_LAYER.md`  | HTTP/direct API and idempotency contract |
| `docs/plugins/API.md`         | Plugin author reference                 |
| `docs/plugins/EXAMPLES.md`    | Plugin examples                         |
| `docs/planning/ROADMAP.md`    | Product roadmap                         |
| `AGENTS.md`                   | Quick-start for coding agents           |
| `CLAUDE.md`                   | Contributor and agent development guide |

## Contributing

See `docs/guides/CONTRIBUTING.md`. Open PRs against `developer`. Run `pnpm check` before opening a PR; use `pnpm check:ci` for release/security-risk changes.

## License

MIT
