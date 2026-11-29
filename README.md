# Junban

Junban is a local-first task manager for web/Tailnet access, desktop, command-line workflows, and AI-agent integrations.

This repository contains a ground-up implementation with:

- a shared React workspace for web and desktop;
- a shared Rust application core;
- one SQLite source of truth;
- native Rust web, desktop, CLI, and MCP surfaces;
- optional AI, voice, and portable sandboxed plugins;
- explicit memory, startup, correctness, accessibility, and cross-platform validation.

## Status

The hosted server, CLI, and MCP stdio server share one Rust application core. The Tauri desktop app runs that same owner in-process, with a tray, Quick Capture, and native reminders. AI and voice stay disabled by default; signed, capability-limited plugins run in an on-demand sibling process. Desktop packages are development builds, not a published or publisher-signed release. See [desktop builds and operation](docs/setup.md#desktop-package-builds).

Operator docs: [`docs/ai-and-voice.md`](docs/ai-and-voice.md), [`docs/plugins.md`](docs/plugins.md), [`docs/cli.md`](docs/cli.md), [`docs/mcp.md`](docs/mcp.md). Phase 7 acceptance is recorded in the [plugin outcome](goals/rust-rewrite/evidence/phase-7-outcome.md).

The optimized Phase 2 server measured 6.89 MiB median / 7.17 MiB maximum warm cgroup memory in the frozen five-sample workload, versus 179.25 MiB for the retired implementation on the same host. The 10,000-task scale run remained below the 24 MiB warm / 32 MiB peak budget. See the [performance evidence](docs/performance.md) and follow the [live ExecPlan](goals/rust-rewrite/execplan.md) for exact scope and progress.

The retired implementation is private and archived. It is not a supported download or compatibility target.

## Development

Requirements:

- Rust **1.100.0** (see `rust-toolchain.toml`)
- Node.js **26.13.1** and pnpm **12.23.0** for frontend build/test only

```bash
pnpm install
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-features
pnpm check
```

Node is not a shipped runtime. Details: [`docs/setup.md`](docs/setup.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md), and [`CLAUDE.md`](CLAUDE.md).

## License

[MIT](LICENSE)
