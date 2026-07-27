# Agent Interfaces, Hosted Branding, and Tailnet Auth ExecPlan

## Purpose / Big Picture

Make Junban easier for both people and agents to operate without weakening its local-first authority. Deliver one installable Agent Skills standard package that routes between CLI and MCP, expand the released CLI to the same shared agent-tool catalog that MCP uses, replace the hosted browser's generic purple-dot favicon with Junban branding, and re-evaluate the hosted API token against the actual Tailscale threat model.

The complete outcome is one coherent agent interface rather than separate, drifting CLI and MCP instructions. The token review is evidence-led: no authentication control will be removed merely because Tailscale is present.

## Current Baseline And Evidence

- CLI registry surfaces are implemented: `junban tools` (`junban-tool-catalog` v1), `junban tool call <raw_name>`, and static direct kebab commands from `createDefaultToolRegistry()`, with plugin tools exact-call only after load.
- `src/mcp/server.ts` loads plugins and exposes the shared tool registry over stdio, plus Junban resources and prompts. MCP remains source-checkout-only; `junban-cli.tgz` packages the `junban` CLI but no MCP binary.
- CLI packaging bundles only first-party built-ins whose manifest declares exact `ai:tools` (currently timeblocking).
- CLI `--json` / registry surfaces emit exactly one JSON document on stdout and send structured diagnostics, including plugin `console.debug`, to stderr.
- Hosted access is loopback-bound behind Tailscale Serve guidance, exact Host/origin allowlists, and a bearer API token. HA-SEC-001 valid-token-first throttle bypass is implemented.
- Combined skill path settled as `.agents/skills/junban` (`name: junban`), installable via `npx skills add Artificial-Source/Junban@junban`, with progressive `references/cli.md` and `references/mcp.md`.
- Public docs (README, docs index, CLI/MCP/PLUGINS/RELEASES/SETUP/SECURITY, CHANGELOG) synchronized for catalog/skill/packaging/Tailnet auth guidance.
- MCP `today` resources and prompts use UTC; CLI process-local calendar semantics remain local.

## Target Scoring Or Acceptance Contract

- A browser loading source, packaged, or hosted frontend selects Junban's branded favicon rather than the generic purple circle; regression coverage enforces the branded icon ordering and production artifact presence.
- The released/source CLI can discover and execute every shared registered agent tool through schema-derived commands while retaining the existing human task/storage/recovery commands and their contracts.
- Registry-backed commands are JSON-only. They parse and reserialize exactly one executor JSON value, preserve resolved payloads as successful transport results, and emit the existing `{ "error": string, "code": string }` envelope with exit 1 only for Commander/schema/bootstrap/lookup/thrown-execution/invalid-output/cleanup failures. They never infer failure from arbitrary resolved `error` or `success` fields because MCP also treats resolved tool strings as transport success.
- Every registered tool remains reachable by exact raw name through `junban tool call <registry-name> [--input-json <object>]`; omitted input defaults to `{}` for no-argument tools. Built-in tools additionally receive storage-free, statically registered direct kebab-case commands when their alias is legal and unambiguous.
- `junban tools --json` emits deterministic `junban-tool-catalog` version 1 JSON sorted by raw name with a locale-independent comparator. Every entry includes raw `name`, additive `origin` (`builtin` or `plugin`), raw `source`, `command` or `null`, `commandUnavailableReason` (`dynamic-plugin-tool`, `reserved-command`, `ambiguous-alias`, `invalid-alias`, or `null`), `description`, and exact `inputSchema`.
- Tool execution and MCP delegate to the same `ToolRegistry` and `ToolContext`; no domain behavior is reimplemented in CLI handlers.
- Existing commands and adapter names win on collision. Every ambiguous direct alias is omitted rather than selected by registry/load order; exact-name execution remains available.
- One `.agents/skills/junban/SKILL.md` (`name: junban`) routes by intent: CLI for one-shot shell/JSON/recovery workflows, MCP for persistent agent sessions/resources/prompts. Detailed CLI and MCP material lives in one-level reference files.
- The skill is installable as `Artificial-Source/Junban@junban`, discoverable from checkout-local `.agents/skills/junban/`, and its frontmatter/links/safety phrases pass `tests/docs/agent-skill.test.ts`.
- Skill/docs teach full IDs, CLI local-day versus MCP UTC-day behavior, source versus released packaging, independent storage profiles, single-owner packaged AppData isolation, destructive-operation confirmation, and stdout/stdio purity.
- The Tailnet token review states actors, trust boundaries, and residual risks. The default remains fail-closed API authentication unless a separately reviewed cryptographic application identity replaces it. A correct token bypasses and clears an address's invalid-credential throttle so one peer behind a shared Tailscale Serve loopback proxy cannot lock out every authorized client.
- README, CLI/MCP docs, setup/security guidance, contributor maps, changelog, tests, and this plan agree with shipped behavior.

## Progress

- [x] Confirmed the combined-skill direction and Agent Skills packaging rules.
- [x] Mapped current CLI, MCP, tool-registry, storage-profile, and hosted-access contracts.
- [x] Reproduced the favicon cause from `index.html` and compared Shikin's branded-icon declaration.
- [x] Replaced the generic data favicon with branded Junban PNG declarations and added focused regression coverage.
- [x] Ran the high-risk planning gate; AIF-001 through AIF-004 required the frozen schema, output, packaging, and lifecycle contracts recorded below.
- [x] Revised and re-ran the planning gate; AIF-001 through AIF-004 are fixed and the plan is approved for implementation.
- [x] Implement shared CLI/MCP tool-catalog parity and contract tests.
- [x] CLI packaging limited to first-party exact-`ai:tools` built-ins; plugin tools remain exact-call only.
- [x] Implement and validate `.agents/skills/junban` with progressive CLI/MCP references and `tests/docs/agent-skill.test.ts`.
- [x] Synchronize README, docs index, CLI/MCP/PLUGINS/RELEASES/SETUP/SECURITY, and CHANGELOG for skill, catalog, packaging, and Tailnet auth guidance.
- [x] Completed the Tailnet/API-token threat-model review: mandatory application auth remains required; HA-SEC-001 remediated in code and documented.
- [x] Fixed HA-SEC-001 with valid-token-first admission and shared-address bucket reset; security/setup guidance synchronized.
- [x] Isolated cold CLI process suites into a serial `pnpm test:cli-process` lane (build once + standalone Vitest config) so full-suite runs no longer race `dist-node` rebuilds or time out healthy Markdown storage suites; focused config/process evidence recorded below.
- [x] Fixed final API-contract review findings CT-001 through CT-006 with focused code, executable/unit coverage, installed-skill link validation, and synchronized docs; see the stable ledger below.
- [x] Passed integrated build, package/process smoke, docs, contract, coverage, and specialist re-review gates under Node 22.22.0.
- [ ] Merge through an owner-authorized pull request; CI is advisory but remains visible.

## Final API-contract review ledger

| ID     | Status | Resolution and evidence                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CT-001 | fixed  | CLI registry and MCP stdio setup now redirect and restore `console.debug` with log/info/warn. A direct adapter test verifies restoration, the MCP source-purity test locks redirect/restore wiring, and an approved disposable community plugin emits debug output during activation, tool execution, and unload while executable CLI coverage parses exactly one stdout JSON document and finds all diagnostics on stderr. |
| CT-002 | fixed  | Catalog v1 adds `origin: "builtin" \| "plugin"` while preserving raw `source`. Core classification requires `source === "builtin"` plus an exact key in the static built-in alias decision map. A collision test proves a scoped tool whose plugin/source ID is `builtin` remains plugin-origin, exact-call only, and `dynamic-plugin-tool`; docs and skill filtering use `origin`. Plugin ID compatibility is unchanged.   |
| CT-003 | fixed  | MCP docs and installed reference now state only the verified process-lifetime stdio model: clients terminate the spawned child, and the current SIGINT path exits without an awaited cleanup or `onUnload()` promise. Runtime behavior is unchanged.                                                                                                                                                                        |
| CT-004 | fixed  | Public catalog ordering uses raw `<`/`>` equality comparison rather than host-locale `localeCompare`; non-ASCII coverage asserts canonical order without changing global locale.                                                                                                                                                                                                                                            |
| CT-005 | fixed  | New CLI adapter/command/process tests derive expected names and counts from `createDefaultToolRegistry()` or static plan definitions while preserving nonempty, uniqueness, complete parity, and alias checks. Unrelated pre-existing AI count tests were not changed.                                                                                                                                                      |
| CT-006 | fixed  | Installed skill canonical docs use stable public developer-branch GitHub URLs; only packaged reference links remain relative. The skill test copies the package to a standalone temporary directory, checks every local Markdown target remains within and resolves from that copy, and removes the copy in `finally`.                                                                                                      |

The six named findings are fixed. The focused re-review closed all six with no direct remediation regression and no material API-contract issue; only merge/remote-CI completion remains open.

## Surprises & Discoveries

- The reported missing favicon is not a missing production asset: the first declared favicon is intentionally a generic purple data-URI circle, so browsers can legitimately ignore the later branded PNGs.
- Junban's MCP server already uses `services.toolRegistry`; the most maintainable CLI expansion is an adapter over that same registry rather than many new domain handlers.
- MCP is not part of `junban-cli.tgz`. The skill must not invent `junban mcp` until packaging intentionally changes.
- MCP `today` resources and prompts use UTC; CLI `--today` uses the process-local calendar day.
- HA-SEC-001: Hosted Access and the packaged renderer share an immediate loopback socket identity. The invalid-auth limiter previously ran before token validation, allowing any reachable invalid client to lock correct-token requests out after 20 failures.
- Settled skill package path is `.agents/skills/junban` with skill `name: junban` (not `skills/junban-cli-mcp`), matching `npx skills add Artificial-Source/Junban@junban`.
- Docs and the skill intentionally avoid freezing core tool counts; `junban tools` / `tools/list` remain authority.

## Decision Log With Alternatives Compared

- Decision: ship one combined skill (`name: junban`) under `.agents/skills/junban/` with separate one-level CLI and MCP references. Two independent skills were rejected because users think in Junban tasks rather than transports, shared storage/safety rules would duplicate and drift, and installation/discovery would be worse. An umbrella plus two subskills was rejected as unnecessary three-package overhead.
- Decision: preserve existing human CLI commands and add shared registry-driven commands. Reimplementing projects/tags/reminders/planning as bespoke handlers was rejected because it duplicates schemas and behavior already shared by MCP and AI. Exact raw-name `tool call` is the complete fallback; schema-derived direct built-in commands provide the ordinary UX.
- Decision: reserve `add`, `list`, `done`, `edit`, `delete`, `storage`, `recovery`, `tools`, `tool`, and `help` as command names, plus `help`, `version`, `json`, and `input-json` as adapter option names. Direct aliases replace each run of underscores with `-`, split camel-case boundaries, lowercase the result, and must match `^[a-z0-9]+(?:-[a-z0-9]+)*$`. If multiple raw names map to one alias or an alias is reserved, all affected direct aliases are omitted.
- Decision: static direct commands are generated only from `createDefaultToolRegistry()` and therefore keep root/direct help storage-free. Plugin tools are dynamic and use exact-name execution; the live catalog reports their direct command as `null` with `dynamic-plugin-tool`.
- Decision: each direct command accepts schema-derived property flags and `--input-json <object>`. String, finite number, integer, and boolean properties use explicit values (`true`/`false` for booleans); enum values are checked. Arrays, objects, unions, and null-capable values are JSON-decoded. Unknown/additional properties are supplied only through `--input-json` and remain subject to registry validation. Repeated flags and a property supplied by both paths are rejected. Values/IDs beginning with `-` use `--option=-value` or `--input-json`.
- Decision: registry commands always use JSON output; `--json` is accepted as a compatibility no-op and never forwarded to a tool. Before imports/bootstrap, an argv classifier recognizes `tools`, `tool call`, and every static direct alias unless help/version is requested, then routes console log/debug/info/warn to stderr. Help/version remain ordinary human text and storage/plugin-free.
- Decision: catalog `source` remains raw registry source for compatibility, while additive v1 `origin` is authoritative provenance. Only exact names present in the static built-in alias decision map with raw source `builtin` receive built-in origin/direct alias treatment; a plugin ID of `builtin` remains valid and its scoped tools remain plugin-origin and exact-call only.
- Decision: the registry-backed output adapter buffers success, restores/cleans the runtime, then writes exactly one parsed/reserialized JSON value. Malformed or multiple executor JSON values become `TOOL_OUTPUT_INVALID`; unknown raw names become `TOOL_NOT_FOUND`; adapter/schema failures use `VALIDATION_ERROR`; thrown coded errors preserve their code; other failures use `CLI_ERROR`. Cleanup failure prevents a buffered success and returns nonzero `CLI_ERROR`.
- Decision: keep CLI and MCP transport semantics explicit. CLI is ideal for one-shot shell automation, exact JSON, storage migration, and recovery. MCP is ideal for persistent AI clients, live tool discovery, resources, and prompts.
- Decision: remove the generic data-URI favicon instead of adding another asset. The existing Junban PNGs are correct, production-copied, and visually verified.
- Decision: retain the API token by default. Tailscale controls network reachability, while Junban's token controls application mutation. Junban currently has no validated Tailnet-user identity boundary and must not trust spoofable proxy headers or infer authorization from reachability.
- Decision: correct credentials clear and bypass the invalid-auth failure bucket; throttling applies only to invalid credentials. Switching to `X-Forwarded-For` or Tailscale identity headers was rejected because direct loopback callers can spoof them without an explicit trusted-proxy boundary.
- Decision: do not bundle MCP into the released CLI in this milestone. That changes package/runtime ownership and needs a separate release decision; the skill will state source-checkout MCP truthfully.
- Decision: CLI tarball bundles only first-party built-ins with exact manifest permission `ai:tools`; other built-ins stay out of the CLI package.

## Outcomes & Retrospective

Implementation of CLI registry surfaces, HA-SEC-001, favicon, skill package, documentation synchronization, and the six named CT review remediations is complete on the feature branch line. The integrated check, coverage, production build, package/process smoke, skill installation, and final specialist re-review gates passed; merge and remote advisory CI remain pending.

## Context And Orientation

Primary implementation surfaces:

- `index.html`, `public/images/`, `tests/config/`
- `src/cli/index.ts`, `src/cli/tool-adapter.ts`, `src/cli/tool-commands.ts`, `tests/cli/`
- `src/ai/tool-registry.ts`, `src/ai/tools/registry.ts`, `src/ai/tools/types.ts`
- `src/mcp/context.ts`, `src/mcp/tools.ts`, `src/mcp/server.ts`, `tests/mcp/`
- `.agents/skills/junban/SKILL.md`, `.agents/skills/junban/references/{cli,mcp}.md`
- `tests/docs/agent-skill.test.ts`
- `scripts/docs-check.ts`, `docs/backend/CLI.md`, `docs/backend/MCP.md`
- `docs/guides/SETUP.md`, `docs/guides/SECURITY.md`, `docs/backend/PLUGINS.md`, `docs/guides/RELEASES.md`
- `README.md`, `CHANGELOG.md`

Data and authority constraints:

- Repository scripts `pnpm cli` and `pnpm mcp` inject the `dev` profile. Raw source entrypoints and the installed `junban` binary retain `loadEnv()`'s `daily` defaults, including paths relative to the invocation directory.
- Released examples require Node 22, an explicit absolute dedicated `DB_PATH`, and an explicit absolute `PLUGIN_DIR` when stable community-plugin discovery is intended.
- Packaged desktop and hosted web have one sidecar-owned AppData SQLite database; CLI/MCP must not open it directly.
- Tool and CLI structured output must not include task content in diagnostics.
- `delete_task`/`junban delete` is permanent; completion may generate recurrence occurrences; recovery restore replaces a database generation under an exclusive guard.

## Full Plan Of Work

1. Remove the generic data-URI favicon, retain branded PNG/apple declarations, and add an index/production-build regression check.
2. Implement a pure CLI contract adapter around `ToolDefinition`: frozen alias conversion/reservations, top-level property options, strict scalar/JSON decoding, duplicate rejection, exact raw-name fallback, deterministic versioned catalog, and parsed/reserialized JSON output.
3. Keep command discovery storage-free by deriving direct commands from a separate static default registry. Existing commands, root/help/version, storage, and recovery never load plugins. Direct built-in execution bootstraps services but does not activate plugins.
4. For `tools --json` and `tool call`, redirect `console.log/debug/info/warn` to stderr before bootstrap, then bootstrap and await `pluginLoader.loadAll()`. Only successfully registered tools enter the catalog/call surface; partial activation leaves core tools available, and an absent requested tool returns `TOOL_NOT_FOUND`.
5. Await `pluginLoader.dispose()` before `closeStorage()` on every catalog/exact-call success or failure. Buffer success until cleanup passes. Preserve the legacy no-plugin lifecycle for existing and direct built-in commands.
6. Extend `build:cli` to bundle each qualifying exact-`ai:tools` first-party built-in as Node 22 ESM under `dist-node/plugins/builtin/<id>/index.mjs`, rewrite its packaged manifest `main`, and include those files in `junban-cli.tgz`. Keep community plugin loading rooted at explicit `PLUGIN_DIR`.
7. Add tests for catalog determinism, exact fallback, core aliases, reminders, projects/tags, planning/query, enums/booleans/numbers/structured inputs, required/additional properties, duplicate flags, dash-leading values, reserved/ambiguous aliases, plugin activation/absence/output noise/malformed output, help/version precedence, cleanup/unload, and exactly-one-JSON stdout with correct exit codes.
8. Add installed-tarball smoke outside the checkout with absolute disposable `DB_PATH`/`PLUGIN_DIR`; activate a bundled first-party tool plugin, compare its live catalog to source MCP for the same profile/plugin state, inspect tar contents, and prove packaged AppData remains untouched.
9. Add `.agents/skills/junban/SKILL.md` plus `references/cli.md` and `references/mcp.md`. Keep the main skill concise and route reference loading by intent. State repository-script versus raw/installed profile truth exactly.
10. Add `tests/docs/agent-skill.test.ts` for frontmatter, reference links, safety/contract phrases, and public doc links without brittle line or tool counts. Update README/docs installation and usage links.
11. Record the Tailnet threat model and recommendation. Retain mandatory token auth, move valid-token handling ahead of invalid-credential throttling to close HA-SEC-001, and document enrollment/rotation without transferring tokens through URLs or cookies.
12. Run focused docs/skill validation now; leave broad integrated build/package smoke and specialist review for the remaining gates.

## Concrete Steps

Planned commands, updated as implementation settles:

```bash
pnpm exec vitest run tests/config/branding.test.ts
pnpm exec vitest run tests/config/vitest-config.test.ts
pnpm exec vitest run tests/cli/commands.test.ts tests/cli/tool-commands.test.ts
pnpm test:cli-process
pnpm exec vitest run --project unit tests/storage/markdown-backend.test.ts tests/storage/sqlite-backend.test.ts
pnpm exec vitest run tests/mcp/tools.test.ts tests/mcp/resources.test.ts tests/mcp/prompts.test.ts
pnpm exec vitest run tests/docs/agent-skill.test.ts
pnpm build:cli
pnpm docs:check
pnpm exec prettier --check <changed markdown/ts>
git diff --check
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm test
```

A released-CLI smoke will install `pnpm pack`/the CLI tarball into a disposable per-user prefix and use an isolated absolute `DB_PATH`. MCP smoke will use an in-memory or disposable source profile and stdio client, never packaged AppData.

## Validation And Acceptance

Evidence will be recorded here as each gate completes.

- Planning gate: AIF-001 (schema/collision/fallback/catalog), AIF-002 (stdout/error semantics), AIF-003 (packaging/profile truth), and AIF-004 (plugin lifecycle/help behavior) were fixed in the plan; focused re-review returned `APPROVED` with no blocker.
- Favicon gate: `pnpm exec vitest run tests/config/branding.test.ts` passed 4/4; focused Prettier and `git diff --check` passed. The test rejects data favicons, requires the branded 32px declaration first, and verifies all three PNG signatures/dimensions. `pnpm build` passed and a post-build assertion verified the same HTML ordering plus all three `dist/images/` assets.
- HA-SEC-001 gate: under Node 22.22.0, `pnpm exec vitest run tests/api/server-app.test.ts` passed 13/13. The regression saturates the shared address bucket, preserves invalid-request 429, admits the correct token, proves bucket reset through the next invalid 401, and preserves per-app isolation. An initial local run under unsupported Node 24 failed before tests because the checked-in native addon is ABI 127; rerunning under the required Node 22 passed unchanged.
- CLI registry gates: tool-adapter/tool-commands/tool-executable suites and `ai:tools`-only packaging proof landed on the feature branch prior to documentation.
- Documentation/skill gate (this milestone): under Node 22, focused Prettier on changed markdown/TS, `pnpm exec vitest run tests/docs/agent-skill.test.ts` (3/3), `pnpm docs:check`, optional Agent Skills `quick_validate.py` when present, and `git diff --check` passed for the skill/docs commit. A follow-up docs-accuracy commit corrected the CLI reference table, private disposable demo paths, fail-closed task-id capture, CLI architecture wording, SETUP v2.0.8 public-release truth, CHANGELOG “first public v2 release” phrasing, compact/pretty output wording, and this plan’s packaging step. `npx skills add . --list` discovered `junban`, and a disposable local install copied the complete skill package successfully.
- Full-suite contention diagnosis (harness-only): `tests/cli/executable.test.ts` and `tests/cli/tool-executable.test.ts` each invoked `scripts/build-cli.mjs` from `beforeAll` (destructive `dist-node` delete/rebuild) and together spawned ~46 cold Node CLI processes inside Vitest’s ordinary high-parallel unit pool. Mixed with fsync-heavy Markdown suites, unrelated healthy tests exceeded the 5s default timeout; storage-only and focused runs passed, the minimal mixed repro failed, and `maxWorkers=1` passed. Concurrent builds could also surface `MODULE_NOT_FOUND` from `dist-node` deletion races. Fix: exclude both files from the ordinary `unit` project; add standalone `vitest.cli-process.config.ts` (`maxWorkers: 1`, `fileParallelism: false`, exact include of both suites); remove per-file build hooks; add `pnpm test:cli-process` (`pnpm build:cli && vitest run --config vitest.cli-process.config.ts`); make `pnpm test` run unit/ui/plugin-ui then the serial process lane; keep `test:watch` on the three regular projects only; run `test:cli-process` before coverage over only the three regular projects. Config coverage lives in `tests/config/vitest-config.test.ts`. Focused validation under Node 22.22.0: Prettier on changed files; `pnpm exec vitest run tests/config/vitest-config.test.ts` 3/3; initial `pnpm test:cli-process` 2 files / 15 tests; ordinary `--project unit` storage mixed files (`markdown-backend`, `sqlite-backend`, `markdown-capacity-accounting`, `cli/storage-migrate`) 4 files / 267 passed / 2 skipped; unit project filter correctly reports no match for the two process suites; `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, and `git diff --check` passed. After CT remediation added one executable debug-purity case, the final process lane passed 2 files / 16 tests repeatedly.
- CT-001..CT-006 focused gate under Node 22.22.0: final CLI adapter/command + MCP + installed-skill tests passed 5 files / 42 tests; `pnpm test:cli-process` rebuilt the CLI and passed 2 files / 16 tests, including approved community-plugin activation/execution/unload `console.debug` stdout purity. `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, focused Markdown/TypeScript Prettier, and `git diff --check` passed. A fresh dependency install in the isolated worker initially omitted the local better-sqlite3 native binding; `pnpm rebuild better-sqlite3` restored the required Node ABI 127 binding before successful worker checks.
- Final integrated gate under Node 22.22.0: `pnpm check` passed lint, format, 49-document docs validation, immutable workflow pins, migration-chain validation, typecheck, 392 regular Vitest files (4,870 passed / 5 skipped), and the serial CLI lane (2 files / 16 passed). `pnpm test:coverage` repeated the complete matrix and passed coverage thresholds (77.34% statements, 68.03% branches, 78.07% functions, 79.49% lines). `pnpm build` passed, including production theme validation; the earlier built-HTML favicon assertion and browser evaluation selected `/images/favicon-32x32.png`. The focused API-contract re-review marked CT-001 through CT-006 fixed, found no direct remediation regression, and reported no material API-contract issue.

Minimum acceptance:

- branded favicon selected in built/served HTML;
- existing CLI compatibility tests remain green and prove no plugin activation for legacy/help/storage/recovery paths;
- core tools have either a unique direct command or an intentional catalog reason, with representative task, reminder, project, tag, planning/analytics, bulk/structured, and error execution coverage;
- CLI catalog and MCP expose the same loaded registry names for the same profile/plugin set, including activated packaged first-party tool plugins;
- exact fallback, deterministic catalog, exactly-one-document stdout, logical-success preservation, typed nonzero transport errors, malformed output, plugin console noise, and failure cleanup pass executable tests;
- source and packaged CLI smokes run outside the checkout with explicit absolute data/plugin paths and do not touch user or packaged data;
- skill frontmatter/reference/docs-link checks pass;
- docs and build pass;
- HA-SEC-001 proves 20 invalid attempts still throttle an invalid 21st request, a correct token immediately succeeds and clears the shared-address bucket, and the next invalid request starts at 401;
- no open material API-contract or security finding remains.

## Idempotence And Recovery

- Favicon and skill changes are static and revertible.
- CLI tool commands operate through existing domain services and inherit their transaction/idempotency contracts; the adapter must not retry mutations itself.
- Validation uses private disposable databases and removes temporary installs.
- Existing storage/recovery commands remain isolated from active bootstrap. If CLI integration destabilizes them, revert the adapter without changing storage formats.
- No API-token behavior changes without a separate reviewed migration path; retaining the token requires no user data migration.

## Reviewers And Checkpoints

- Architecture planning checkpoint for shared registry-to-CLI command generation and collision/packaging behavior.
- Security checkpoint for Tailnet reachability versus application authorization, proxy-header trust, token storage, and compromised-device actors.
- Final API contract reviewer for CLI compatibility, schema mapping, stdout/error contracts, and MCP parity.
- Documentation/skill checks for installability, progressive disclosure, factual packaging/storage guidance, and discoverability.

## Artifacts And Notes

- User favicon evidence: `/tmp/pi-clipboard-f7afafd3-88f5-4b9a-8d96-d9d8172bbb39.png` (generic purple circle selected in the Tailnet browser tab).
- Shikin reference skill: `/home/xn3/Projects/Personal/ASF/Valute/skills/shikin-cli-mcp/SKILL.md`.
- Official Agent Skills specification: <https://agentskills.io/specification>.
- Skill package: `.agents/skills/junban/` (`SKILL.md`, `references/cli.md`, `references/mcp.md`).
- Skill test: `tests/docs/agent-skill.test.ts`.

## File Map (documentation / skill milestone)

| Path                                      | Role                                   |
| ----------------------------------------- | -------------------------------------- |
| `.agents/skills/junban/SKILL.md`          | Combined decision workflow skill       |
| `.agents/skills/junban/references/cli.md` | Progressive CLI contract examples      |
| `.agents/skills/junban/references/mcp.md` | Progressive MCP launch/discovery       |
| `tests/docs/agent-skill.test.ts`          | Frontmatter, links, safety phrases     |
| `README.md`                               | Public skill install entry             |
| `docs/README.md`                          | Docs index + ownership                 |
| `docs/backend/CLI.md`                     | Catalog/direct/exact surfaces          |
| `docs/backend/MCP.md`                     | Parity, source launch, UTC today       |
| `docs/backend/PLUGINS.md`                 | CLI `ai:tools` packaging               |
| `docs/guides/RELEASES.md`                 | CLI tarball plugin scope               |
| `docs/guides/SECURITY.md`                 | Tailnet vs token + throttle order      |
| `docs/guides/SETUP.md`                    | CLI/MCP profile truth + token guidance |
| `CHANGELOG.md`                            | Unreleased feature/docs notes          |
| `goals/agent-interfaces/execplan.md`      | This plan                              |
