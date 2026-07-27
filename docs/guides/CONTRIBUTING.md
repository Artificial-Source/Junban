# Contributing to ASF Junban

Thank you for considering contributing to Junban! This guide covers everything you need to get started.

## Getting Started

1. **Fork the repository** and clone your fork
2. Follow [SETUP.md](SETUP.md) to get your development environment running
3. Create a branch for your work (see [Branching](#branching) below)
4. Make your changes
5. Run `pnpm check` to verify lint, format, docs, typecheck, and tests pass
6. Submit a pull request targeting `developer`

## What to Contribute

### Good First Contributions

- Bug fixes with a clear reproduction
- Unit tests for uncovered core logic
- Documentation improvements (typos, clarifications, examples)
- Accessibility improvements
- Performance optimizations with benchmarks

### Feature Contributions

Before starting significant work:

1. **Check the [Roadmap](../planning/ROADMAP.md)** — the feature may already be planned
2. **Open an issue** describing what you want to build and why
3. **Wait for discussion** — maintainers will confirm the direction before you invest time
4. **Reference the issue** in your PR

### Plugin Contributions

Plugins are the best way to add features without modifying core code:

1. Build your plugin following the [Plugin API](../plugins/API.md) reference
2. Test it locally in the `plugins/` directory
3. Publish it to a JavaScript package registry or a Git repository
4. Submit a PR to add it to `sources.json` (the community plugin registry)

See [Plugin Registry Submission](#plugin-registry-submission) below.

## Development Workflow

### Branching

| Branch          | Purpose                                |
| --------------- | -------------------------------------- |
| `developer`     | Default integration and release branch |
| `feat/<name>`   | New features                           |
| `fix/<name>`    | Bug fixes                              |
| `docs/<name>`   | Documentation changes                  |
| `plugin/<name>` | Plugin system changes                  |
| `test/<name>`   | Test additions                         |

Open pull requests against `developer`; releases are tagged from commits already merged there.

### Commits

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(core): add recurring task support
fix(parser): handle "next Monday" edge case
docs(plugin): add settings API examples
test(core): add edge cases for priority sorting
refactor(ui): extract TaskInput into separate component
```

**Scope** should match the directory: `core`, `parser`, `plugins`, `ui`, `cli`, `db`, `config`, `docs`.

### Pull Requests

- **Target branch**: Open PRs against `developer`; releases are tagged from commits already merged there.
- **Title**: Follow the commit convention (e.g., `feat(core): add recurring tasks`)
- **Description**: Explain what and why, not just how
- **Size**: Keep PRs focused. One feature or fix per PR. Large PRs are harder to review.
- **Tests**: Include tests for new logic. Fix failing tests before submitting.
- **Docs**: Update the mapped documentation in the same PR when behavior, API surface, workflow, or file organization changes. Use `docs/README.md` as the ownership map.

### Pre-commit Hook Scope

The committed Husky hook at `.husky/pre-commit` runs `pnpm exec lint-staged`. Its scope is intentionally narrow:

- staged `src/**/*.{ts,tsx}` and `tests/**/*.{ts,tsx}` get Prettier plus ESLint fixes
- staged root `*.{ts,js,json}` files get Prettier fixes

The hook does **not** run docs checks, typechecking, Vitest, Playwright, audits, or builds. Run the verification commands below before opening a PR; do not treat a passing pre-commit hook as CI parity.

### Documentation Requirements

Documentation is required when changes affect:

- public API surface
- user-visible behavior
- architecture or startup flow
- file organization or extension points

Use this mapping:

- `src/ui/components/**` -> `docs/frontend/COMPONENTS.md`
- `src/ui/views/**` -> `docs/frontend/VIEWS.md`
- `src/ui/context/**` -> `docs/frontend/CONTEXT.md`
- `src/ui/hooks/**` -> `docs/frontend/HOOKS.md`
- `src/ui/shortcuts.ts`, shortcut hooks/settings -> `docs/frontend/SHORTCUTS.md`
- `src/ui/themes/**` -> `docs/frontend/THEMES.md`
- `src/ui/api/**` -> `docs/frontend/API_LAYER.md`
- `vite-api-plugin.ts`, `vite-api-routes/**` -> `docs/frontend/API_LAYER.md`
- `src/core/**` -> `docs/backend/CORE.md`
- `src/utils/**`, `src/config/**` -> `docs/backend/UTILS.md`
- `src/db/**` -> `docs/backend/DATABASE.md`
- `src/storage/**` -> `docs/backend/STORAGE.md`
- `src/parser/**` -> `docs/backend/PARSER.md`
- `src/ai/**` -> `docs/backend/AI.md`
- `src/ai/voice/**` -> `docs/backend/VOICE.md`
- `src/mcp/**` -> `docs/backend/MCP.md`
- `src/plugins/**` internals -> `docs/backend/PLUGINS.md`
- plugin author API changes -> `docs/plugins/README.md`, `docs/plugins/API.md`, and `docs/plugins/EXAMPLES.md`
- `sources.json` community plugin registry seed -> `docs/backend/PLUGINS.md` and this guide's plugin registry section
- `src/cli/**` -> `docs/backend/CLI.md`
- architecture, deployment shape, roadmap status -> `docs/guides/ARCHITECTURE.md`, `docs/planning/ROADMAP.md`, and `CLAUDE.md` if contributor workflow changes

Before opening a PR:

1. Run `git diff --name-only`.
2. Match changed source paths to the docs above.
3. Update those docs in the same PR or explicitly confirm no behavior/API change.

### Code Review

All PRs require at least one review. Reviewers will check:

- Does it work as described?
- Are there tests?
- Does it follow project conventions?
- Are there security concerns?
- Is the code clear without excessive comments?

## Code Style

### TypeScript

- **Strict mode**: `tsconfig.json` has `strict: true` — no `any` types
- **Named exports**: Prefer `export function foo()` over `export default`
- **Error handling**: Handle errors explicitly — don't swallow them
- **Validation**: Use Zod schemas at system boundaries (user input, file reads, plugin manifests)

### React

- **Function components**: No class components
- **Tailwind CSS**: Utility-first styling, no CSS modules or inline styles
- **Co-located files**: Component-specific logic stays in the component file or adjacent files
- **No barrel exports**: Import directly from the file, not from `index.ts` re-exports

### File Organization

- One module per file (no mega-files with multiple unrelated exports)
- Test files in `tests/` mirroring `src/` structure
- Types co-located with the code that uses them (in `types.ts` files per module)

## Testing

### What to Test

- **Core logic**: Task CRUD, filtering, sorting, recurrence — always test
- **Parser**: Natural language parsing edge cases — always test
- **Plugin lifecycle**: Load, unload, event dispatch — always test
- **UI components**: Critical flows (task creation, completion) — test key interactions
- **Utilities**: Pure functions — easy to test, always test

### How to Test

```bash
pnpm check             # Lint, format check, docs check, typecheck, and Vitest
pnpm test              # Run all Vitest tests (regular projects, then serial CLI process lane)
pnpm test:cli-process  # Build CLI once, then run cold CLI process suites serially
pnpm test:packaged-runtime  # Packaged desktop authority/renderer/restart integration
pnpm test:direct-runtime # Direct-service/sql.js persistence harness
pnpm test:watch        # Watch only unit/ui/plugin-ui (no cold CLI process suites)
pnpm test:coverage     # CLI process lane first, then coverage for unit/ui/plugin-ui
pnpm test:e2e:accessibility # Focused axe + semantic gate for critical workflows
pnpm test:e2e:smoke    # CI Playwright smoke subset, including accessibility
pnpm test:e2e          # Full Playwright suite
pnpm check:ci          # check + coverage + smoke e2e + JS dependency audits + build
pnpm check:full        # check:ci plus performance e2e
(cd src-tauri && cargo audit)  # required for Tauri/Rust dependency or release/security-risk changes
```

`pnpm test` still runs the full Vitest matrix, but cold CLI process suites
(`tests/cli/executable.test.ts` and `tests/cli/tool-executable.test.ts`) run in a
serial second lane after `pnpm build:cli` so they cannot race destructive
`dist-node` rebuilds or starve fsync-heavy Markdown suites under the ordinary
high-parallel unit pool. Use `pnpm test:cli-process` when iterating on those
suites alone. `pnpm test:watch` intentionally watches only `unit`, `ui`, and
`plugin-ui` so process suites cannot re-enter the parallel pool silently.

E2E strategy:

- `pnpm test:e2e:accessibility` runs the WCAG-tagged axe, keyboard/focus (including both revealed subtask-title editors), zoom, reduced-motion, and full theme/accent contrast checks for critical app-shell, task, toast, Focus Mode, Task Jar, Filters & Labels, and Settings states. The gate has no rule disables or active axe exceptions; its evidence policy is documented in [ACCESSIBILITY.md](ACCESSIBILITY.md).
- `pnpm test:e2e:smoke` is the PR/release smoke subset and currently runs `inbox`, `today`, `closure-smoke`, and the accessibility gate.
- `pnpm test:e2e` runs the full Playwright suite and is the manual/pre-release or future nightly candidate when broader browser coverage is needed.
- Playwright runs against the server-backed `dev:full` graph. Use `pnpm test:packaged-runtime` for packaged authority cutover, exclusive owner, renderer startup gate, runtime credential, and restart integration; use `pnpm test:direct-runtime` for the separate direct-service sql.js flush/dispose/recreate harness. Native manager/recovery changes additionally require `cargo test --manifest-path src-tauri/Cargo.toml`.
- Date-sensitive E2E specs that call `setupPage(page)` freeze browser time to `E2E_TEST_NOW` in `tests/e2e/helpers.ts` (`2025-06-18T10:30:00`, a normal mid-month weekday). Use `localDateKey()`, `localDateKeyOffset(days)`, and `e2eTestDateOffset(days)` for due-date and ISO timestamp test data instead of ambient `new Date()` arithmetic so seeded tasks and the app's browser-side “today” agree. The Node API server clock is not frozen; `completeTaskViaApi()` patches `completedAt` to `E2E_TEST_NOW`, so reuse it or explicitly patch server-generated timestamps when a spec asserts timestamp determinism.

`cargo audit` is intentionally separate from `check:ci`/`check:full` because it requires the Rust toolchain and the `cargo-audit` subcommand, but CI runs the same Rust advisory gate for `src-tauri`.

The JavaScript audit level is intentionally strict: both production and full `pnpm audit --audit-level low` gates are blocking in CI and release verification. If a low-severity advisory cannot be fixed immediately, document the maintainer rationale for any override or release acceptance instead of silently lowering the gate.

For local PR CI parity, use the same pieces as `.github/workflows/ci.yml`:

```bash
pnpm install --frozen-lockfile
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm check
pnpm test:coverage
pnpm exec playwright install --with-deps chromium
pnpm test:e2e:smoke
pnpm test:perf
pnpm build
(cd src-tauri && cargo audit)
```

`pnpm check:ci` is the fast aggregate for most high-risk local checks: it runs `pnpm check`, coverage, smoke E2E, JavaScript audits, and build. Release verification uses this same aggregate after installing Playwright Chromium/deps with `pnpm exec playwright install --with-deps chromium`, so release candidates include both coverage and smoke E2E. Add `pnpm test:perf` and `(cd src-tauri && cargo audit)` when you need full PR-CI parity.

To run a focused test while iterating:

```bash
pnpm exec vitest run tests/parser/task-parser.test.ts
pnpm exec vitest run tests/parser/task-parser.test.ts -t "extracts tags"
pnpm exec vitest run --project ui tests/ui/TaskInput.test.tsx
pnpm test:cli-process
pnpm test:packaged-runtime
pnpm exec playwright test tests/e2e/inbox.spec.ts
pnpm test:e2e:accessibility
pnpm exec playwright test tests/e2e/today.spec.ts -g "shows overdue tasks"
```

Tests use [Vitest](https://vitest.dev/). Example:

```typescript
import { describe, it, expect } from "vitest";
import { parseTask } from "../src/parser/task-parser";

describe("parseTask", () => {
  it("extracts priority from input", () => {
    const result = parseTask("buy milk p1");
    expect(result.title).toBe("buy milk");
    expect(result.priority).toBe(1);
  });

  it("extracts tags from input", () => {
    const result = parseTask("review PR #dev #urgent");
    expect(result.title).toBe("review PR");
    expect(result.tags).toEqual(["dev", "urgent"]);
  });
});
```

## Public Screenshots and Community Entry Points

The root [CONTRIBUTING.md](../../CONTRIBUTING.md) is the short public contribution entry point; this guide remains canonical. Public questions use the repository's **Question or Support** issue form, while private vulnerability reports follow [`.github/SECURITY.md`](../../.github/SECURITY.md). Do not direct contributors to GitHub Discussions: they are disabled for this repository.

README screenshots are curated documentation assets, not general test output. Run the dedicated capture only when intentionally refreshing the generated set:

```bash
pnpm screenshots:readme
```

Use Node.js 22 and inspect the result before committing. The command owns only the documented generated PNGs and uses isolated synthetic data at a fixed date; it must not be folded into normal E2E runs. `hosted-access-dark.png` is a separate manual capture from a real isolated packaged runtime, never a Vite simulation. Follow [`screenshots/README.md`](../../screenshots/README.md) for exact filenames, dimensions, privacy/redaction requirements, and ownership. Never commit real task content, API tokens, filesystem paths, credentials, or private hostnames in public assets.

## Plugin Registry Submission

To add your plugin to the community registry:

1. **Publish your plugin** to a JavaScript package registry or a public Git repository
2. **Ensure your plugin has**:
   - A valid `manifest.json`
   - A README with description, installation, and usage
   - Live repository and download URLs
   - A SHA-256 digest of the exact immutable `.tar.gz` bytes referenced by `downloadUrl`
   - No bundled dependencies that duplicate Junban's (React, etc.)
   - Tested on the latest Junban version
3. **Submit a PR** that adds your plugin to `sources.json`:

```json
{
  "id": "your-plugin-id",
  "name": "Your Plugin Name",
  "description": "Brief description of what it does.",
  "author": "Your Name",
  "version": "1.0.0",
  "repository": "https://github.com/you/junban-plugin-name",
  "downloadUrl": "https://github.com/you/junban-plugin-name/releases/download/v1.0.0/plugin.tar.gz",
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "tags": ["relevant", "tags"],
  "minJunbanVersion": "1.0.0",
  "icon": "plugin",
  "longDescription": "A longer description of what your plugin does."
}
```

Use an immutable/versioned download URL, calculate the digest from the final uploaded bytes (for example, `sha256sum plugin.tar.gz`), and update both URL and digest for every release. The registry rejects installable entries with a missing or malformed digest. Do not put the package digest inside the archive's own `manifest.json`; the external registry field is the pre-extraction trust input.

### Plugin Guidelines

- **No telemetry**: Plugins must not phone home or collect analytics without explicit user consent
- **No network by default**: Use the `network` permission only when necessary and document why
- **No vendor lock-in**: Don't require a paid service to function (free tier is OK)
- **Respect privacy**: Don't access task data beyond what your plugin needs
- **Graceful degradation**: If a dependency is unavailable, degrade gracefully with a clear message

## Security

- **Never commit secrets** (API keys, tokens, etc.) — use `.env`
- **Validate inputs** — especially in plugins and CLI
- **No `eval()` or `new Function()`** — ever
- **Plugin runtime**: Plugins run in a restricted VM for trusted local code, not a hostile-code security sandbox. Do not rely on it for untrusted plugins, and do not try to bypass the permission-gated API.

See [SECURITY.md](SECURITY.md) for the full threat model.

## Sprint Methodology

Development follows milestone-based planning tracked in the [Roadmap](../planning/ROADMAP.md). Contributors should align larger work with roadmap priorities or approved issues.

### How Sprints Work

- **Duration**: 2 weeks
- **Planning**: Select items from backlog at sprint start
- **Daily work**: Pick the next `ready` item, mark `in-progress`, complete it
- **Review**: At sprint end, update items to `done`, write retro notes, plan next sprint
- **Carry-over**: Incomplete items return to backlog or carry into the next sprint

### Sprint Sizing

| Size | Effort    | Example                                                   |
| ---- | --------- | --------------------------------------------------------- |
| S    | < 2 hours | Wire a single service to DB, add a test file              |
| M    | 2–6 hours | Build a complete view, implement a CLI command end-to-end |
| L    | 1–2 days  | Plugin loader with validation, keyboard navigation system |
| XL   | 3–5 days  | Sandbox implementation, storage abstraction layer         |

See [ROADMAP.md](../planning/ROADMAP.md) for sprint history and project status.

## Questions?

- Use the **Question or Support** issue form for public setup and usage help; check existing issues first.
- Use the Bug Report and Feature Request forms for their respective routes.
- Do not include tokens, filesystem paths, task content, or secrets in public reports.
- Follow [`.github/SECURITY.md`](../../.github/SECURITY.md) for private vulnerability reporting.
