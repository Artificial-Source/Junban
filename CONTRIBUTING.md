# Contributing to Junban

Thanks for helping build Junban. This repository is a ground-up Rust rewrite with a preserved React interface. Read this file together with [`AGENTS.md`](AGENTS.md), [`CLAUDE.md`](CLAUDE.md), [`docs/setup.md`](docs/setup.md), and [`docs/engineering-practices.md`](docs/engineering-practices.md) before opening a change.

## Before you start

1. Confirm the active phase in [`goals/rust-rewrite/execplan.md`](goals/rust-rewrite/execplan.md).
2. Keep changes focused on that phase’s acceptance contract.
3. Prefer the simplest complete design. Do not add speculative crates, config frameworks, or abstractions “for later.”
4. Do not redesign the approved React interface without explicit approval.

## Development requirements

Install Git, [rustup](https://rustup.rs/) (this workspace pins Rust **1.100.0**), Node **26.13.1**, pnpm **12.23.0**, Python 3 and a native compiler/linker. In the reviewed checkout run `pnpm install --frozen-lockfile`. Node is used for development, checks and optional TypeScript guest builds; it isn't a Junban runtime dependency.

Desktop development also needs [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/): WebKitGTK 4.1, Ayatana AppIndicator and librsvg development packages on Linux; Xcode Command Line Tools on Mac; or MSVC Desktop development with C++, the Windows SDK and WebView2 on Windows.

## Make a first change

Pick one thing a user can observe. Use a new private test profile, not someone's real tasks. To run the app, follow [hosted setup](docs/setup.md#run-the-hosted-server); `pnpm dev` starts the frontend only.

- **Docs:** improve a step in the setup guide, try it, then run `pnpm check:docs`. This checks local file targets, not anchors, external websites or commands.
- **Task entry:** `pnpm exec vitest run src/ui/components/TaskInput.test.tsx` checks the user's first Enter, saved date and other capture behavior.
- **Rust:** run `cargo test --locked -p CRATE TEST_NAME` for the affected behavior. For an intentional API change run `pnpm contract:generate` and `pnpm contract:check`; don't edit the generated types by hand.

Before a PR, run `git diff --check`, `cargo fmt --all -- --check` for Rust changes, and the relevant checks in [CI](.github/workflows/ci.yml). Common headless Rust workspace checks exclude `junban-desktop`; use the [native workflow](.github/workflows/desktop.yml) with the platform prerequisites for desktop changes. See [package scripts](package.json) for `pnpm check`; it does not run browser tests.

For Playwright, build `pnpm build`, `pnpm build:qa`, and matching release `junban-server` and `junban-plugin-host` binaries. Install Chromium and system dependencies (`pnpm exec playwright install --with-deps chromium`). The external plugin-author cases also require `JUNBAN_AUTHOR_PLUGIN_DIR` pointing to the signed test packages. Run the affected spec with `pnpm exec playwright test tests/e2e/NAME.spec.ts`.

For a local desktop package, run `pnpm desktop build --bundles deb -- --locked` on Linux x64, substituting `dmg` on an Intel or Apple silicon Mac and `nsis` on x64 or ARM64 Windows. Use the matching architecture. The default output is in `target/release/bundle/`. Do not commit profiles, keys, backups or private logs.

## Pull requests

- One focused outcome per PR when practical.
- Update the live ExecPlan and any phase evidence the change affects.
- Do not claim checks you did not run.
- Mention any intentional acceptance-contract gaps.

## Security reports

See [`SECURITY.md`](SECURITY.md).
