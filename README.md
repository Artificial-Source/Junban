# Junban

**A local-first task manager. Your tasks live in one SQLite file on your own computer. No account, no cloud.**

[![CI](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml/badge.svg)](https://github.com/Artificial-Source/Junban/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/today-dark.png">
  <img src="docs/images/today-light.png" alt="Junban's Today view: an overdue task, six tasks due today with priority colors, and the Community garden, Home and Website refresh projects in the sidebar.">
</picture>

## Why Junban

- **Your data is a file you own.** Tasks and settings are stored in a single SQLite database on the computer running Junban. Backups are one `.junban-backup` file that you can check before restoring.
- **A small Rust core.** The server, storage, CLI, assistant connector and plugin host are Rust. Node is used only to build the interface.
- **Your devices, one copy.** Use the desktop app, or open Junban in a browser on your phone and other computers through your private [Tailscale](https://tailscale.com) network (Tailnet). They all talk to the one computer that holds your tasks.
- **Works with your terminal and AI assistants.** A `junban` command line and an [MCP](https://modelcontextprotocol.io) server for assistants such as Claude Desktop or Codex. Assistants get a read-only key and can change nothing until you turn writes on. Revoke the key whenever you like.
- **Sandboxed plugins.** Plugins run in a separate WebAssembly sandbox and get only the permissions you approve.
- **AI and voice are optional and off by default.** Use a local model (Ollama, LM Studio) or a cloud provider you choose, or none at all.

## Features

- **Type tasks naturally.** `Return library books tomorrow p2` sets the date and priority, and you see a preview before saving.
- **Plan your day.** Today, Inbox, Upcoming, a Calendar (day, week, month), plus Plan My Day, End of Day and Weekly Review.
- **Organize.** Projects with sections and a Board, subtasks, tags, notes, repeating tasks and reminders.
- **Block out time.** Timeblocking with Auto-schedule (no AI needed) and a Focus timer.
- **Stay safe.** Undo after completing a task, a daily automatic backup, backups you can check without restoring, and import/export as JSON, CSV or Markdown (Todoist JSON import too).
- **Make it yours.** Light, dark and Nord themes with your choice of accent color, keyboard shortcuts, and a Quick Capture window on desktop.

<table>
  <tr>
    <th>Project board</th>
    <th>Timeblocking</th>
    <th>Calendar</th>
  </tr>
  <tr>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
        <img src="docs/images/board-light.png" alt="The Community garden project as a board with No Section, Planning, In progress and Waiting columns.">
      </picture>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeblocking-dark.png">
        <img src="docs/images/timeblocking-light.png" alt="Timeblocking for one day: tasks to schedule on the left, and blocks for a volunteer call, writing, lunch and errands on the right.">
      </picture>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/calendar-dark.png">
        <img src="docs/images/calendar-light.png" alt="The Calendar week view with tasks on each day, labelled by project.">
      </picture>
    </td>
  </tr>
</table>

## Get started

> **Status: early and pre-release.** There is no public installer or automatic update yet. Desktop test packages for Linux, macOS and Windows come from the maintainer and are not code-signed. Track progress in the [documentation](docs/README.md).

**Desktop app.** If the maintainer gave you a test package, follow [Open a desktop package](docs/setup.md#open-a-desktop-package).

**In a browser, from source.** Install the [build tools](CONTRIBUTING.md#development-requirements) (Rust, Node and pnpm), then:

```sh
pnpm install --frozen-lockfile
pnpm build
cargo build --locked --release -p junban-server --bin junban-server
./target/release/junban-server --data-dir ./data --web-dir ./dist
```

Open `http://127.0.0.1:4219/#access_token=TOKEN`, replacing `TOKEN` with the contents of `data/access-token`. On Linux you can also [install it as a managed service](docs/setup.md#install-a-managed-browser-workspace-on-linux) with `junban-web start` and `stop` commands.

**On your phone or another computer.** Restart the server with `--host your-machine.your-tailnet.ts.net`, then run `tailscale serve --bg http://127.0.0.1:4219`. Never use Tailscale Funnel, which is public. See [Use over Tailnet](docs/setup.md#use-over-tailnet).

**From the terminal.**

```sh
cargo build --locked --release -p junban-cli
./target/release/junban --data-dir ./data task add "Return library books"
./target/release/junban --data-dir ./data task list
```

**With an AI assistant.** Build `junban-mcp` and create a read-only key, then point your assistant (Claude Desktop, Codex or another MCP client) at `junban-mcp` with that key file. The assistant cannot change anything until you also [turn writes on](docs/mcp.md#let-the-assistant-make-changes). See [Connect an assistant](docs/mcp.md).

```sh
cargo build --locked --release -p junban-cli -p junban-mcp
./target/release/junban --data-dir ./data auth create --name assistant --scope read --write-token /absolute/private/assistant.token
```

## Privacy and security

- Your tasks stay in one SQLite file on the computer running Junban. There's no account and no sync service.
- The server listens only on this computer by default, and every data request needs a token. Access from other devices is opt-in, through your own Tailnet.
- An assistant can only read until you [turn writes on](docs/mcp.md#let-the-assistant-make-changes), and plugins get only the permissions you approve. AI and voice send data only to a provider you choose. Report vulnerabilities [privately](SECURITY.md).

## Memory use

On 3 December 2026, the optimized Junban server used **9.86 MiB** of memory (median of five runs, measured as warm cgroup memory, with a 100-task workload on Linux and an Intel Core i9-10850K). That figure excludes the browser and the desktop window. In an earlier empty-workspace test (July 2026), the previous Node.js version of Junban used 179.25 MiB. See the [measurements](https://github.com/Artificial-Source/Junban/blob/a2017cceddda684e32d5d4adc81337e5d8fc3e94/goals/rust-rewrite/evidence/product-measurements/summary.md), the [earlier baseline](https://github.com/Artificial-Source/Junban/blob/a2017cceddda684e32d5d4adc81337e5d8fc3e94/goals/rust-rewrite/evidence/baseline-memory.md) and the [method](docs/performance.md).

## Learn more

- **Use it:** [Setup](docs/setup.md) · [Plan your first day](docs/user-guide.md) · [Back up and restore](docs/backup-restore.md) · [CLI](docs/cli.md) · [Assistants (MCP)](docs/mcp.md) · [Plugins](docs/plugins.md) · [AI and voice](docs/ai-and-voice.md)
- **Build it:** [Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Security model](docs/security.md) · [All docs](docs/README.md)
- **License:** Junban's own code is [MIT](LICENSE). Third-party code and assets keep their own licenses.
