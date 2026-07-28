<div align="center">

<img src="public/images/logo.svg" alt="ASF Junban logo" width="80" />

# ASF Junban

**A local-first task manager for focused work—simple to start, powerful when needed.**

No account, telemetry, or mandatory cloud. Your tasks stay on your machine.

[![Latest release](https://img.shields.io/github/v/release/Artificial-Source/Junban?label=release)](https://github.com/Artificial-Source/Junban/releases/latest)
[![CI](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml/badge.svg?branch=developer)](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Download](https://github.com/Artificial-Source/Junban/releases/latest) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Security](.github/SECURITY.md)

</div>

<a href="screenshots/today-light.png"><img src="screenshots/today-light.png" alt="Junban Today view in light theme showing prioritized work, projects, tags, and scheduled tasks" width="100%" /></a>

_Today — organize the work that matters now._

## Your work, on your machine

- Capture dates, priorities, projects, tags, and recurrence in plain language.
- Plan in Today, project boards, Calendar, Matrix, and productivity views.
- Keep one local SQLite database; enable optional AI, voice, and plugins only if you want them.
- Work from the desktop app, an optional hosted browser on your Tailnet, the CLI, or an MCP server.

## See Junban in action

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
    <td width="50%"><a href="screenshots/hosted-access-dark.png"><img src="screenshots/hosted-access-dark.png" alt="Junban Settings Data screen in dark theme showing hosted web access status and an allowed hostname" width="100%" /></a><br /><em>Hosted access — optional Tailnet browser access to the same local database.</em></td>
  </tr>
</table>

## Get Junban

**This source includes post-v2.1.1 release-gate remediation.** Current public packages, [`releases/latest`](https://github.com/Artificial-Source/Junban/releases/latest), and download authority remain immutable **v2.0.8**. Immutable `v2.1.0` and `v2.1.1` are **tagged/not-published failed history** with no public packages; neither tag nor its internal artifacts are reused or published.

| Resource              | Link                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| Latest public release | [`releases/latest`](https://github.com/Artificial-Source/Junban/releases/latest) (immutable **v2.0.8**) |
| Exact v2.0.8 page     | [v2.0.8](https://github.com/Artificial-Source/Junban/releases/tag/v2.0.8)                               |
| Package matrix        | [source and release package matrix](docs/guides/SETUP.md#source-and-release-package-matrix)             |
| Released CLI          | [CLI installation guide](docs/backend/CLI.md#install-the-released-cli)                                  |

Download desktop packages from a public release page. `junban-cli.tgz` is the separately installable terminal client—follow the no-sudo CLI guide rather than treating it as a desktop package.

**Trust and OS signing.** Public v2 releases provide Tauri signatures for supported desktop updater payloads, plus release-level `SHA256SUMS`, an SPDX SBOM, and GitHub attestations. Tauri updater signing is mandatory and separate from OS code signing. macOS packages are intentionally not Apple-signed or notarized, and Windows packages are intentionally not Authenticode-signed. Gatekeeper or SmartScreen may show a trust prompt; do not bypass operating-system protections.

**Upgrading from v1.0.19.** v1.0.19-to-v2 is a manual replacement, not an in-app update: old clients embed unavailable updater authority. Download the appropriate v2 package, replace the installed app, and verify a [Complete backup](docs/backend/COMPLETE_BACKUP.md) and retained data before and after replacement.

### Linux source installer

To build from a clone, use the source installer—never a curl-pipe-to-shell command:

```bash
git clone https://github.com/Artificial-Source/Junban.git
cd Junban
./install.sh --desktop # builds and verifies the resource-complete AppImage
# or
./install.sh --web     # retains this checkout and serves the built UI plus loopback API
```

`--web` keeps private configuration and data and provides `junban-web status` and `junban-web token` for first-run connection. Prerequisites, data locations, and uninstall guidance are in [Setup](docs/guides/SETUP.md#linux-source-installer).

## Local-first architecture

A packaged desktop install owns **one** server-backed AppData SQLite database. The desktop window and an enabled hosted browser both use that same database through authenticated requests to Junban's bundled Hono server.

### Optional hosted access

From **Settings > Data** in the main window you can:

- Enable hosted web access
- Enter exact Tailnet/MagicDNS hostnames (explicit allowlist; no wildcards)
- Rotate the full-admin token
- Copy the displayed `tailscale serve --bg http://127.0.0.1:<port>` command

Junban only displays Tailscale guidance—it never installs, configures, or runs Tailscale. The server remains loopback-bound. Closing Junban to the tray keeps hosting available; explicit **Quit** stops it.

Source development profiles, the source CLI, and MCP do not automatically share packaged AppData. Read [Setup](docs/guides/SETUP.md#web-and-desktop-runtime-requirements) before configuring access.

### Data, privacy, and backup

- No account or mandatory cloud service.
- AI, voice, and plugins are optional; configure only what you choose.
- **Complete backup** is a strict, versioned restoration format, separate from lossy task import/export.
- See the [security model](docs/guides/SECURITY.md) and [Complete backup](docs/backend/COMPLETE_BACKUP.md) for boundaries and recovery.

## Interfaces and extensions

| Surface            | Role                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **Desktop app**    | Full local experience and optional hosted access                                                                    |
| **Hosted browser** | Authenticated access from allowed Tailnet/MagicDNS hosts                                                            |
| **CLI**            | Terminal workflows and shared agent-tool catalog; see the [CLI guide](docs/backend/CLI.md#install-the-released-cli) |
| **MCP server**     | Persistent agent sessions over the same ToolRegistry; see the [MCP guide](docs/backend/MCP.md)                      |
| **Agent skill**    | One installable skill that routes CLI vs MCP safely ([`.agents/skills/junban`](.agents/skills/junban/SKILL.md))     |
| **Plugins**        | Trusted local extensions; see the [Plugin API](docs/plugins/API.md)                                                 |
| **AI and voice**   | Optional; see the [AI](docs/backend/AI.md) and [voice](docs/backend/VOICE.md) guides                                |

### Agent skill (CLI + MCP)

Install the combined Junban skill for assistants that should choose CLI one-shots or source-checkout MCP without inventing transports:

```bash
npx skills add Artificial-Source/Junban@junban
```

From a clone, agents can also load `.agents/skills/junban/` directly. The skill teaches discovery (`junban tools` / MCP `tools/list`), exact IDs, date and reminder rules, and storage/profile isolation. Details: [skill](.agents/skills/junban/SKILL.md) · [CLI](docs/backend/CLI.md) · [MCP](docs/backend/MCP.md).

## Development

Web-only development supports Node.js 22+, pnpm 10+, and TypeScript. Desktop work requires Node.js 22.x because the packaged server artifact uses Node ABI 127.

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

Environment, database, desktop, and API-token setup: [Setup](docs/guides/SETUP.md). API and idempotency contracts: [API layer](docs/frontend/API_LAYER.md). Release notes: current public [v2.0.8 changelog](CHANGELOG.md#208--2026-07-27); tagged/not-published failed history [v2.1.1](CHANGELOG.md#211--2026-07-28) and [v2.1.0](CHANGELOG.md#210--2026-07-27).

## Documentation and community

- [Documentation index](docs/README.md)
- [Setup](docs/guides/SETUP.md) · [Release process](docs/guides/RELEASES.md)
- [Contributing](CONTRIBUTING.md) · [Contributor guide](docs/guides/CONTRIBUTING.md)
- [Support](.github/SUPPORT.md) · [Security](.github/SECURITY.md)
- [Roadmap](docs/planning/ROADMAP.md)

## License

[MIT](LICENSE)
