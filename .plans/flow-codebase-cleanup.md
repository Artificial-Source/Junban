# Flow: Codebase Cleanup

## User task

Scan the codebase first for dead files, stale or outdated documentation, and other cleanup targets, then clean up the scoped findings after plan approval.

## Objective

Make a conservative cleanup pass that removes or fixes verified stale code/docs without broad refactors, dependency upgrades, or unrelated behavior changes.

## Implementation completion condition

Implementation is complete when verified cleanup candidates from the Phase 0 scan are handled, stale documentation is updated to match current code, the current lint blocker is resolved or explicitly documented as out of scope, relevant checks pass with any pre-existing warnings called out, required review findings are resolved, and the final diff contains only cleanup-related changes plus this journal.

## Repo state summary

- Branch: `developer`, aligned with `origin/developer`.
- Initial worktree: clean.
- Package manager: `pnpm@10.29.1` from `package.json`.
- Runtime/tooling: Node 22+, TypeScript strict mode, Vite 6, React 19, Vitest, Playwright, ESLint 9, Prettier 3.
- Relevant scripts: `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check`.
- CI runs `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, `pnpm typecheck`, and `pnpm test`.
- Existing baseline issue: `pnpm lint` fails before edits on one `react-hooks/preserve-manual-memoization` error in `src/ui/components/Sidebar.tsx`; warnings are also present.

## Instructions and docs read

- `AGENTS.md`: repo navigation, docs ownership map, documentation rule, practical agent notes.
- `CLAUDE.md`: architecture overview, commands, code conventions, docs policy, pitfalls.
- `README.md`: user-facing overview, setup links, feature claims.
- `docs/README.md`: canonical docs index and ownership map.
- `docs/guides/ARCHITECTURE.md`: runtime modes, service graph, storage, frontend/API/AI/plugin/MCP architecture.
- `docs/guides/SETUP.md`: local setup and command docs.
- `docs/guides/CONTRIBUTING.md`: PR, testing, docs, and style requirements.
- `docs/planning/ROADMAP.md`: status and known technical debt.
- `CHANGELOG.md`: release/update claims.
- Config/build/test files: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `eslint.config.js`, `.prettierrc`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`, `.github/pull_request_template.md`.
- Targeted docs inspected for drift: `docs/frontend/API_LAYER.md`, `docs/frontend/THEMES.md`.

## Prior notes and comments

- `.plans/`: not present before this journal.
- `docs/agent-notes/`, `docs/implementation-notes/`, `docs/known-issues/`, `docs/decisions/`, `docs/changelog/`: not present.
- `TODO.md`: not present.
- `CHANGELOG.md`: present; current enough for this cleanup scan.
- `src/main.ts:24` TODO `Start UI or CLI based on context`: USEFUL/CURRENT; tracked in `docs/planning/ROADMAP.md:299`; not part of this cleanup unless approved as scope expansion.
- `tests/ai/extract-tasks-from-text.test.ts` TODO text: IGNORE; test fixture content, not actionable code debt.
- `src/parser/task-extraction-patterns.ts` TODO marker mention: IGNORE; descriptive parser pattern comment.
- `NOTE_*` hits in `src/utils/sounds.ts`: IGNORE; musical note constants, not agent notes.
- AGENTS/CLAUDE references in docs and scripts: IGNORE; file names, not actionable notes.

## Assumptions

- Cleanup should be conservative: remove or change only findings with direct evidence.
- `plugins/` remains user/example plugin space and should not be treated as dead just because it is excluded from `tsconfig.json`.
- Migration files, Tauri assets, public icons, and screenshots require extra caution because they may be referenced by convention or packaging.
- Exact line counts in docs are brittle; when they drift, prefer removing exact counts unless they are intentionally maintained.
- The lint error is a cleanup candidate because it blocks CI; lint warnings are pre-existing and should not be swept broadly in this pass.

## Risks

- Removing `src/core/timer.ts` could delete dormant but intended future functionality; confidence is medium because only tests import it, but domain types include `actualMinutes` and estimates.
- Docs drift fixes can create new drift if they over-specify current file counts or implementation details.
- Sidebar lint fix touches user-visible navigation code; it should be minimal and verified with `Sidebar` tests plus lint.
- Full `pnpm check` currently fails due the pre-existing lint error; final verification depends on whether the approved plan includes fixing it.
- Broad dead-code scans can produce false positives for dynamic imports, plugin registration, route/plugin conventions, Tauri assets, or Vite plugin routes.

## Approved milestone plan

Status: approved by the user. Implementation started after approval.

### Proposed Milestone 1: Evidence-backed cleanup triage

- Risk level: Medium.
- Goal: Confirm/remediate verified dead code candidates while avoiding dynamic/conventional paths.
- Expected files/areas: `src/core/timer.ts`, `tests/core/timer.test.ts`, references to timer/actualMinutes/time tracking.
- Acceptance criteria: only verified-dead files are removed or explicitly deferred with evidence.
- Verification: targeted import/reference scan, `pnpm typecheck`, relevant tests.

### Proposed Milestone 2: Documentation drift cleanup

- Risk level: Low to Medium.
- Goal: Update stale docs found in Phase 0 without adding brittle counts.
- Expected files/areas: `docs/frontend/API_LAYER.md`, `docs/frontend/THEMES.md`; possibly `docs/planning/ROADMAP.md` only if scope changes.
- Acceptance criteria: docs reflect Hono/Vite/direct-services modes, AI API facade/submodule split, AI memory API, and no stale line counts.
- Verification: `pnpm docs:check`, targeted doc/source inspection.

### Proposed Milestone 3: CI cleanup blocker

- Risk level: Medium because it touches sidebar navigation code.
- Goal: Resolve the one lint error blocking `pnpm lint` while avoiding broad warning cleanup.
- Expected files/areas: `src/ui/components/Sidebar.tsx`, possibly `tests/ui/components/Sidebar.test.tsx` if behavior needs coverage.
- Acceptance criteria: `pnpm lint` exits successfully; navigation ordering behavior is preserved.
- Verification: `pnpm lint`, targeted Sidebar test if applicable.

### Proposed Milestone 4: Review, docs closeout, and final verification

- Risk level: Medium.
- Goal: Validate the scoped diff, run relevant checks, and document final decisions.
- Expected files/areas: changed files only plus this journal.
- Acceptance criteria: reviewer has no unresolved REQUIRED findings; documentation closeout status is UPDATED or CHECKED_NO_CHANGE; final diff is scoped.
- Verification: final `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, targeted tests or broader `pnpm test` as time allows.

## Implementation status

| Item | Status | Owner | Checks | Notes |
| --- | --- | --- | --- | --- |
| M1: Evidence-backed cleanup triage | completed | coder | import/reference scan, typecheck | Removed unreachable timer module and orphan test |
| M1.T1: Confirm `src/core/timer.ts` reachability | completed | coder | grep/import scan | Follow-up scan found no runtime consumers; only orphan test imported it |
| M1.T1.S1: Search runtime references to timer exports | completed | coder | grep | No runtime references to `startTimer`, `stopTimer`, or related exports |
| M1.T1.S2: Decide remove vs defer with evidence | completed | coder/reviewer | diff review | Remove; active duration fields are handled elsewhere and timer module is unreachable |
| M1.T2: Remove or document dead timer path | completed | coder | typecheck | Removed unreachable source and its orphan test |
| M1.T2.S1: Remove `src/core/timer.ts` if confirmed dead | completed | coder | typecheck | Removed after user approval and follow-up reference scan |
| M1.T2.S2: Remove `tests/core/timer.test.ts` if source removed | completed | coder | test suite selection | Removed orphan test for deleted module |
| M2: Documentation drift cleanup | completed | coder/librarian | docs:check | `pnpm docs:check` passed after docs edits |
| M2.T1: Update frontend API layer docs | completed | coder | docs:check | Replaced stale runtime/API descriptions |
| M2.T1.S1: Replace Express claim with Hono/Vite/direct-services wording | completed | coder | docs inspection | Fetch path now describes Hono/Vite/API URL modes |
| M2.T1.S2: Document AI API facade and `src/ui/api/ai/` submodules | completed | coder | docs inspection | `src/ui/api/ai.ts` documented as facade with submodule list |
| M2.T1.S3: Add AI memory API exports/endpoints | completed | coder | docs inspection | Memory exports and endpoints documented |
| M2.T2: Remove or soften brittle theme line counts | completed | coder | docs:check | Removed stale `src/ui/index.css` line count |
| M2.T2.S1: Update `docs/frontend/THEMES.md` to avoid fragile count | completed | coder | docs:check | `src/ui/index.css` heading no longer tracks exact lines |
| M3: CI cleanup blocker | completed | frontend-ui/coder | lint, Sidebar tests | Minimal dependency fix applied; stale Sidebar tests refreshed for pluginized navigation |
| M3.T1: Fix `Sidebar.tsx` memoization lint error | completed | frontend-ui/coder | `pnpm lint` | Changed dependency from `viewsBySlot.navigation` to `viewsBySlot` to match compiler inference |
| M3.T1.S1: Preserve sidebar order behavior while satisfying React Hooks lint | completed | frontend-ui/coder | `pnpm lint` | No ordering logic changed |
| M3.T1.S2: Run targeted Sidebar verification | completed | frontend-ui/coder | `pnpm exec vitest run --project ui tests/ui/components/Sidebar.test.tsx` | Passed after refreshing stale test expectations |
| M3.T2: Refresh stale Sidebar tests | completed | frontend-ui/coder | targeted Sidebar test | Updated tests to match pluginized navigation and current favorite/visibility behavior |
| M3.T2.S1: Replace hardcoded Calendar/Stats/Completed assumptions | completed | frontend-ui/coder | targeted Sidebar test | Built-in plugin navigation is now tested via `pluginViews` and `builtinPluginIds` props |
| M4: Review, docs closeout, final verification | completed | reviewer/librarian/verifier | final checks | Review found no blocking findings; full verification passed |
| M4.T0: Resolve discovered full-suite stale tests | completed | test-engineer/coder | `pnpm test` | Updated stale UI tests and fixed month-end calendar navigation |
| M4.T0.S1: Refresh TaskInput async parser tests | completed | test-engineer | targeted tests | Tests now wait for lazy parser results/submission |
| M4.T0.S2: Refresh pluginized calendar routing tests | completed | test-engineer | targeted tests | Legacy calendar route expectations now use plugin-view state |
| M4.T0.S3: Add Today test plugin context mock | completed | test-engineer | targeted tests | Today tests now satisfy `TodayHeader` plugin context dependency |
| M4.T0.S4: Fix calendar month-end navigation | completed | test-engineer/coder | targeted tests, docs | Month prev/next clamps to last valid target-month day |
| M4.T1: Review scoped diff | completed | reviewer | review findings | No blocking findings; optional doc/test gaps triaged |
| M4.T1.S1: Classify findings REQUIRED/OPTIONAL | completed | reviewer | review report | Reviewer and docs closeout reported no REQUIRED fixes |
| M4.T2: Documentation closeout | completed | librarian/coder | docs:check | Docs updated for API/theme/component/hook drift and calendar month navigation behavior |
| M4.T2.S1: Confirm docs status UPDATED or CHECKED_NO_CHANGE | completed | librarian/coder | docs:check | `pnpm docs:check` passed after final docs edits |
| M4.T3: Final verification and journal update | completed | verifier/coder | lint/typecheck/docs/test | Final checks passed; `pnpm build` not run |
| M4.T3.S1: Update journal with final commands/results/limitations | completed | coder | final diff inspection | Journal closed with verification and limitations |

## Agent handoff packets

### Phase 0 dead-code explorer

- User task: clean up codebase after scanning for dead files and stale docs.
- Phase: read-only Phase 0 planning.
- Scope: find candidate dead files/unused modules across `src/`, `tests/`, `scripts/`, `plugins/`, `public/`, config, and assets.
- Constraints: no edits, evidence-based confidence, conservative around dynamic/plugin/Tauri paths.
- Result: medium-confidence `src/core/timer.ts` + `tests/core/timer.test.ts` candidate; many core files verified active; broader scan incomplete due step limit.

### Phase 0 docs explorer

- User task: clean up codebase after scanning for dead files and stale docs.
- Phase: read-only Phase 0 planning.
- Scope: docs drift, prior notes, comments marked TODO/FIXME/HACK/NOTE/AGENT/REVIEW/DEBT.
- Constraints: no edits, verify doc claims against code where practical.
- Result: high-confidence `docs/frontend/API_LAYER.md` AI API drift, medium `docs/frontend/THEMES.md` line-count drift, current `src/main.ts` TODO tracked in roadmap, no prior `.plans` or agent notes.

## Baseline verification

- `pnpm docs:check`: passed. Output: documentation checks passed for 32 markdown files.
- `pnpm typecheck`: passed.
- `pnpm format:check`: passed.
- `pnpm lint`: failed before edits with 1 error and 70 warnings. Blocking error: `src/ui/components/Sidebar.tsx:132` `react-hooks/preserve-manual-memoization`; warnings are pre-existing.

## Commands run

- `git status --short --branch`
- `git diff --stat`
- `git log --oneline -10`
- `git fetch origin`
- `git reset --hard origin/developer` before this task at user request
- `pnpm docs:check`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm format:check`
- Follow-up grep scan for `core/timer`, timer exports, `actualMinutes`, `estimatedMinutes`, and timer references after approval
- `pnpm typecheck` after timer removal: passed
- `pnpm docs:check` after docs updates: passed
- `pnpm lint` after Sidebar dependency fix: passed with 0 errors and 70 pre-existing warnings
- `pnpm test -- tests/ui/components/Sidebar.test.tsx`: failed because the package script ran broader UI coverage; failures included stale calendar routing/provider tests beyond Sidebar
- `pnpm exec vitest run --project ui tests/ui/components/Sidebar.test.tsx`: initially failed 16 stale Sidebar assertions, then passed after test cleanup
- `pnpm typecheck`, `pnpm lint`, `pnpm docs:check`, `pnpm format:check`, and targeted Sidebar test after Sidebar test cleanup: passed; lint retained 70 pre-existing warnings and 0 errors
- `pnpm test`: initially failed 22 tests in 4 UI test files (`TaskInput`, `useRouting`, `Today`, `useCalendarNavigation`)
- Test specialist targeted run for `TaskInput`, `useRouting`, `Today`, and `useCalendarNavigation`: passed 54 tests after cleanup
- Test specialist full `pnpm test`: passed 227 files / 2705 tests after cleanup
- Final `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, and `pnpm format:check`: passed. Lint retained 70 pre-existing warnings and 0 errors.
- Final full `pnpm test`: passed 227 files / 2705 tests.
- Final `git diff --check`: passed.
- Reviewer closeout: no blocking findings; optional issues limited to broader stale doc counts/test-edge gaps.
- Documentation closeout: acceptable with no required fixes. Optional stale API/Sidebar/hook doc items discovered during closeout were corrected where they overlapped cleanup scope.

## Findings and decisions

- `src/core/timer.ts` is only referenced by `tests/core/timer.test.ts` in grep results. Candidate dead code, medium confidence. Needs final decision because task time fields may indicate intended future functionality.
- Approved decision: remove `src/core/timer.ts` and `tests/core/timer.test.ts`. Follow-up scan still found no runtime consumers for the timer exports. Existing `estimatedMinutes`/`actualMinutes` fields remain active through task CRUD, metadata UI, stats, import/export, and parser paths, so removing the unreachable in-memory timer does not remove duration tracking.
- `docs/frontend/API_LAYER.md` says the frontend talks to an Express REST API, but the repo uses Hono (`src/server.ts`, `src/api/`) plus Vite inline API plugin/proxy and direct services in packaged Tauri paths.
- `docs/frontend/API_LAYER.md` describes `src/ui/api/ai.ts` as a 462-line implementation file. Actual file is a 25-line re-export facade, with implementation split into `src/ui/api/ai/ai-config.ts`, `ai-chat.ts`, `ai-providers.ts`, `ai-sessions.ts`, `ai-memories.ts`, and `ai-types.ts`.
- `docs/frontend/API_LAYER.md` does not document active AI memory functions exported through the facade: `getAiMemories`, `updateAiMemory`, `deleteAiMemory`, `deleteAllAiMemories`.
- `docs/frontend/THEMES.md` documents `src/ui/index.css` as 108 lines; actual content is larger. Decision: prefer removing the brittle count rather than tracking it.
- Docs update decision: `docs/frontend/API_LAYER.md` now describes fetch mode as Hono/Vite/API-URL-backed instead of Express, documents `useDirectServices`, and documents the AI facade/submodule split plus memory APIs. `docs/frontend/THEMES.md` no longer tracks the stale exact line count for `src/ui/index.css`.
- `pnpm lint` failure is pre-existing and CI-blocking. Decision pending approval: include the single error fix as cleanup, leave warnings alone unless directly touched.
- Sidebar lint fix decision: keep the existing `orderedSidebarItems` logic and replace only the dependency entry with `viewsBySlot`, matching the React Hooks lint/compiler inference while avoiding a UI refactor.
- Sidebar test cleanup decision: update `tests/ui/components/Sidebar.test.tsx` to the current component contract. `Sidebar` owns core nav plus `Filters & Labels`; Calendar/Stats/Completed are built-in plugin views supplied through `pluginViews` and `builtinPluginIds`, not hardcoded nav items. Favorite-view tests now use current core nav items because the current favorite section is built from `visibleNavItems`.
- Full-suite test cleanup decision: update stale UI tests instead of documenting failures because they blocked `pnpm test` after the approved cleanup. `TaskInput` tests now wait for async lazy parser behavior, `useRouting` tests expect the current pluginized calendar route, and `Today` tests mock the plugin context consumed by `TodayHeader`.
- Calendar navigation bug fix: month-mode previous/next now sets the date to the first of the month before changing month and then clamps to the last valid day in the target month. This prevents JS date overflow from skipping adjacent months when navigating from dates like May 31. `docs/frontend/VIEWS.md` documents this behavior.
- Tauri assets, public assets, DB migrations, plugin examples, and generated/package-managed files should not be removed in this pass without stronger evidence and matching verification.

## Review findings

- Reviewer closeout found no blocking findings.
- Optional residual test gaps: calendar month-end clamping tests cover representative non-leap cases but not every month/leap-year edge; day/week navigation tests still use exact millisecond deltas and may be DST-sensitive. These are not introduced by this cleanup.
- Optional docs findings acted on in cleanup scope: removed remaining brittle line counts from `docs/frontend/API_LAYER.md`, documented missing task restore/relation/settings exports, refreshed `docs/frontend/COMPONENTS.md` Sidebar props/purpose, and removed the stale `useCalendarNavigation.ts` line count from `docs/frontend/HOOKS.md` while documenting month clamping.

## Documentation closeout

UPDATED. Canonical docs touched for changed behavior/file organization:

- `docs/frontend/API_LAYER.md`: Hono/Vite/direct-services wording, AI facade/submodules, AI memory API, task restore/relation/settings exports, direct-services notes, and removal of brittle API file line counts.
- `docs/frontend/THEMES.md`: removed stale `src/ui/index.css` line count.
- `docs/frontend/VIEWS.md`: documented calendar month navigation clamping.
- `docs/frontend/COMPONENTS.md`: refreshed Sidebar purpose/props after the Sidebar cleanup surfaced pre-existing drift.
- `docs/frontend/HOOKS.md`: removed stale `useCalendarNavigation.ts` line count and noted month clamping.

`pnpm docs:check` passed after final docs edits.

## Future-agent notes

No durable cross-task notes yet. This journal captures current cleanup context. Add `docs/agent-notes/*` only if implementation discovers reusable non-obvious constraints beyond this task.

## Remaining limitations

- Phase 0 dead-code scan was evidence-based but not exhaustive enough to prove no other dead files exist.
- No external dead-code tool (`knip`, `ts-prune`) was added or run.
- `pnpm build` was not run in this flow; final verification used docs, typecheck, lint, formatting, full Vitest, and diff whitespace checks.
