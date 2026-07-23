<div align="center">

<img src="public/images/logo.svg" alt="Junban logo" width="80" />

<em>Junban logo</em>

# ASF Junban

**A local-first task manager for focused work—simple to start, powerful when needed.**

No account, tracking, or mandatory cloud. Your tasks stay on your machine.

[Install](#install-and-first-run) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Security](.github/SECURITY.md)

</div>

> **Release status:** the latest stable GitHub release is [v1.0.19](https://github.com/Artificial-Source/Junban/releases/tag/v1.0.19). The default [`developer`](https://github.com/Artificial-Source/Junban/tree/developer) branch is the source of the **next release**; its screenshots and documentation can describe unreleased work. Download stable packages from [GitHub Releases](https://github.com/Artificial-Source/Junban/releases/latest).

<a href="screenshots/today-light.png"><img src="screenshots/today-light.png" alt="Junban Today view in light theme showing prioritized work, projects, tags, and scheduled tasks" width="100%" /></a>

*Today — organize the work that matters now.*

## A task manager that stays yours

Junban pairs fast daily task management with optional power when you need it:

- Capture dates, priorities, projects, tags, and recurrence in plain language.
- Plan in Today, project boards, Calendar, Matrix, and productivity views.
- Keep data local in SQLite; choose optional AI, voice, and plugins on your terms.
- Work from the desktop app, a hosted browser on your Tailnet, the CLI, or an MCP server.

### A current visual tour

<table>
  <tr>
    <td width="50%"><a href="screenshots/task-detail-dark.png"><img src="screenshots/task-detail-dark.png" alt="Junban task detail dialog in dark theme with a description, subtasks, schedule, and task metadata" width="100%" /></a><br /><em>Task detail — plan work without leaving its context.</em></td>
    <td width="50%"><a href="screenshots/board-dark.png"><img src="screenshots/board-dark.png" alt="Junban project board in dark theme with Backlog, In Progress, and Done columns" width="100%" /></a><br /><em>Project board — move work through clear stages.</em></td>
  </tr>
  <tr>
    <td width="50%"><a href="screenshots/calendar-dark.png"><img src="screenshots/calendar-dark.png" alt="Junban Calendar Week view in dark theme for July 20–26 with scheduled tasks" width="100%" /></a><br /><em>Calendar — see commitments in time.</em></td>
    <td width="50%"><a href="screenshots/matrix-dark.png"><img src="screenshots/matrix-dark.png" alt="Junban Matrix in dark theme sorting tasks into Do First, Schedule, Delegate, and Eliminate" width="100%" /></a><br /><em>Matrix — prioritize by urgency and importance.</em></td>
  </tr>
  <tr>
    <td width="50%"><a href="screenshots/stats-dark.png"><img src="screenshots/stats-dark.png" alt="Junban Productivity view in dark theme showing completion trends and task statistics" width="100%" /></a><br /><em>Productivity — review momentum and completed work.</em></td>
    <td width="50%"><a href="screenshots/hosted-access-dark.png"><img src="screenshots/hosted-access-dark.png" alt="Real packaged Junban Settings Data screen in dark theme showing hosted web access status and a synthetic allowed hostname" width="100%" /></a><br /><em>Hosted access — captured from an isolated packaged desktop runtime, not a Vite simulation.</em></td>
  </tr>
</table>

## Install and first run

### Official desktop packages

Download the package for Windows, macOS, or Linux from [GitHub Releases](https://github.com/Artificial-Source/Junban/releases/latest). See the [current stable desktop package and architecture table](docs/guides/SETUP.md#current-stable-desktop-packages-v1019) before downloading; it distinguishes installable packages from CLI and updater metadata.

The same release includes `junban-cli.tgz` for terminal use. Follow the no-sudo [released CLI installation guide](docs/backend/CLI.md#install-the-released-cli) rather than treating it as a desktop package.

**Current v1.0.19 trust status:** its macOS package is not Apple-signed or notarized, and its Windows EXE is not Authenticode-signed. Gatekeeper or SmartScreen may show a trust prompt. Review the package source and release information before deciding whether to install; do not bypass your operating system's security protections. Future releases will publish their own checksums and trust-state labels—do not assume those are available for v1.0.19.

### Linux source installer

If you prefer building from a clone, use the source installer—never a curl-pipe-to-shell command:

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
./install.sh --desktop # builds and verifies the resource-complete AppImage
# or
./install.sh --web     # retains this checkout and serves the built UI plus loopback API
```

`--web` keeps private configuration and data and provides `junban-web status` and `junban-web token` for first-run connection. The canonical contract, prerequisites, data locations, and uninstall guidance are in [Setup](docs/guides/SETUP.md#linux-source-installer).

## One local database, optional hosted access

A packaged desktop install owns one server-backed AppData SQLite database. Its desktop window and an enabled hosted browser both use that same database through authenticated requests to Junban's bundled Hono server.

From **Settings > Data** in the main window, you can enable hosted web access, enter exact Tailnet/MagicDNS hostnames, rotate the full-admin token, and copy the displayed `tailscale serve --bg http://127.0.0.1:<port>` command. Junban only shows this guidance: it never installs, configures, or runs Tailscale. The server remains loopback-bound; closing Junban to the tray keeps hosting available, while explicit **Quit** stops it.

This packaged sharing model does not make source development profiles, the source CLI, or MCP automatically share packaged AppData. Read [Setup](docs/guides/SETUP.md#web-and-desktop-runtime-requirements) before configuring access.

## Data, privacy, and backup

- Junban works without an account or mandatory cloud service.
- AI, voice, and plugins are optional; configure only the providers and extensions you choose.
- **Complete backup** is a strict, versioned restoration format. It is separate from lossy task import/export, so use the right tool for the job.
- Read the [security model](docs/guides/SECURITY.md) and [storage/backup documentation](docs/backend/COMPLETE_BACKUP.md) for boundaries and recovery details.

## Interfaces and extensions

Use Junban where it fits your workflow:

- **Desktop app** for the complete local experience and optional hosted access.
- **Hosted browser** for authenticated access from allowed Tailnet/MagicDNS hosts.
- **CLI** and **MCP server** for terminal and agent workflows; install the released CLI with the [CLI guide](docs/backend/CLI.md#install-the-released-cli).
- **Plugins** for trusted local extensions; see the [Plugin API](docs/plugins/API.md).
- **Optional AI and voice** features, documented in the [AI](docs/backend/AI.md) and [voice](docs/backend/VOICE.md) guides.

## Development

Junban web-only development supports Node.js 22+, pnpm 10+, and TypeScript. Desktop/repository desktop work requires Node.js 22.x because its packaged server artifact uses Node ABI 127. Clone the repository, install dependencies, then follow [Setup](docs/guides/SETUP.md) for environment, database, desktop, and API-token configuration.

```bash
corepack enable
pnpm install
pnpm dev
```

Common checks:

```bash
pnpm check
pnpm test:e2e:smoke
pnpm build
```

The next-release API and idempotency contract is intentionally documented outside this public overview; consult the [API layer guide](docs/frontend/API_LAYER.md) and [Unreleased changelog](CHANGELOG.md#unreleased) when developing against `developer`.

## Docs, community, and security

- [Documentation index](docs/README.md)
- [Setup](docs/guides/SETUP.md) and [release process](docs/guides/RELEASES.md)
- [Contributing](CONTRIBUTING.md) and the detailed [contributor guide](docs/guides/CONTRIBUTING.md)
- [Ask a question or get support](.github/SUPPORT.md)
- [Report a vulnerability privately](.github/SECURITY.md)
- [Roadmap](docs/planning/ROADMAP.md)

## License

[MIT](LICENSE)
