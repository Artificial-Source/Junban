# Contributing to Junban

Start at the [maintainer map](docs/README.md#maintain-junban). To understand one change across layers, follow [Add a task](docs/architecture.md#follow-one-click-add-a-task); to implement one, use [the change recipes](docs/changing-junban.md). Keep the approved interface, use a disposable private profile, and describe the behavior your change fixes. [Project rules](AGENTS.md), [development direction](CLAUDE.md) and [review practices](docs/engineering-practices.md) apply.

## Development requirements

Install Git, rustup, the Rust toolchain in [rust-toolchain.toml](rust-toolchain.toml), the Node version in [.node-version](.node-version), pnpm from [package.json](package.json), Python 3 and a native compiler/linker. From the repository root:

```sh
pnpm install --frozen-lockfile
```

Node is used for building and testing, not for running a package. [Hosted setup](docs/setup.md#run-the-hosted-server) starts the real app; Vite alone is not a backend. Desktop builds also require [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/): WebKitGTK 4.1, Ayatana AppIndicator and librsvg development packages on Linux; Xcode Command Line Tools on macOS; MSVC with C++, the Windows SDK and WebView2 on Windows.

## Choose the smallest test that observes the failure

| Behavior at risk                                                  | Where to add a test                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parsing, validation, DST or recurrence                            | [Domain integration tests](crates/junban-domain/tests); supply the reference date, timezone and inputs, not the machine clock.                                                                                        |
| Data loss, migration, receipt replay, restore                     | Beside [the storage operations](crates/junban-storage/src); use a private temporary profile, reopen it and assert the stored result or rollback.                                                                      |
| HTTP contract, scope or stream behavior                           | [Server route tests](crates/junban-server/src/tests_api); exercise the router with the right **and** wrong principal.                                                                                                 |
| CLI discovery or MCP cancellation                                 | [CLI process tests](crates/junban-cli/tests) and [MCP stdio tests](crates/junban-mcp/tests); assert exit/protocol output and subsequent owner availability.                                                           |
| Keyboard, drafts, stale responses or undo                         | A colocated `*.test.ts(x)` with Vitest. Interact as the user would and assert the visible or persisted outcome.                                                                                                       |
| Multiple windows, real saves, accessibility or native integration | [Playwright specs](tests/e2e) use a temporary real server. The [desktop workflow](.github/workflows/desktop.yml) exercises installed packages and a real webview; a renderer test alone cannot prove native behavior. |

Examples, from the checkout root:

```sh
cargo test --locked -p junban-domain --test temporal
pnpm exec vitest run src/ui/components/TaskInput.test.tsx
```

For a browser regression, use [the existing fixture](tests/e2e/fixtures.ts) and the appropriate project in [playwright.config.ts](playwright.config.ts). Install the Chromium dependency listed in [Release binary E2E](.github/workflows/ci.yml) first. Here is one production scenario that loses the HTTP response after a real save; the user must get Undo without a duplicate task:

```sh
pnpm build
cargo build --locked --release -p junban-server --bin junban-server
pnpm exec playwright test --project=functional tests/e2e/product-capture.spec.ts --grep "live commit confirms a lost create reply"
```

The fixture looks in `dist/` and `target/release/`; if using a custom Cargo target, make the matching binary available there. QA/visual cases need the separate `build:qa` assets in `target/qa-web/`; plugin cases need a matching release host beside the server and author cases need signed fixture packages. [CI](.github/workflows/ci.yml) is the executable setup for all cases; the frontend `check` script alone does not run browser tests. Don't regenerate screenshots to hide a behavioral failure. The same job also runs the cross-surface check (`pnpm conformance`, which needs the release `junban`, `junban-mcp`, `junban-server` and `junban-plugin-host` binaries) and the owner crash-and-restore scenario in `tests/acceptance/owner-recovery`; the desktop QA harness tests (`python3 -B -m unittest discover -s tests/desktop`) run in [Desktop packages](.github/workflows/desktop.yml).

For documentation, check file targets and build the default Rust workspace documentation:

```sh
node scripts/check-docs.mjs
cargo doc --no-deps
```

The Markdown check doesn't validate anchors, external websites or command output. Exercise the changed instructions too. Before proposing a change, give the reviewer the exact command, observation and remaining untested surface; consult [the plan](goals/rust-rewrite/execplan.md) for required evidence.

Pull requests always run the four required checks, Linux plugin tests and Linux desktop package. Changes to the native shell, plugin host or packaging paths also run the Windows and macOS tests and packages. Add the `full-ci` label to request those runners for any other change; no new push is needed. The [platform workflow](.github/workflows/desktop.yml) also runs all platforms on pushes to `main`, nightly and on manual dispatch.

## Debugging and logs

- **Wrong tasks or `profile_busy`:** check the actual database location in Settings → Hosted; a relative source profile and the normal desktop profile are different. Identify the owner and quit it normally if necessary. Do not delete the lock or open a second writer. For migration errors retain the path to the verified original; see [recovery](docs/backup-restore.md).
- **Rejected request or unexplained save:** in a disposable profile, record the HTTP method, route, status, error code and `x-request-id`. Compare with Settings → Diagnostics **before** restarting: the [redacted diagnostic ring](crates/junban-server/src/diagnostics.rs) is bounded and process-local. The request ID correlates one HTTP attempt; the operation ID identifies a retryable mutation. Check the receipt/event before submitting again.
- **No connection:** check the listener and profile first, then exact Host/origin and principal. The [hosted process](crates/junban-server/src/main.rs) writes tracing output to its console; an MCP client's captured **stderr** is for diagnostics, **stdout** is protocol. Do not paste an Authorization header, connection fragment, provider key, raw log dump, private task or backup into a report. [Report security issues privately](SECURITY.md).

## Packaging and release

1. **Choose an exact reviewed revision and native target.** Use [Desktop packages](.github/workflows/desktop.yml): Linux x64 DEB, macOS Intel/Apple silicon DMG, Windows x64/ARM64 NSIS. The workflow pins its toolchains and lists the OS prerequisites. The [Tauri config](src-tauri/tauri.conf.json) invokes the [preparation script](scripts/desktop-package/prepare.mjs) and bundles `dist/` and the matching plugin host. Never substitute an old host or QA web assets.
2. **Build and test the installable artifact**, not just the checkout binary. Follow the workflow's native bundle, inventory, scan, installed smoke and update checks on the matching OS. Retain the exact artifact hash, target, source revision, SPDX inventory and unsigned provenance. A CI update test is not a production update feed; a checksum is not a publisher signature.
3. **Before any public release**, check the [distribution notices](public/licenses/NOTICE.txt) and [source inventory](public/licenses/sources.json) for this revision, including components outside the web renderer. After building, run `python3 -B scripts/desktop-package/third_party_sources.py verify dist` to check the renderer inventory; this is not legal clearance for the entire package. Review [the package evidence](goals/rust-rewrite/evidence/phase-8-desktop.md), known platform gaps and successful checks for the exact candidate. Obtain publisher approval and an independently verified signing/distribution plan. Desktop CI uploads test evidence; it does not publish a signed installer. Never put production keys, feed credentials or user data in the checkout, logs or CI artifacts.
