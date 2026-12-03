# Junban

Junban is a local-first task planner. Capture a task in a sentence, plan your day, and keep the data in a SQLite profile you control.

![Junban’s Today planner showing five Community garden tasks due today, including “Confirm pickup with the tool library.”](docs/images/today.png)

[Try it locally](#try-it-locally) · [Connect an AI assistant](#connect-an-ai-assistant) · [Build a plugin](#build-a-plugin)

## Try it locally

No account is required. The hosted app runs on your own computer. Building it requires Rust **1.100.0**, Node.js **26.13.1** and pnpm **12.23.0**; running it does not require Node.

```sh
git clone --branch wave-4-product https://github.com/Artificial-Source/Junban.git
cd Junban
pnpm install --frozen-lockfile
pnpm build
cargo run --locked --bin junban-server -- --data-dir ./data --web-dir ./dist
```

The server listens on `127.0.0.1:4219`. Open `data/access-token` privately. In your own browser's address bar, replace `TOKEN` in `http://127.0.0.1:4219/#access_token=TOKEN` with the file's contents. This is an operator credential: don't send it to an assistant, paste it into chat, or include it in a screenshot. Stop Junban with **Ctrl-C**; rerun the last command from the same folder to reopen your tasks. See [setup](docs/setup.md) for remote access.

These instructions were [tested from source](https://github.com/Artificial-Source/Junban/tree/69750fc001f1522bc54221d072addbff1b22d9e0). This version has no published desktop release or tag. The Linux, macOS and Windows CI packages are not publisher-signed releases; the [desktop verification record](goals/rust-rewrite/evidence/phase-8-desktop.md) lists what was tested on each platform and what still needs an interactive session.

### Try one task and one backup

1. In **Today**, type `Return library books tomorrow p2`. Check the due date and **P2** in the preview, then add the task.
2. Find it in **Upcoming**: a task due tomorrow isn't due today. Complete it, then choose **Undo** to put it back. Projects, boards, time blocks and weekly reviews are there when you need them.
3. Open **Settings → Data → Create backup**. Choose **Check a backup…** and select the downloaded file. Checking it does not replace any data. Restoring is a separate action that replaces your tasks and settings and requires a restart.

## Connect an AI assistant

Start with a read-only request: **“Show me what's due today, including anything overdue. Don't change any tasks.”** Configure your assistant with the [MCP server and a scoped read credential](docs/mcp.md#explicit-server--scoped-credential), not the browser's connection link. The `junban://today` resource includes pending tasks due today **or earlier**. The [CLI](docs/cli.md) talks to the same core.

## Build a plugin

Give a coding assistant the [plugin authoring guide and copy-paste prompt](docs/plugin-authoring-for-ai.md). Try: **“Make a read-only panel showing how many tasks I completed this week. Test it on a disposable profile and show me which permissions it needs.”** To run a plugin from this source checkout, first run `cargo build --locked -p junban-plugin-host` so the matching host sits beside the server. You inspect the signed package, verify its signer independently, and decide whether to install, grant, and enable it. Signing does not mean a plugin is safe. See [plugin installation and permissions](docs/plugins.md).

## What stays on my computer?

| When you use…         | What happens                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks and settings    | The local Rust server writes one SQLite profile. Remote access is optional and connects to that server; it doesn't create offline replicas. [Architecture](docs/architecture.md)   |
| An external assistant | Its [MCP credential](docs/mcp.md) limits what it can read or change. Data the assistant reads may go to its provider.                                                              |
| Built-in AI or voice  | Cloud features send data to the provider you configure. Browser speech may use a vendor service; local voice needs an initial model download. [AI and voice](docs/ai-and-voice.md) |
| A plugin              | A separate sandbox runs its component on demand. It gets only the [permissions you grant](docs/plugins.md). You don't need the plugin host to add your first task.                 |

## Resource use

On December 3, 2026, the optimized hosted server ([Rust sources at `1e83ff3`](https://github.com/Artificial-Source/Junban/tree/1e83ff334adc02dafb7336cf9def2faafa89ae72/crates)) used **9.86 MiB warm** (median) and **10.50 MiB peak** (maximum) across five runs of the 100-task workload on Linux with an Intel Core i9-10850K. The measurement covers the server’s cgroup, not the browser or desktop app. The 24 MiB warm and 32 MiB peak figures are **budgets**, not measurements. See the [five samples and build fingerprint](goals/rust-rewrite/evidence/product-measurements/hosted-candidate.json) and [measurement protocol](docs/performance.md).

## Join the project

Junban is [MIT licensed](LICENSE). Start with [contributing](CONTRIBUTING.md), the [documentation index](docs/README.md), or the [agent instructions](AGENTS.md). For a security concern, use the [private reporting process](SECURITY.md), not a public issue. The [engineering plan and evidence](goals/rust-rewrite/execplan.md) track what's been demonstrated on each platform.
