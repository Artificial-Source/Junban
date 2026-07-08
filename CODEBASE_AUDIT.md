# Codebase Audit Report

> **Status (2026-07-07): superseded as current-status documentation.** This report is
> retained as the historical evidence baseline for the 9+ remediation effort. Several
> findings, scores, and workflow claims may have been fixed or reframed after the audit;
> verify current behavior against the code, tests, `docs/README.md`, `PLANS.md`, and active
> plans under `.plans/` or `goals/` before citing this file as current project status.

## Executive Summary

ASF Junban is a substantial local-first task manager with a well-organized TypeScript/React/Hono/SQLite stack, broad test coverage, strong documentation, and a notably mature release workflow for its current stage. The repository is generally healthy for local desktop or trusted single-user use: linting, formatting, type-checking, docs checks, unit/integration tests, and dependency audits all passed during this audit.

The main concern is not basic code hygiene. The main concern is that several security, contract, and persistence boundaries are weaker than the project structure suggests. The plugin sandbox is escapable in the current Node `vm` model, the API can run without authentication on loopback and lacks Host validation, the default Vite inline API exposes an unauthenticated destructive test endpoint, update schemas unintentionally apply create defaults during PATCH operations, and storage behavior diverges between SQLite, web/sql.js, Markdown, Hono, and Vite routes.

Overall, Junban is a promising and productive local-first application, but it is not production-hardened as a plugin-enabled or remotely exposed service. The fastest path to a much stronger posture is to harden local API exposure, disable or isolate community plugin execution, fix the PATCH schema bug, align Hono/Vite contracts, and add recovery/parity checks around persistence.

## Scorecard

Scale: 10 = excellent / production-grade, 1 = broken / unsafe / unusable.

| Area                         | Score | Confidence  | Notes                                                                                                        |
| ---------------------------- | ----: | ----------- | ------------------------------------------------------------------------------------------------------------ |
| Overall                      |   6.4 | Medium-high | Strong foundation, but security and contract risks reduce production readiness.                              |
| Architecture                 |   7.0 | High        | Clear layers and entry points, but duplicated runtime adapters and broad storage/plugin boundaries.          |
| Project Structure            |   7.5 | High        | Good directory layout, docs ownership map, and subsystem separation.                                         |
| Code Quality                 |   6.5 | Medium-high | Strict TS and good style gates; some god-hooks, casts, and duplicated handlers.                              |
| Type Safety                  |   6.0 | High        | Strict TS and Zod are used, but several external entry points rely on casts without runtime validation.      |
| API Contracts                |   5.0 | High        | PATCH default bug, Hono/Vite route drift, inconsistent errors, weak MCP schema conversion.                   |
| Security                     |   4.0 | High        | Confirmed plugin sandbox escape, optional local API auth, weak secret derivation, plugin supply-chain gaps.  |
| Auth / Authorization         |   4.0 | High        | LAN binding requires token by default, but loopback auth is optional and Host validation is absent.          |
| Secrets Management           |   5.0 | High        | AES-GCM is used, but the derivation seed is predictable/static enough to treat as obfuscation.               |
| Database / Storage Integrity |   5.2 | High        | Good schema model, but migration drift, missing recovery, weak transaction boundaries, Markdown parity gaps. |
| Testing                      |   7.0 | High        | 2775 Vitest tests passed; E2E exists but is not in CI, and coverage thresholds are absent.                   |
| CI/CD                        |   6.8 | High        | Solid CI and excellent release workflow; no E2E/coverage gate, audit level may be brittle.                   |
| DX / Onboarding              |   7.8 | High        | AGENTS/CLAUDE/docs index are strong; local `pnpm check` docs do not exactly match CI.                        |
| Frontend UX                  |   6.5 | Medium-high | Good layout/code-splitting patterns; accessibility gaps affect key flows.                                    |
| Accessibility                |   4.0 | High        | Keyboard, focus, contrast, dialog, and ARIA issues are widespread but fixable.                               |
| Performance                  |   6.8 | Medium      | Good lazy loading and bundle chunks; polling and context-wide rerenders need attention.                      |
| Observability / Reliability  |   5.5 | Medium      | Error handling exists, but runtime diagnostics and recovery paths are uneven.                                |
| i18n Readiness               |   2.0 | High        | No i18n layer, hardcoded English strings, inline pluralization, no RTL plan.                                 |
| Production Readiness         |   5.5 | Medium-high | Suitable for trusted local-first use; not ready as exposed multi-user/plugin-hosting service.                |

## Overall Rating

**Overall rating: 6.4 / 10.**

This is a good codebase with real product depth, disciplined docs, meaningful tests, and strong developer ergonomics. The code is not fragile in the ordinary sense. The weak points are boundary-related: local API trust boundaries, plugin isolation, duplicated transport contracts, persistence parity, and accessibility compliance.

For a trusted local desktop app with community plugins disabled or carefully controlled, the codebase is close to a 7.5. For a remotely reachable, plugin-enabled, production-grade application, the current posture is closer to a 5 because several exploit and data-loss paths need to be closed first.

## Architecture Overview

Junban is organized around a local-first architecture:

```text
React UI -> src/ui/api/ -> Hono routes or direct services -> src/core/ -> src/storage/ -> SQLite or Markdown
```

Major runtime paths:

| Runtime         | Entry Points                                       | Notes                                                                        |
| --------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| Frontend        | `src/ui/main.tsx`, `src/ui/App.tsx`                | React 19, Tailwind 4, Vite, route-level lazy loading.                        |
| Standalone API  | `src/server.ts`                                    | Hono API server, service bootstrap, static serving, optional token auth.     |
| Vite inline API | `vite-api-plugin.ts`, `vite-api-routes/*`          | Dev middleware path used by default `pnpm dev`; duplicates many Hono routes. |
| Core services   | `src/core/*`                                       | Task/project/tag/template business logic and domain schemas.                 |
| Storage         | `src/storage/*`, `src/db/*`                        | SQLite via Drizzle, sql.js/Tauri persistence, Markdown backend.              |
| AI / voice      | `src/ai/*`, `src/api/ai.ts`, `src/api/voice.ts`    | Provider abstraction, tools, chat, STT/TTS, model/runtime paths.             |
| Plugins         | `src/plugins/*`, `plugins/*`                       | Manifest validation, permissions, installer, sandbox, built-in plugin paths. |
| MCP             | `src/mcp/server.ts`, `src/mcp/schema-converter.ts` | External agent bridge over stdio.                                            |
| CLI             | `src/cli/*`                                        | Commander-based command-line interface.                                      |
| Desktop shell   | `src-tauri/*`                                      | Tauri v2 desktop packaging, capabilities, updater.                           |

The high-level layering is appropriate. The biggest architectural friction comes from duplicated transport implementations (`src/api/*` vs `vite-api-routes/*` vs direct UI service calls), a broad `IStorage` interface that every backend must implement, and plugin abstractions that are bypassed by the first rich built-in plugin.

## Strengths

1. **Quality gates are healthy.** `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm docs:check`, `pnpm test`, `pnpm audit --prod --audit-level low`, and full `pnpm audit --audit-level low` all passed.

2. **The test suite is broad.** Vitest reported 240 test files and 2775 passing tests across core, API, storage, UI, AI, MCP, CLI, plugins, parser, and integration layers.

3. **Documentation is unusually strong.** `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, architecture docs, setup docs, release docs, and ownership maps make the project approachable for humans and agents.

4. **Release workflow is mature.** The release pipeline validates tag ancestry, branding, lint/format/docs/typecheck/tests/build, performs multi-platform Tauri packaging, builds/smoke-tests the CLI package, verifies draft release assets, and checks updater metadata.

5. **Local-first positioning is coherent.** The docs clearly explain local storage, dev profiles, optional AI providers, plugin model, and self-hosting constraints.

6. **TypeScript and schema validation are used heavily.** Strict TS, Zod, Drizzle, and typed service interfaces provide a strong baseline.

7. **Frontend performance work is visible.** Route-level `React.lazy`, manual chunks in Vite, idle preloading, virtualization thresholds, and performance specs show deliberate attention.

8. **Dependency hygiene is active.** `pnpm.overrides` pins several advisory-related transitive dependencies, Dependabot covers npm, GitHub Actions, and Cargo, and pnpm audits currently pass.

9. **Plugin permission intent is thoughtful.** The plugin API has permission checks, network URL validation, manifest validation, install path filtering, and settings permission checks.

10. **Profile isolation improves development safety.** The `dev` and `daily` profile setup reduces accidental mixing of development and personal data.

## Critical Issues

### 1. Community plugin sandbox is escapable

**Severity:** Critical  
**Confidence:** High  
**Files:** `src/plugins/sandbox.ts`

Community plugins run inside Node `vm.createContext()`, but the context exposes host-backed functions and constructors such as frozen console wrappers, timers, `URL`, `TextEncoder`, `AbortController`, and `structuredClone`. Even with `codeGeneration.strings` and `codeGeneration.wasm` disabled, an exposed host function constructor can recover host process access.

This was verified with a safe runtime probe:

```bash
node -e 'const vm=require("node:vm"); const context=vm.createContext({ console: Object.freeze({ log: console.log.bind(console) }) }, { codeGeneration: { strings: false, wasm: false } }); const result=vm.runInContext("console.log.constructor(\"return process.version\")()", context); console.log(result)'
```

Result: `v24.13.1`.

Impact: a malicious community plugin can bypass declared permissions and access files, environment variables, network, or spawn commands as the Junban process user. This risk is amplified by plugin installation and permission approval endpoints.

Recommended fix: do not treat Node `vm` as a security boundary. Run community plugins in a separate process, worker, container, or other OS-isolated runtime with a narrow RPC API. Until then, disable community plugin execution by default or present it as fully trusted code execution.

### 2. Local API exposure can be abused without a token

**Severity:** Critical / High  
**Confidence:** High  
**Files:** `src/server.ts`, `src/config/api-exposure.ts`, `src/api/plugins.ts`

`API_TOKEN` is optional. `src/server.ts` only installs auth middleware when `env.API_TOKEN` exists, and `hasValidApiToken()` returns true when no token is configured. `src/config/api-exposure.ts` allows unauthenticated loopback binding. No Host-header validation was found.

Impact: a malicious website may be able to use DNS rebinding or localhost targeting patterns to reach the local API, read or mutate task data, change settings, or interact with plugin endpoints. The risk is especially serious when combined with the plugin sandbox escape.

Recommended fix: generate and require a random local API token even for loopback, inject it only into trusted frontend sessions, add strict Host validation for `localhost`, `127.0.0.1`, and `::1`, and require explicit local confirmation for plugin install/permission approval.

### 3. Default Vite inline API exposes an unauthenticated data-wipe endpoint

**Severity:** Critical / High  
**Confidence:** High  
**Files:** `vite-api-routes/misc.ts`, `vite-api-plugin.ts`, `vite.config.ts`, `src/server.ts`

The standalone server guards `/api/test-reset` behind `NODE_ENV === "test" || E2E_MODE === "true"`. The Vite inline middleware version in `vite-api-routes/misc.ts` registers `/api/test-reset` unconditionally and deletes tasks, projects, and tags without auth.

`vite.config.ts` enables `apiPlugin()` during `serve` when `VITE_USE_BACKEND !== "true"`, which is the default `pnpm dev` path.

Impact: a single POST can destroy the developer's dev database at `./data/dev/junban.db`. With `pnpm dev:lan`, this can become a LAN-accessible destructive endpoint.

Recommended fix: mirror the standalone server guard in the Vite route and return 404/403 unless `NODE_ENV === "test" || E2E_MODE === "true"`.

### 4. PATCH schemas are not actually partial

**Severity:** Critical / High  
**Confidence:** High  
**Files:** `src/core/types.ts`, `src/api/tasks.ts`, `src/api/projects.ts`, `src/api/templates.ts`

Update schemas are derived from create schemas that contain defaults. Because `UpdateTaskInput`, `UpdateProjectInput`, and `UpdateTemplateInput` are built with `.partial()` over create schemas, omitted defaults still materialize during parse.

Verified output:

```json
{
  "task": { "priority": 2, "dueTime": false, "tags": [] },
  "project": { "name": "Renamed", "isFavorite": false, "viewStyle": "list" },
  "template": { "name": "Tpl", "tags": [] }
}
```

Impact: PATCHing one field can clear task tags, reset `dueTime`, reset project favorite/view style, or clear template tags.

Recommended fix: split base schemas from create-default schemas. Apply defaults only in create schemas; keep update schemas optional-without-defaults. Add regression tests for single-field PATCH preserving unrelated fields.

### 5. Storage reliability has data-loss and parity risks

**Severity:** High  
**Confidence:** High  
**Files:** `src/db/persistence.ts`, `src/storage/markdown/task-ops.ts`, `src/storage/markdown/project-ops.ts`, `src/db/schema.ts`, `src/db/migrations/*`

Key problems:

- `src/db/persistence.ts` saves sql.js/Tauri data by writing `.tmp`, renaming the live DB to `.bak`, then renaming `.tmp` to final. Startup only checks the final `junban.db` and does not recover `.bak` or `.tmp` states. A crash between renames can look like first-run empty storage.
- Markdown `deleteTask()` deletes the task file and tag index entry only; it does not recursively clean child tasks, comments, activity, or relations like SQLite FKs do.
- Markdown `insertProject()` omits `name` from persisted metadata, while `updateProject()` includes it. Project names can degrade after reload.
- Drizzle schema expects `ON DELETE SET NULL` for `projects.parent_id` and `tasks.section_id`, but committed migrations created those references without `ON DELETE SET NULL`, likely resulting in `NO ACTION` on migrated databases.

Recommended fix: add crash recovery for `.bak`/`.tmp`, add Markdown-vs-SQLite parity tests, add a corrective migration for FK actions, and add storage-level transaction support for multi-step task/tag writes.

## Important Improvements

### Transport duplication and contract drift

**Files:** `src/api/*`, `vite-api-routes/*`, `src/ui/api/*`, `vite-api-plugin.ts`

The Hono API and Vite inline API duplicate substantial behavior and are already divergent:

- Vite tags route only implements `GET /api/tags`; Hono supports more.
- Vite task import performs partial imports without rollback; Hono uses rollback.
- Vite project routes cast bodies and validate less strictly than Hono Zod routes.
- Voice proxy behavior differs between Hono and Vite.

Recommended fix: centralize transport-neutral handlers and schemas, then make Hono, Vite middleware, CLI, MCP, and direct UI service calls thin adapters.

### MCP schema conversion breaks complex tool contracts

**Files:** `src/mcp/schema-converter.ts`, `src/ai/tools/builtin/bulk-operations.ts`

The JSON Schema to Zod converter supports only a small subset and does not recursively handle nested objects or arrays of objects. `bulk_create_tasks.tasks` is advertised as an array of strings instead of task objects, and `bulk_update_tasks.changes` degrades to a string.

Recommended fix: implement recursive conversion for objects, arrays, `required`, enum, bounds, and item schemas, or pass canonical JSON Schema directly if supported by the MCP SDK.

### Runtime validation is inconsistent at external boundaries

**Files:** `src/api/ai.ts`, `src/ai/tools/registry.ts`, `src/plugins/api.ts`, `src/cli/commands/edit.ts`

Several public entry points use TypeScript casts instead of runtime validation:

- AI config/session/memory route bodies are cast.
- AI memory category is cast to a union and written directly.
- Tool registry passes raw args to executors without validating against tool schemas.
- Plugin APIs rely on TypeScript signatures even though plugins are JavaScript at runtime.
- CLI priority parsing can produce `NaN` before service/storage validation.

Recommended fix: validate at core/service/tool boundaries with shared Zod schemas, not only at selected HTTP routes.

### Accessibility needs a focused remediation pass

**Files:** `src/ui/components/*`, `src/ui/views/Settings.tsx`, `src/ui/hooks/useFocusTrap.ts`, `src/ui/themes/*`

High-impact issues include:

- Mobile bottom-nav AI button has no `onClick`, so keyboard activation does nothing.
- Most modals lack focus trap and focus restoration despite an existing `useFocusTrap` hook.
- Several overlays lack `role="dialog"` and `aria-modal="true"`.
- Route changes do not move focus to `<main>` or the new heading.
- Vim-style `j/k` navigation changes selection without moving DOM focus or setting `aria-activedescendant`.
- Muted text color tokens fail WCAG AA contrast in light and dark themes.
- Several primary inputs remove focus outlines without visible replacements.
- Task row actions are hover-visible only and labels do not identify the task.

Recommended fix: start with keyboard reachability, dialog focus management, route focus, contrast tokens, and task action labels. These changes are small and high leverage.

### CI does not run E2E or coverage gates

**Files:** `.github/workflows/ci.yml`, `playwright.config.ts`, `vitest.config.ts`, `package.json`

There are 33 Playwright specs, including user-flow and performance tests, but CI only runs Vitest. `test:coverage` exists, but there is no explicit coverage provider/threshold configuration and no coverage CI gate.

Recommended fix: add a separate Playwright job for functional E2E tests. Add coverage collection and a modest initial threshold or non-blocking report.

### Database indexes and transactions need targeted hardening

**Files:** `src/db/schema.ts`, `src/core/tasks.ts`

The schema has few explicit indexes beyond primary/unique constraints. Likely hot paths such as reminders, project/section task lists, comments, activity, relations, and chat sessions can degrade to scans as local data grows.

Task create/update performs multi-step task/tag writes without a transaction. Duplicate tag names or tag insertion failures can leave partial state.

Recommended fix: add targeted indexes and a storage transaction/domain method for task-with-tags writes. Deduplicate normalized tag names before inserting associations.

### Plugin platform boundary is leaky

**Files:** `src/api/plugins.ts`, `vite-api-routes/plugins.ts`, `src/plugins/builtin/timeblocking/web-proxy.ts`, `src/plugins/builtin/view-runtime.ts`

The built-in timeblocking plugin has a hard-coded RPC route in core plugin API files, and built-in plugin UI imports private app internals. This makes the plugin abstraction less credible as a stable extension boundary.

Recommended fix: either treat rich built-ins as first-party feature modules or provide a generic plugin RPC/route contribution registry with schema-validated handlers.

## Security Review

### What passed

- `pnpm audit --prod --audit-level low` passed.
- Full `pnpm audit --audit-level low` passed.
- No high-confidence SQL injection issue was identified in reviewed paths; Drizzle parameterization is used broadly.
- No high-confidence React XSS issue was identified in reviewed paths; React escaping is used for normal rendering.
- Plugin installer checks archive size, rejects path traversal entries, validates manifest shape, validates manifest ID, and uses HTTPS URL validation.

### Material security risks

| Risk                           | Severity        | Confidence | Summary                                                                                         |
| ------------------------------ | --------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| Escapable plugin sandbox       | Critical        | High       | Node `vm` with host functions is not a security boundary; escape was verified.                  |
| Optional local API auth        | Critical / High | High       | Loopback API can run without token and no Host validation was found.                            |
| Vite `/api/test-reset`         | Critical / High | High       | Default dev inline API exposes unauthenticated destructive reset.                               |
| Weak secret derivation         | Medium          | High       | API keys are encrypted with deterministic device/browser-derived seed; treat as obfuscation.    |
| Plugin network DNS blindness   | Medium          | High       | URL validation blocks literal private hosts but does not resolve/pin DNS before fetch.          |
| Unsigned plugin artifacts      | Medium          | High       | HTTPS download and manifest checks exist, but no signature/checksum/provenance.                 |
| Broad Tauri FS capability      | Low / Medium    | Medium     | Default FS scope includes Documents and Downloads, increasing renderer compromise blast radius. |
| Rust advisory scan unavailable | Unknown         | High       | `cargo audit` was not installed locally.                                                        |

### Documentation mismatch

`.github/SECURITY.md` says API keys are “encrypted at rest with AES-256-GCM.” `docs/guides/SECURITY.md` more accurately describes this as local obfuscation and warns that an attacker who can read the database/local environment can likely decrypt secrets. The public security policy should use the qualified language.

### Security recommendations

1. Disable or isolate community plugin execution until it is outside the main process.
2. Require token auth and Host validation even on loopback API access.
3. Guard `/api/test-reset` in the Vite middleware path.
4. Move secrets to OS keychain/Tauri Stronghold or a user/OS-protected key.
5. Add DNS resolution and address pinning for plugin network fetches.
6. Add plugin artifact signing, checksums, publisher identity, and immutable provenance.
7. Narrow Tauri default FS capabilities to AppData and use file pickers for Documents/Downloads.

## Testing Review

### Commands run

- `pnpm lint`: passed.
- `pnpm format:check`: passed.
- `pnpm typecheck`: passed.
- `pnpm docs:check`: passed.
- `pnpm test`: passed, 240 test files and 2775 tests.
- `pnpm audit --prod --audit-level low`: passed.
- `pnpm audit --audit-level low`: passed.

### Strengths

- Tests span core, storage, UI, AI, plugins, MCP, CLI, parser, API, and integration layers.
- In-memory SQLite and real service wiring are used in several integration paths.
- AI/provider tests avoid real network calls.
- UI tests cover several ARIA and interaction behaviors.
- Playwright configuration exists and self-starts `E2E_MODE=true pnpm dev:full`.

### Gaps

- 33 Playwright E2E specs are not run in CI.
- Performance specs are not run in CI.
- No explicit coverage provider/threshold configuration or coverage gate was found.
- UI tests often mock child components, which is acceptable for unit isolation but increases dependence on E2E coverage.
- Date-dependent E2E specs may become flaky around midnight/month boundaries once CI starts running them.
- `vitest.config.ts` unit project includes `*.test.tsx` broadly but relies on excludes to keep TSX tests out of the Node environment.
- Pre-commit only runs lint-staged; no pre-push type/test gate exists.

### Testing recommendations

1. Add a Playwright CI job for functional E2E tests.
2. Add coverage collection and a modest threshold or non-blocking report.
3. Freeze or inject current date in date-sensitive E2E specs.
4. Add regression tests for PATCH preserving unrelated fields.
5. Add storage crash-recovery and Markdown-vs-SQLite parity tests.
6. Add route parity tests for Hono vs Vite middleware.
7. Add adversarial plugin sandbox tests or, preferably, remove reliance on `vm` for isolation.

## DX Review

### Strengths

- `AGENTS.md`, `CLAUDE.md`, and `docs/README.md` give a clear onboarding path.
- `docs/README.md` has a useful docs ownership map.
- `package.json` scripts are discoverable and conventional.
- `.env.example` is candid about future sync settings and API token exposure.
- Dependabot covers npm, GitHub Actions, and Cargo.
- Release docs and workflow are unusually careful for a desktop app.
- Profile isolation makes `dev` vs daily data behavior clear.

### DX issues

- `pnpm check` does not include `docs:check` or audits, but CI does.
- `docs/guides/SETUP.md` and `docs/guides/CONTRIBUTING.md` describe `pnpm check` as lint/typecheck/test and omit `format:check`.
- PR template asks for `pnpm typecheck`, `pnpm test`, and `pnpm test:e2e`, but omits `pnpm lint` and `pnpm format:check`.
- PR template implies E2E is part of routine validation, but CI does not enforce it.
- `docs/guides/PERFORMANCE.md` is listed in `docs/README.md` but is less discoverable from README/AGENTS/CLAUDE.
- Release build matrix lacks pnpm cache in one job while other release jobs use it.

### DX recommendations

1. Align `pnpm check` with CI or document it as a local subset.
2. Update SETUP/CONTRIBUTING descriptions to include `format:check`.
3. Replace PR template test checkboxes with `pnpm check` plus optional `pnpm test:e2e`, or add lint/format explicitly.
4. Add `PERFORMANCE.md` to the top-level docs tables.
5. Add pnpm caching to the release build matrix job.

## Maintainability Review

### Main maintainability strengths

- Subsystems are easy to locate by directory.
- Named exports and strict TS are generally used.
- Docs ownership map reduces drift risk.
- Tests exist for most subsystems.
- Core services and storage abstractions are recognizable and consistent.

### Main maintainability risks

1. **Hono/Vite/direct-service duplication.** Task, plugin, voice, and project behavior is implemented in multiple adapters with divergent validation and error semantics.

2. **Broad storage interface.** `IStorage` owns tasks, projects, tags, settings, chat, templates, sections, comments, activity, relations, stats, AI memories, and plugin permissions. This makes every storage backend responsible for every feature.

3. **App shell is an orchestration hub.** `AppLayout`, `ViewRenderer`, `AppModals`, and `useAppState` pass many props and mix unrelated concerns. This is manageable today but will slow future UI changes.

4. **Plugin abstraction is inconsistent.** Rich built-ins bypass generic plugin boundaries, while community plugins are treated as sandboxed even though the sandbox is not secure.

5. **Manual web migrations.** `src/db/migrate-web.ts` manually imports migration files and checks only tables/columns, not FK/index parity.

6. **Runtime casts at boundaries.** AI, CLI, tools, plugins, and some Vite routes rely on casts where runtime schemas would be safer.

### Maintainability recommendations

1. Create shared operation handlers and DTO/Zod contracts for routes.
2. Split `IStorage` into capability repositories or service-owned persistence interfaces.
3. Move route/view-specific UI state into feature hooks or contexts.
4. Decide whether built-ins are first-party modules or true plugins, then align boundaries.
5. Generate or validate web migration manifests from Drizzle migration metadata.
6. Add a small set of contract tests for every public adapter.

## Production Readiness

### Ready or close to ready

- Local trusted desktop use.
- Source development with `pnpm dev` or `pnpm dev:full` after guarding test-reset.
- Unit/integration quality gates.
- Documentation-driven onboarding.
- Draft release generation and asset verification.
- Local-first data ownership model.

### Not yet production-grade

- Exposed API service, especially with plugins enabled.
- Community plugin execution as a security boundary.
- Multi-user or public self-hosted deployment.
- Strong encryption-at-rest claims for provider secrets.
- Accessibility compliance.
- i18n/localization readiness.
- Browser/Tauri persistence crash recovery.
- Contract consistency across Hono, Vite, CLI, MCP, AI tools, and plugins.

### Deployment notes

- The current docs correctly frame self-hosting as trusted single-storage mode, not full multi-user SaaS.
- Release workflow is strong, but current release docs acknowledge missing checksums/detached verification and macOS signing limitations.
- CI builds the web app but does not run Tauri builds or Playwright E2E in the normal PR workflow.
- `pnpm build` was not run during this audit because it writes build artifacts to the repository (`dist`/related output), and the audit scope allowed only `CODEBASE_AUDIT.md` as a modification.

## Recommended Roadmap

### Phase 0: Immediate safety fixes

1. Guard Vite `/api/test-reset` behind `NODE_ENV === "test" || E2E_MODE === "true"`.
2. Fix update schemas so PATCH operations do not materialize create defaults.
3. Require local API token and add Host validation, or generate a per-session token for trusted frontend use.
4. Disable or clearly mark community plugins as trusted code until the sandbox is replaced.
5. Update `.github/SECURITY.md` to qualify API-key encryption claims.

### Phase 1: Boundary correctness

1. Centralize shared route handlers and validation schemas for Hono and Vite.
2. Add route parity tests for methods, status codes, error envelopes, and rollback semantics.
3. Add runtime validation to AI routes, tool execution, plugin APIs, and CLI commands.
4. Implement recursive MCP schema conversion or expose canonical JSON Schema.
5. Fix Inworld voice proxy schema drift between Hono and Vite.

### Phase 2: Data integrity and reliability

1. Add sql.js/Tauri `.bak`/`.tmp` recovery on startup.
2. Add corrective FK migration for `projects.parent_id` and `tasks.section_id`.
3. Add targeted indexes for reminders, project/section lists, comments, activity, relations, and chat sessions.
4. Add transaction support for task-with-tags create/update.
5. Add Markdown-vs-SQLite parity tests for cascades, uniqueness, relations, and project name roundtrips.

### Phase 3: Security hardening

1. Move plugin execution into a separate process or OS-isolated runtime.
2. Add plugin artifact signing, checksums, publisher identity, and provenance display.
3. Resolve and pin DNS addresses for plugin network fetches.
4. Move provider secrets to OS keychain/Tauri Stronghold or a user/OS-protected encryption key.
5. Narrow Tauri FS capabilities to AppData by default.
6. Add Rust advisory scanning in CI if feasible.

### Phase 4: UX, accessibility, and quality gates

1. Add `onClick` to the bottom-nav AI button and provide an accessible voice path.
2. Apply `useFocusTrap` and focus restoration to all dialogs and overlays.
3. Focus `<main>` or the new view heading on route changes.
4. Fix muted-text contrast tokens and missing focus rings.
5. Add task-specific ARIA labels and fix nested interactive rows.
6. Add Playwright E2E CI and an axe accessibility smoke suite.
7. Add coverage reporting and thresholds.
8. Introduce a minimal i18n `t()`/message catalog path for new strings.

## Files Reviewed

This audit used targeted reads, grep/glob searches, safe commands, and specialist review passes. Representative files and directories reviewed include:

### Root and project configuration

- `AGENTS.md`
- `CLAUDE.md`
- `README.md`
- `package.json`
- `pnpm-lock.yaml`
- `tsconfig.json`
- `eslint.config.js`
- `vitest.config.ts`
- `playwright.config.ts`
- `vite.config.ts`
- `vite-api-plugin.ts`
- `.env.example`
- `.nvmrc`
- `.husky/pre-commit`

### CI, release, and repository policy

- `.github/workflows/ci.yml`
- `.github/workflows/release.yml`
- `.github/dependabot.yml`
- `.github/pull_request_template.md`
- `.github/SECURITY.md`

### Documentation

- `docs/README.md`
- `docs/guides/ARCHITECTURE.md`
- `docs/guides/SETUP.md`
- `docs/guides/SECURITY.md`
- `docs/guides/RELEASES.md`
- `docs/guides/CONTRIBUTING.md`
- `docs/guides/PERFORMANCE.md`
- frontend/backend/plugin docs referenced from `docs/README.md`

### Server, API, and routing

- `src/server.ts`
- `src/bootstrap.ts`
- `src/bootstrap-web.ts`
- `src/config/env.ts`
- `src/config/api-exposure.ts`
- `src/api/tasks.ts`
- `src/api/projects.ts`
- `src/api/templates.ts`
- `src/api/plugins.ts`
- `src/api/ai.ts`
- `src/api/voice.ts`
- `vite-api-routes/misc.ts`
- `vite-api-routes/tasks.ts`
- `vite-api-routes/tags.ts`
- `vite-api-routes/projects.ts`
- `vite-api-routes/plugins.ts`
- `vite-api-routes/voice.ts`

### Core, database, and storage

- `src/core/types.ts`
- `src/core/tasks.ts`
- `src/db/schema.ts`
- `src/db/queries.ts`
- `src/db/persistence.ts`
- `src/db/migrate-web.ts`
- `src/db/migrations/*.sql`
- `src/storage/interface.ts`
- `src/storage/sqlite-backend.ts`
- `src/storage/markdown/task-ops.ts`
- `src/storage/markdown/project-ops.ts`
- `src/storage/markdown/persistence.ts`

### AI, voice, MCP, and CLI

- `src/ai/tools/registry.ts`
- `src/ai/tools/builtin/bulk-operations.ts`
- `src/ai/voice/adapters/inworld-tts.ts`
- `src/mcp/server.ts`
- `src/mcp/schema-converter.ts`
- `src/cli/commands/edit.ts`
- `src/cli/index.ts`

### Plugins

- `src/plugins/sandbox.ts`
- `src/plugins/api.ts`
- `src/plugins/network-policy.ts`
- `src/plugins/installer.ts`
- `src/plugins/builtin/timeblocking/web-proxy.ts`
- `src/plugins/builtin/view-runtime.ts`
- selected files under `plugins/`

### Frontend

- `src/ui/App.tsx`
- `src/ui/app/AppLayout.tsx`
- `src/ui/app/AppModals.tsx`
- `src/ui/app/ViewRenderer.tsx`
- `src/ui/app/useAppState.ts`
- `src/ui/context/TaskContext.tsx`
- `src/ui/context/PluginContext.tsx`
- `src/ui/hooks/useFocusTrap.ts`
- `src/ui/hooks/useKeyboardNavigation.ts`
- `src/ui/components/BottomNavBar.tsx`
- `src/ui/components/OverdueSection.tsx`
- `src/ui/components/QuickAddModal.tsx`
- `src/ui/components/OnboardingModal.tsx`
- `src/ui/components/PermissionDialog.tsx`
- `src/ui/components/DatePicker.tsx`
- `src/ui/components/TagsInput.tsx`
- `src/ui/components/BulkActionBar.tsx`
- `src/ui/components/RecurrencePicker.tsx`
- `src/ui/components/AddProjectModal.tsx`
- `src/ui/components/task-item/TaskItemActions.tsx`
- `src/ui/components/chat/ChatInput.tsx`
- `src/ui/components/chat/ChatHistory.tsx`
- `src/ui/views/Settings.tsx`
- `src/ui/themes/light.css`
- `src/ui/themes/dark.css`

### Desktop shell

- `src-tauri/tauri.conf.json`
- `src-tauri/capabilities/default.json`
- `src-tauri/Cargo.toml`
- `src-tauri/Cargo.lock`

### Tests

- `tests/` structure across unit, UI, plugin-UI, integration, API, AI, MCP, CLI, storage, parser, and e2e directories.
- `tests/e2e/*.spec.ts` glob with 33 specs.

## Commands Run

All commands were read-only or verification-only. Build commands that write artifacts were intentionally avoided.

| Command                                            | Result                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| `git status --short`                               | Clean worktree before report creation.                           |
| `pnpm lint`                                        | Passed.                                                          |
| `pnpm format:check`                                | Passed.                                                          |
| `pnpm typecheck`                                   | Passed.                                                          |
| `pnpm docs:check`                                  | Passed for 32 markdown files.                                    |
| `pnpm test`                                        | Passed, 240 test files, 2775 tests.                              |
| `pnpm audit --prod --audit-level low`              | Passed, no known vulnerabilities found.                          |
| `pnpm audit --audit-level low`                     | Passed, no known vulnerabilities found.                          |
| Zod update-schema probe via `pnpm exec tsx -e ...` | Confirmed defaults materialize in update schemas.                |
| Node `vm` sandbox probe via `node -e ...`          | Confirmed exposed host function constructor can reach `process`. |
| `cargo audit --version`                            | Failed because `cargo-audit` is not installed.                   |
| Glob `tests/e2e/*.spec.ts`                         | Found 33 Playwright specs.                                       |
| Grep/glob/read searches across source/docs/config  | Used for targeted evidence collection.                           |

## Assumptions and Limitations

1. The audit did not modify source code. The only intended repository modification is this `CODEBASE_AUDIT.md` file.

2. `pnpm build` was not run because it writes build artifacts into the repository, and the user requested no modifications except the audit report.

3. `pnpm test:e2e` was not run. The audit reviewed Playwright configuration and spec coverage, and confirmed E2E is not in CI, but did not execute browser tests.

4. `cargo audit` was not available locally, so Rust dependency advisories were not verified beyond inspecting `Cargo.toml`/`Cargo.lock` and noting pinned Tauri dependencies.

5. No dynamic browser accessibility scan, screen-reader test, or axe run was performed. Accessibility findings are based on source inspection.

6. No production deployment, Tauri desktop build, release signing, updater install, or networked self-hosting scenario was executed.

7. Security findings are based on source review plus two safe local probes. The plugin sandbox escape was confirmed as a capability to recover `process.version`, not escalated to command execution.

8. Performance findings are source/config based. No React Profiler trace or large-dataset benchmark was run.

9. The repository was clean before the report was created. If concurrent changes appear after this point, they were not part of the audit evidence.

10. Scores reflect the codebase at the time of this audit and weigh both current local-first usage and likely production/security expectations.
