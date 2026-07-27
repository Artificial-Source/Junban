<div align="center">

<img src="public/images/logo.svg" alt="Junban logo" width="80" />

<em>Junban logo</em>

# ASF Junban

**A local-first task manager for focused work—simple to start, powerful when needed.**

No account, tracking, or mandatory cloud. Your tasks stay on your machine.

[Install](#install-and-first-run) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Security](.github/SECURITY.md)

</div>

> **Source and release status:** this source is **v2.0.8**, the first public v2 candidate. The exact [v2.0.8 release page](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8) is the authority for whether its packages are public, and [`releases/latest`](https://github.com/Artificial-Source/Junban/releases/latest) identifies the current live release. Until that exact page is public, [v1.0.19](https://github.com/Artificial-Source/Junban/releases/tag/v1.0.19) remains the prior stable release. The immutable `v2.0.0` through `v2.0.7` tags were not published and have no packages. `v2.0.7` run `30230788946` passed Verify, CLI, and all five unsigned native build rows; Linux x64 and macOS ARM64 verified updater signatures against restored `4BCB` authority, then macOS Intel failed because the official Minisign macOS asset is ARM64-only and both Windows rows failed while GNU tar treated Tauri `.tgz` drive-letter paths as remote hosts. Its eight internal artifacts are non-reusable. Do not infer package availability from a tag or source tree.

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

Use the exact [v2.0.8 release page](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8) and [`releases/latest`](https://github.com/Artificial-Source/Junban/releases/latest) as live download authority. See the [v2.0.8 package and architecture matrix](docs/guides/SETUP.md#v208-source-and-release-package-matrix) before downloading; it distinguishes installable packages from CLI and updater metadata without assuming that unpublished assets exist.

When listed on the live release page, `junban-cli.tgz` is the separately installable terminal client. Follow the no-sudo [released CLI installation guide](docs/backend/CLI.md#install-the-released-cli) rather than treating it as a desktop package.

**v2.0.8 trust policy:** Tauri updater signatures are mandatory and are separate from OS code signing. The macOS channels are intentionally not Apple-signed or notarized, and the Windows channels are intentionally not Authenticode-signed. Gatekeeper or SmartScreen may show a trust prompt; do not bypass operating-system protections. Publication is gated on verified updater signatures, `SHA256SUMS`, an SPDX SBOM, and GitHub attestations. Those files and attestations are available only if the exact v2.0.8 release page publishes them; verify the live inventory before relying on any trust claim.

**v1.0.19-to-v2 is manual replacement, not an in-app update.** The v1.0.11–v1.0.19 tags embed unavailable A774 updater authority, so download the appropriate v2 package, replace the installed app manually, and verify a [Complete backup](docs/backend/COMPLETE_BACKUP.md) and retained data before and after replacement.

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

The v2 API and idempotency contract is intentionally documented outside this public overview; consult the [API layer guide](docs/frontend/API_LAYER.md) and [v2.0.8 changelog](CHANGELOG.md#208--2026-07-27) when integrating with Junban.

## Docs, community, and security

- [Documentation index](docs/README.md)
- [Setup](docs/guides/SETUP.md) and [release process](docs/guides/RELEASES.md)
- [Contributing](CONTRIBUTING.md) and the detailed [contributor guide](docs/guides/CONTRIBUTING.md)
- [Ask a question or get support](.github/SUPPORT.md)
- [Report a vulnerability privately](.github/SECURITY.md)
- [Roadmap](docs/planning/ROADMAP.md)

## License

[MIT](LICENSE)
