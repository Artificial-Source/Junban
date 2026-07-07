# Junban 9+ Recheck ExecPlan

## Purpose / Big Picture

Independently verify whether the current Junban remediation worktree honestly supports a 9+/10 claim across the audit areas defined by `CODEX_GOALS_9_PLUS_MATRIX.md` and `CODEX_9_PLUS_RECHECK_GOAL_INSTRUCTIONS.md`.

This was a verification pass, not a remediation pass. I did not change application source code. The only intended new artifact is this recheck ExecPlan/report. I treated `goals/junban-9-plus-remediation/execplan.md` as a claim to verify, not as proof.

Final result: **reject the current 9+ claim**. The worktree is substantially improved and the broad validation bundle passes, but multiple required known blockers are still present. A realistic score is closer to **~7.6/10 overall** for the trusted local-first target, with some areas conditional and several areas clearly below 9.

## Scope and non-goals

In scope:

- Required context reads: `CODEBASE_AUDIT.md`, `CODEX_GOALS_9_PLUS_MATRIX.md`, `CODEX_9_PLUS_GOAL_INSTRUCTIONS.md`, `CODEX_9_PLUS_RECHECK_GOAL_INSTRUCTIONS.md`, `goals/junban-9-plus-remediation/execplan.md`, `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, and `PLANS.md`.
- Current worktree/diff inspection, required validation commands, targeted probes, docs grep/read checks, and focused domain reviews.
- Every mandatory recheck area and every known blocker from the recheck instructions.

Out of scope:

- Fixing blockers.
- Re-scoping 9+ to mean only “better than the original audit.”
- Claiming untrusted plugin marketplace, public multi-user SaaS, or strong local secret protection where the code does not implement it.

## Verification matrix

| Area | Verdict | Honest score | Evidence summary |
| --- | --- | ---: | --- |
| Overall | not 9+ | 7.6 | Validation passes, but security/auth, API contracts, type safety, DB atomicity, a11y, i18n, docs, and architecture blockers remain. |
| Security | conditional | 7.8 | Host/token work improved, but unauthenticated runtime token bootstrap, deterministic secrets, broad Tauri FS/CSP, and docs mismatch remain. |
| Auth/Authz | conditional | 8.0 | Non-loopback bind now requires `API_TOKEN`, but `/api/session-token` still returns the runtime bearer token without auth in no-`API_TOKEN` mode. |
| Secrets | not 9+ | 5.8 | `src/utils/crypto.ts` still derives keys from user-agent/hostname/username, not OS keychain, Stronghold, or user-protected secret. |
| Plugin Trust | conditional | 8.0 | Docs mostly admit trusted-local plugin posture and community mode is gated, but docs still contain misleading “per-domain prompt” and “Plugin sandbox” phrasing. Node `vm` remains a compatibility runtime. |
| API Contracts | not 9+ | 6.5 | Vite import route still lacks Hono rollback semantics; Vite JSON routes generally lack default body limits; direct-services/plugin APIs still rely on TS types in public JS paths. |
| Type Safety | not 9+ | 6.6 | PATCH schema bug is fixed, but public plugin task/project/tag APIs and direct-services AI config do not runtime-validate full payloads before mutation. |
| Database/Storage | not 9+ | 7.3 | Migration/recovery/Markdown work improved, but task create/update/updateMany tag writes are still multi-step without transaction/rollback. |
| Reliability/Observability | conditional | 7.6 | Storage recovery exists, but task/tag partial failures remain and no durable status surface proves recovery/plugin/auth/AI/migration failures are 9+ observable. |
| Frontend UX | conditional | 7.8 | Route focus and bottom nav improved; key high-traffic dialogs still lack focus trap/restore coverage/implementation. |
| Accessibility | not 9+ | 6.0 | Nord muted contrast fails WCAG AA; primary inputs remove visible focus outlines; several dialogs lack focus traps/restoration. |
| Performance | conditional | 8.0 | Perf tests/budgets exist but are not CI-gated; build still emits large AI/voice chunk warnings. Performance evidence is promising, not 9+ enforceable. |
| i18n Readiness | not 9+ | 5.0 | Only six nav messages in a tiny catalog, no UI locale switch, no broad string migration, and no required frontend docs coverage. |
| Docs/DX | not 9+ | 7.4 | Docs checks pass, but security docs contradict themselves, changelog reference link is missing, i18n ownership docs are absent, and performance discoverability is incomplete. |
| Testing/CI | conditional | 8.0 | `pnpm check`, coverage, smoke E2E, audits, build pass; coverage thresholds are very low, full E2E/perf are not gates, and tests miss several known blockers. |
| Architecture | not 9+ | 7.0 | Hono/Vite/direct-services duplication and broad plugin/storage boundaries remain material 9+ blockers. |
| Production Readiness | not 9+ | 7.0 | Stronger than baseline for trusted local use, but not 9+ with current secrets, Tauri surface, contract drift, a11y, and accepted plugin-marketplace limitations. |

## Progress

- [x] Read all required context and repo guidance.
- [x] Created and maintained `goals/junban-9-plus-recheck/execplan.md`.
- [x] Captured current worktree state (`git status --short`, `git diff --stat`).
- [x] Ran the required validation bundle or recorded blocker (`cargo audit` unavailable).
- [x] Ran targeted probes for Vite import rollback, plugin API runtime validation, task/tag atomicity, and Nord contrast.
- [x] Performed focused reviews for security/auth/plugins/secrets/Tauri, API/contracts, DB/storage/reliability, frontend/a11y/i18n/performance, docs/DX/testing, and architecture.
- [x] Rechecked every known blocker and recorded fixed/present/conditional status.
- [x] Produced final reject verdict and honest rescoring.

## Surprises & Discoveries

- The remediation ExecPlan claims a final 9.1 overall score, but several blockers it specifically says were resolved remain present in the current code.
- Broad validation commands pass cleanly, which confirms baseline health but also demonstrates that the current test suite does not cover multiple blocker edge cases.
- The strongest remaining blockers are straightforward to verify from source: Vite import is still partial-success, Vite non-voice JSON has no default body cap, plugin APIs forward invalid JS inputs, task/tag writes are not atomic, and Nord muted contrast is far below AA.
- Background specialist agents completed after the direct review and corroborated the rejection. They added material findings to incorporate: an ignored Tauri updater private key exists in the worktree, plugin `network.fetch()` is DNS-blind, Inworld TTS adapter/proxy field names drift so selected voice/model/audio settings can be silently dropped, Markdown still lacks SQLite-equivalent integrity enforcement, added SQLite indexes are not used by common task-list filters, web migration `0010` parity checks can miss some indexes, storage/recovery diagnostics are mostly console-only rather than durable, MCP docs are stale/contradictory about the recursive schema converter, `JUNBAN_PROFILE` is undocumented, and UTILS/MCP docs still contain brittle stale counts.

## Decision Log

- **Scoring posture:** Used the trusted local-first desktop/local-network target allowed by the instructions. I did not require public SaaS hardening, but I did require honesty about local token bootstrap, trusted plugins, deterministic secrets, Tauri blast radius, and unimplemented marketplace/process isolation.
- **Remediation stance:** Did not fix code. The goal explicitly says to recheck and report.
- **Verdict threshold:** Any mandatory area with an unresolved known blocker that the matrix treats as 9+ evidence cannot be scored 9+. Passing tests is necessary but not sufficient.

## Known blocker status

| Blocker | Status | Evidence |
| --- | --- | --- |
| Unauthenticated runtime token bootstrap via `/api/session-token` | Present / conditional risk | `src/server.ts:318-322` and `vite-api-routes/security.ts:56-60` return the runtime bearer token when `API_TOKEN` is unset; the path is auth-exempt at `vite-api-routes/security.ts:31-37`. |
| Deterministic local secret derivation | Present | `src/utils/crypto.ts:29-40` derives from browser user-agent or hostname+username with static suffix. |
| Broad Tauri FS capability | Present | `src-tauri/capabilities/default.json:17-24` allows write/remove/rename/read-dir and `:31-32` scope Documents/Downloads. |
| Broad Tauri `connect-src https:` | Present | `src-tauri/tauri.conf.json:23-24`. |
| Plugin network docs must not claim per-domain prompts | Present docs contradiction | `docs/guides/SECURITY.md:96` says “Prompted per-domain,” while `:116` admits enforcement is coarse-grained and not per-domain. |
| Plugin network private-target blocking | Present | `src/plugins/network-policy.ts:99-126` checks the literal hostname only, then `src/plugins/api.ts:277-288` calls `fetch()` without DNS resolution/address pinning. A public DNS name resolving to loopback/private IP can bypass the private-host intent. |
| Plugin runtime docs must admit trusted local code / `vm` not hostile sandbox | Mostly fixed, with docs residue | `src/plugins/sandbox.ts:6-10`, `docs/plugins/API.md:61`, `docs/plugins/README.md:51` are honest; `docs/guides/CONTRIBUTING.md:234` still labels “Plugin sandbox” with “restricted environment” phrasing. |
| Tauri updater private key in worktree | Present local-state blocker | `src-tauri/keys/update.key` exists in the current worktree; `.gitignore:13-14` says it must never be committed and release workflow uses secret `TAURI_SIGNING_PRIVATE_KEY` at `.github/workflows/release.yml:196-200`. |
| Vite `/api/tasks/import` rollback/parity | Present | `vite-api-routes/misc.ts:53-102` loops tasks and returns partial success/errors. Hono uses `importTasksWithRollback` at `src/api/tasks.ts:115-123`. Targeted probe returned `{ imported: 1, errors: [...] }` after first task succeeded and second failed. |
| Vite default non-voice body limits | Present | `vite-api-routes/types.ts:23-39` only enforces a limit when `maxBytes` is passed; most JSON routes call `parseBody(req)` with no limit (rg evidence across AI/comments/projects/tasks/templates/plugins). |
| Inworld voice adapter/proxy contract drift | Present | `src/ai/voice/adapters/inworld-tts.ts:37-43` sends `voiceId`, `modelId`, `audioConfig`; Hono/Vite proxies only forward `text`, `voice`, and `output_spec` at `src/api/voice.ts:90-96` and `vite-api-routes/voice.ts:151-156`, silently dropping selected voice/model/audio settings. |
| Direct-services AI config validates whole payload before mutation | Present | `src/ui/api/ai/ai-config.ts:43-72` mutates provider/model/auth settings before any whole-payload `safeParse`; `rg` finds no `AiConfigInput`/`safeParse` in that file. |
| Plugin task/project/tag APIs runtime-validate JS plugin inputs | Present | `src/plugins/api.ts:122-183` forwards task/project/tag args directly to services. Targeted probe showed `api.tasks.create({ title: "", priority: 99, tags: "not-array" })` reached `taskService.create`. |
| MCP nested schema conversion | Fixed | `src/utils/json-schema-to-zod.ts` recursively handles nested objects/arrays/enums/required/bounds; `tests/mcp/schema-converter.test.ts` exists and full tests pass. |
| Task create/update/updateMany with tags atomicity | Present | `src/core/tasks.ts:78-109`, `:185-194`, `:359-370` perform separate tag/task/join mutations without transaction/rollback. Targeted failure probe showed calls `updateTask`, `deleteTaskTags`, `insertTaskTag` before throwing. |
| Markdown parity | Present | Specialist storage review found missing project IDs fall back to inbox rather than SQLite-style FK failure, duplicate task IDs are not rejected, and `insertTaskTag()` does not validate task/tag existence (`src/storage/markdown/task-ops.ts:11-18`, `:54-66`, `:246-257`). |
| Index usage by real queries | Present | Indexes exist (`src/db/schema.ts:41-46`, etc.), but `TaskService.list()` loads all tasks and all task tags before in-memory filtering (`src/core/tasks.ts:142-151`), so common filters do not use those indexes. |
| Web migration parity | Present | `0010` creates many indexes, but `src/db/migrate-web.ts:89-104` only checks a subset plus FK actions before considering it applied; a partially migrated sql.js DB can be journaled with missing indexes. |
| Durable diagnostics/status surfaces | Present / insufficient | Storage recovery and auth/plugin/AI failures mostly log to console; `/api/health` returns only `{ ok: true }`, and recovery/quarantine paths are not persisted into a durable status surface. |
| Nord muted contrast | Present | `src/ui/themes/nord.css:9` uses `#4c566a`; targeted contrast probe against `#2e3440` returned `1.69:1`, below 4.5. `tests/ui/themes/contrast.test.ts:38-50` covers muted light/dark only, not Nord. |
| SearchModal/CommandPalette/Chat focus indicators | Present for SearchModal/CommandPalette | `src/ui/components/CommandPalette.tsx:110-116` and `SearchModal.tsx:127-133` use `focus:outline-none` without an equivalent visible focus ring. |
| High-traffic dialog focus traps/restoration | Present | `CommandPalette`, `SearchModal`, `TaskDetailPanel`, `TaskJar`, and `FocusMode` render dialogs without `useFocusTrap`; `ConfirmDialog` and `AddProjectModal` manually focus but do not trap/restore focus. Evidence: component snippets in validation notes. |
| Route focus behavior tested | Implementation present, coverage weak | `src/ui/app/AppLayout.tsx:190-193` focuses main on route changes; this pass did not find focused route-change tests. |
| Bottom-nav AI accessible path | Mostly fixed with label caveat | `src/ui/components/BottomNavBar.tsx` has click navigation and long-press voice; label still says “hold for voice,” so keyboard users get chat on activation rather than a hold-equivalent voice path. |
| `src/ui/i18n/**` docs ownership | Present | `docs/README.md:41` requires docs in frontend views/components; `rg` found no `i18n` docs in `docs/frontend/*` except ownership map. |
| i18n scope honesty | Present / lower score | `src/ui/i18n/catalog.ts:1-23` contains only six nav messages; no broad migration or UI switch. |
| CONTRIBUTING plugin VM wording | Present | `docs/guides/CONTRIBUTING.md:234`. |
| MCP docs | Partly present | `docs/backend/MCP.md` still describes `schema-converter.ts` as handling only a subset/arrays of strings and as if implementation lives there, while the actual recursive implementation is `src/utils/json-schema-to-zod.ts` and `src/mcp/schema-converter.ts` re-exports it. The file later has remediation notes that contradict the stale section, and its test count/coverage description is stale. |
| Performance docs discoverability | Present | `docs/README.md` links performance; `README.md` and `CLAUDE.md` do not. |
| CHANGELOG `[1.0.19]` link | Present | `CHANGELOG.md:35` has heading; footer at `:175-183` lacks `[1.0.19]`. |
| UTILS stale line counts / `JUNBAN_PROFILE` | Present | Docs audit found stale `Lines:` annotations in `docs/backend/UTILS.md` for `ids.ts`, `dates.ts`, `sounds.ts`, `env.ts`, and `defaults.ts`; `JUNBAN_PROFILE` from `src/config/env.ts` is still missing from the env table. |
| Architecture score accounts for duplicated boundaries | Not honestly in remediation claim | Vite/Hono/direct-services duplication remains visible in route files; multiple blockers stem from that duplication. |

## Reviewer checkpoints

I used the specialist rubrics loaded during the recheck (`security-review`, `red-team-review`, `api-contract-review`, `integration-review`, `database-review`, `operability-review`, `accessibility-review`, `performance-audit`, `docs-audit`, `test-strategy`, `architecture-review`, and `material-review-rubric`) and performed focused reviews over the current code. Background specialist agents also completed for security, red-team, API contract, and integration review; their material findings are incorporated below.

| Area | Reviewer/equivalent | Status | Material findings incorporated |
| --- | --- | --- | --- |
| Security/auth/plugins/secrets/Tauri | Security-focused review | Complete | Runtime token bootstrap; deterministic secrets; broad Tauri FS/CSP; plugin network docs contradiction; Tauri updater private key present in local worktree. |
| Security/auth/plugins/secrets/Tauri | Red-team-focused review | Complete | Plugin network private-target block is DNS-bypassable; non-voice Vite body limits remain a DoS/parity issue; auth is improved but security remains conditional. |
| API/MCP/CLI/tool/plugin contracts | API contract review | Complete | Vite import drift, Vite body limit gap, sections/comments validation drift, direct-services AI partial mutation, plugin API no runtime validation. |
| API/MCP/CLI/tool/plugin contracts | Integration review | Complete | Hono/Vite/direct-services drift remains the source of real contract failures; Inworld TTS adapter/proxy field-name drift is a user-visible voice contract bug. |
| DB/storage/migrations/recovery | Database review | Complete | Task/tag operations still non-atomic; Markdown FK/uniqueness/tag constraints still diverge from SQLite; added indexes are not used by common list filters; web migration parity checks can miss some indexes. |
| DB/storage/migrations/recovery | Reliability/operability review | Complete | Task/tag and `updateMany` partial-failure paths remain; durable diagnostics/status surfaces are insufficient for 9+ reliability despite solid migration/recovery basics. |
| Frontend/a11y/i18n/performance | Accessibility/frontend review | Complete | Nord contrast fail, missing focus traps/restoration, missing visible focus on key inputs, i18n docs/scope gap. |
| Frontend/a11y/i18n/performance | Performance review | Complete | Perf evidence is promising but not CI-gated; large chunks remain; score conditional. |
| Docs/DX/CI/testing | Docs audit | Complete | Security docs contradiction, stale MCP converter docs/test inventory, missing `JUNBAN_PROFILE`, stale UTILS line counts, changelog missing reference, i18n docs missing, performance docs not discoverable from README/AGENTS/CLAUDE. |
| Docs/DX/CI/testing | Test-strategy review | Complete | Broad validation passes, but current tests miss several mandated blocker cases; coverage thresholds are low. |
| Architecture/maintainability | Architecture review | Complete | Duplicated transport/direct-service boundaries and broad plugin/storage seams remain material 9+ blockers. |

## Validation evidence

Required bundle:

- `git status --short` — large remediation diff present; 140 status lines after adding this recheck artifact.
- `git diff --stat` — 112 tracked files changed, 2644 insertions / 726 deletions.
- `git diff --check` — passed, no whitespace errors.
- `pnpm check` — passed: lint, format, docs, typecheck, Vitest; 254 test files / 2853 tests passed.
- `pnpm test:coverage` — passed: 254 files / 2853 tests; overall coverage statements 63.15%, branches 53.29%, functions 65.22%, lines 64.29%, above configured thresholds (35/30/35/35).
- `pnpm test:e2e:smoke` — passed: 13/13 Chromium smoke tests.
- `pnpm audit --prod --audit-level low` — no known vulnerabilities.
- `pnpm audit --audit-level low` — no known vulnerabilities.
- `pnpm build` — passed; Vite emitted existing browser-externalization warnings and large chunk warnings, including AI/voice assets.
- `pnpm docs:check` — passed for 32 markdown files.
- `(cd src-tauri && cargo audit)` — unavailable: `cargo` reported no `audit` subcommand.

Targeted probes/checks:

- Vite import rollback probe using `registerMiscRoutes` with one successful and one failing task returned status 200 with `{ imported: 1, errors: [...] }`, confirming partial import behavior remains.
- Plugin API validation probe showed invalid task payload `{ title: "", priority: 99, tags: "not-array" }` reached `taskService.create` through `createPluginAPI()`.
- Task/tag atomicity failure probe showed `TaskService.update()` called `updateTask`, `deleteTaskTags`, then `insertTaskTag` before throwing, with no rollback.
- Nord contrast probe returned `1.69:1` for `#4c566a` on `#2e3440`, below WCAG AA 4.5:1.
- Docs grep/read checks confirmed security network permission contradiction, missing changelog `[1.0.19]` footer reference, missing frontend i18n docs, incomplete performance discoverability, stale MCP converter/test docs, stale UTILS line counts, and missing `JUNBAN_PROFILE` docs.
- Security/integration follow-up checks confirmed `src-tauri/keys/update.key` exists in the local worktree, plugin network validation is DNS-blind, and Inworld TTS adapter/proxy payload names drift.
- Database/reliability follow-up confirmed non-atomic task/tag writes, Markdown integrity gaps, unused task-list indexes, incomplete web migration index parity checks, and console-only diagnostics/status gaps.

## Final verdict and honest rescoring

**Final verdict: reject the 9+ claim.**

Junban is healthier than the original 6.4 audit and passes strong baseline checks, but the current remediation worktree cannot honestly be called 9+ across all required areas. The remediation ExecPlan should be corrected from “final 9.1” to a lower trusted-local-first score, with explicit blockers and accepted lower scores for Secrets, API Contracts, Type Safety, Database/Storage, Accessibility, i18n, Docs/DX, Architecture, and Production Readiness.

### Areas genuinely close to or supportable under narrow scope

- PATCH schema default bug is fixed and covered.
- Vite/Hono `test-reset` destructive endpoint exposure is fixed.
- Non-loopback API bind now requires `API_TOKEN`; Host validation exists.
- MCP recursive schema conversion appears fixed in code/tests, but the MCP docs remain stale/contradictory and need correction.
- sql.js migration/recovery work and Markdown parity tests are substantially improved.
- CI now runs coverage, E2E smoke, audits, build, and cargo audit in workflow (local cargo-audit unavailable).

### Conditional areas

- Security/Auth: acceptable only for trusted local-first use with CORS/Host assumptions and trusted local users; not a clean 9+ because runtime token bootstrap remains unauthenticated and Tauri/secrets remain broad/weak.
- Plugin Trust: acceptable only as trusted local code; not untrusted community plugin marketplace readiness.
- Performance/Testing: useful gates exist, but perf is not CI-gated and coverage thresholds are low.

### Exact remaining work for supportable 9+

1. Replace unauthenticated `/api/session-token` bootstrap with a safer trusted-frontend bootstrap model, or document it as accepted risk and lower Auth/Security scores.
2. Move provider secrets to OS keychain/Tauri Stronghold/user-protected key or lower the Secrets score.
3. Narrow Tauri FS scope and `connect-src`, or explicitly lower Security/Production Readiness.
4. Remove `src-tauri/keys/update.key` from the worktree/local repo area and rotate signing material if it has been exposed.
5. Resolve and validate plugin `network.fetch()` DNS targets before fetch, reject private/link-local/loopback results, and pin or explicitly allow resolved addresses.
6. Make Vite `/api/tasks/import` use the shared rollback executor and shared validation.
7. Add default Vite JSON body limits equivalent to Hono for non-voice routes.
8. Align Inworld TTS adapter/proxy payload field names and add forwarded-body tests.
9. Validate direct-services AI config as a complete payload before any mutation.
10. Runtime-validate plugin task/project/tag API inputs before service calls.
11. Add transaction/rollback support for task create/update/updateMany tag writes.
12. Fix Nord muted text token and add Nord muted contrast tests.
13. Add visible focus indicators and focus trap/restore implementation/tests for CommandPalette, SearchModal, ConfirmDialog, AddProjectModal, TaskDetailPanel, TaskJar, and FocusMode.
14. Document `src/ui/i18n/**` in the required frontend docs, add actual locale switching/broader catalog migration if claiming i18n 9+, or score it as foundation only.
15. Correct docs contradictions/gaps: plugin network per-domain prompt, CONTRIBUTING sandbox phrasing, stale MCP recursive-converter section/test inventory, stale UTILS line counts, changelog `[1.0.19]` reference, `JUNBAN_PROFILE`, frontend i18n ownership docs, and performance discoverability.
16. Add missing targeted regression tests for each blocker above and strengthen CI/coverage/performance gates.
17. Account for remaining Hono/Vite/direct-services duplication and broad storage/plugin boundaries in the Architecture score.

### Remediation ExecPlan correction required

`goals/junban-9-plus-remediation/execplan.md` should be updated to remove or qualify the final “9.1” score claim. It should record the confirmed remaining blockers above, lower the affected area scores, and mark the program as “trusted-local-first improved but not 9+” until the remaining work is completed and verified.
