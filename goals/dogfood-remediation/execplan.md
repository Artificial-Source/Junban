# Dogfood Remediation ExecPlan

## Purpose / Big Picture

A real Chromium dogfood session proved that Junban's main task workflow works, but exposed five material defects across protected first-run setup, durable reminder ownership, recurring completion reversal, planning-modal accessibility, and Calendar task controls. This plan closes those defects with regression coverage, documentation, specialist review, and a focused repeat dogfood against isolated data.

## Current Baseline and Evidence

- Baseline repository health before dogfooding: lint, formatting, docs, migrations, workflows, typecheck, production build, 4,250 tests, and 32 Playwright smoke/accessibility tests passed; dependency audits found no known vulnerabilities.
- The focused pre-change component/hook/API baseline passes: 7 files and 89 tests across onboarding, reminders, task handlers, Daily Planning, and Calendar.
- The 2026-07-19 browser session used Chromium, an isolated SQLite database, API-token authentication, desktop and 320px mobile viewports, browser reloads, and a full server restart. Core task, project, search, responsive, and persistence paths worked without page crashes or 5xx responses.
- Reproduction evidence, videos, screenshots, redacted network data, and the original five-finding report are under `dogfood-output/20260719-122538/`.
- Existing branch state before this plan includes a user-owned `.gitignore` modification and untracked `dogfood-output/`; implementation must preserve both.

## Target Scoring or Acceptance Contract

1. **Protected first run:** A fresh API-token-protected browser must expose a keyboard-reachable in-app route to Server Connection configuration from the active onboarding/recovery scope. Entering the correct token and reloading must permit onboarding completion. No token may be embedded, logged, copied into diagnostics, or inferred from network metadata.
2. **Reminder ownership:** Every reminder mutation must use one valid `junban-1.<issued-at>.<nonce>` identity per logical action, retain it across ambiguous retry, rotate it for a genuinely new action, and preserve Hono/Vite/direct parity. Authenticated owner acquisition must succeed instead of returning structured-key validation HTTP 400.
3. **Recurring reversal:** Completing a recurring task and immediately activating its **Mark task incomplete** control must use exact completion ownership to restore the source and remove the unmodified generated occurrence, leaving one pending source occurrence. Conflict or unavailable exact ownership must fail safely rather than approximating destructive undo.
4. **Plan My Day:** The planning wizard must be a named `aria-modal` dialog, move focus inside on open, trap Tab/Shift+Tab, close on Escape when not mutation-blocked, isolate the background, and restore the trigger. The identically structured Daily Review overlay discovered during root-cause analysis must honor the same contract rather than retaining the same barrier on a sibling workflow.
5. **Calendar:** Day and week task cards must not nest interactive controls. Open-task and completion controls must be sibling controls with task-specific accessible names and keyboard behavior. Each completion control must await `TaskMutationOutcome`, reject repeat activation, expose disabled/`aria-busy` pending state, preserve applied-persistence-pending as applied, and retain task-scoped retryable `role="alert"` feedback after rejection.
6. New focused tests must fail on the old behavior and pass on the fix. Owning docs must describe the resulting contracts.
7. `pnpm check`, relevant targeted suites, Playwright accessibility/smoke coverage, both dependency audits, specialist review gates, and focused repeat dogfooding must complete without material unresolved findings.

## Progress

- [x] Reproduce and document five findings in a real browser session.
- [x] Record current automated baseline for the seven most relevant suites (89/89 passing).
- [x] Complete exact root-cause/context maps and compare implementation approaches.
- [x] Pass planning review after adding App-level onboarding coordination, Calendar mutation outcomes, Daily Review browser coverage, reminder acquire/renew retry assertions, and production build validation.
- [x] Remediate protected onboarding recovery.
- [x] Remediate reminder mutation identities.
- [x] Remediate recurring completion reversal.
- [x] Remediate Plan My Day/Daily Review and Calendar accessibility.
- [x] Update owning documentation and Unreleased changelog.
- [x] Run integrated targeted Vitest, lint, typecheck, `pnpm check`, production build, focused accessibility gate, and dependency audits.
- [x] Run the remaining Playwright smoke/focused suites after reviewer fixes.
- [x] Resolve specialist-review findings and rerun affected validation.
- [x] Repeat focused browser dogfooding and update outcomes.

## Surprises & Discoveries

- Existing focused tests all pass despite the five browser reproductions, so each defect is currently a coverage gap rather than an already-failing automated assertion.
- The protected-server documentation requires users to enter `API_TOKEN` under Settings > Data, but the first-run onboarding modal makes that destination unreachable after authorization failure.
- Reminder documentation already requires one stable mutation identity per logical action; browser evidence shows the owner-acquire caller still emits a legacy `ui-reminder:...` key shape rejected by the newer server grammar.
- The onboarding defect is the interaction of fail-closed API authentication, optional-setting reads that turn 401 into `null`, and an onboarding failure state whose only action retries the same unauthorized writes. Existing Data settings can save the browser-local token but are inert behind onboarding. App-level coordination—not AppModals alone—must order the handoff because Settings and onboarding openness are separate state in `src/ui/App.tsx`.
- Reminder owner/body IDs are valid. The defect is only the worker's legacy header factory, which composes `<owner>:<action>:<sequence>` instead of using `generateOperationIdentity()`; shared Hono/Vite/application validation correctly rejects it.
- Completed-row toggle currently routes through ordinary `tasks.update({ status: "pending" })`. Only exact `undoTaskCompletion(delta)` owns and can safely remove the generated recurrence. The UI already receives that delta but does not retain it by the task row that needs it.
- Daily Planning has no dialog semantics, focus hook, or Escape handling. Daily Review duplicates the same omission. Calendar Day and Week both nest an unnamed `role="button"` completion span inside a native task button.
- Existing focused tests asserted individual callbacks and rendering but omitted these cross-boundary/browser contracts.
- The first integrated Playwright run exposed a test-driver issue rather than a product defect: clicking the center of a full-screen backdrop locator hits its centered dialog child, and clicking its top-left corner is intercepted by the higher sidebar stacking context. The focused test now clicks a measured exposed top-right backdrop point and passes with a real pointer event.
- First specialist review found no onboarding security/red-team issue, but found material integration gaps elsewhere: reminder blank/duplicate/future key parity and malformed-2xx validation; recurring completion concurrency, ambiguous receipt recovery, and undo-eviction bounds; and planning topmost-modal/pending-navigation/reflow plus Calendar valid-content/transition/target-size issues. These became follow-up implementation requirements, not accepted risks.
- The first post-follow-up `test:e2e:smoke` run was invalidated by reviewer-process interference: a read-only review launched `dev:full` on port 5173 with Node 24 against the Node-22 `better-sqlite3` binary. Playwright reused that Vite process; its backend failed ABI startup and Vite then exited, causing 34 cascading `ECONNREFUSED` failures after one pass. Focused Playwright had already passed 38/38 on the intended Node-22 server. Smoke must be rerun after reviewer/test processes stop.
- Accessibility re-review confirmed one remaining product barrier exposed by the earlier backdrop test behavior: the route view's retained opacity animation creates a stacking context below the desktop Sidebar, so a route-local fixed overlay could not intercept pointer input over the Sidebar. Root-body portals above the Sidebar and real sidebar-area hit tests closed it.
- The first manual retest exposed one narrower integration gap in onboarding recovery: Settings opened on Data, but its focus trap focused **Close settings** before the lazy Data tab rendered. An explicit one-shot focus intent now crosses App → AppModals → Settings → DataTab, focusing **Remote server** for fresh local browser configuration or an already visible token input without changing/persisting mode. Focused tests and a second browser pass confirmed the repair.

## Decision Log

- **2026-07-19 — Preserve fail-closed API authentication.** The onboarding fix will expose configuration/recovery; it will not weaken API middleware, add an unauthenticated mutation, bootstrap credentials, or reintroduce build-time client tokens.
- **2026-07-19 — Preserve structured mutation identities.** Reminder callers will conform to the canonical generator and retention contract; server validation will not be loosened to accept legacy arbitrary strings.
- **2026-07-19 — Preserve exact recurrence ownership.** Recurrence repair must use the existing completion receipt/undo authority and conflict checks. It must not infer ownership from title/date/lineage alone or delete a generated task that has diverged. A blind global `undo()` is rejected because a newer unrelated action may be on top; the UI must retain or address the exact completion action by task. When exact ownership is unavailable after reload/external completion, the UI must not manufacture a receipt or silently claim it removed the generated occurrence.
- **2026-07-19 — Recover onboarding from inside the active scope.** Prefer an explicit Server Connection settings handoff from the onboarding error state over changing all optional-setting reads to throw on 401. The latter has broader caller semantics and still does not provide an actionable route. `src/ui/App.tsx` must atomically/order the UI handoff: close or suspend onboarding in memory without writing `onboarding_completed`, wait until its inert/focus isolation is removed, then open Settings → Data. Reload must reevaluate the real marker, and App-level coverage must prove the token control is interactive and non-inert.
- **2026-07-19 — Fix reminder callers, not validation.** Replace legacy worker-generated mutation headers with canonical identities and retain acquire/renew keys across ambiguous outcomes. Loosening shared validation is rejected because it would weaken bounded durable replay authority.
- **2026-07-19 — Prefer established accessibility primitives.** Planning and Calendar changes should reuse `useFocusTrap`, topmost-focus-scope resolution, existing pending-navigation ownership, ConfirmDialog/QuickAddModal semantics, and TaskItem/OverdueSection sibling-control patterns rather than adding ad hoc key handlers or ARIA-only masking. Calendar Day is included because it duplicates the exact confirmed defect; Calendar Month is unchanged unless implementation inspection proves it shares the structure.
- **2026-07-19 — Close integration findings rather than narrow the claim.** Explicit blank/duplicate/future reminder identities will reject consistently, malformed 2xx reminder responses remain ambiguous and retain their key, recurring completion will be single-flight and bounded by real history lifecycle, and route-owned planning operations will block dismissal/navigation while pending. Documentation will be corrected to match received-but-locally-stale response rotation.

## Outcomes & Retrospective

All five original findings are resolved. A protected fresh-browser retest reached Server Connection from failed onboarding, focused the required connection action, saved the runtime credential, reloaded, and completed onboarding. Reminder owner acquisition returned HTTP 200 on a clean authenticated reload. Immediate recurring completion reversal left exactly one pending source with no generated occurrence. Plan My Day behaved as a named, portaled focus scope with trigger restoration. Calendar exposed named sibling Open/Complete buttons with valid 24×24 controls. The clean final reload had no page/application console errors and all tracked API requests returned HTTP 200.

The main lesson was that component-level callback tests were insufficient at lazy-rendering, stacking-context, and durable-action boundaries. The final coverage therefore asserts complete prop/focus handoffs, real pointer hit-testing over the app shell, exact retained-action lifecycle, runtime response validation, and browser-level recurrence reversal. Repeat evidence is in `dogfood-output/20260719-152358-retest/`.

## Context and Orientation

The app shell and modal orchestration live under `src/ui/app/` and `src/ui/components/`; frontend API adapters live under `src/ui/api/`; reminder worker state lives under `src/ui/hooks/`; task mutation/action-history coordination lives under `src/ui/hooks/` and context providers; Calendar lives under `src/ui/views/calendar/`. Hono reminder routes are in `src/api/reminders.ts`, Vite inline parity in `vite-api-routes/reminders.ts`, and transport-neutral mutation validation/receipt authority in `src/application/`.

Canonical operation identities come from `src/utils/ids.ts`. Core completion/undo semantics and exact generated-occurrence ownership are documented in `docs/backend/CORE.md`; reminder lease behavior is documented in `docs/guides/NOTIFICATIONS.md` and `docs/frontend/API_LAYER.md`; component/view accessibility ownership maps to `docs/frontend/COMPONENTS.md`, `docs/frontend/VIEWS.md`, and `docs/guides/ACCESSIBILITY.md` when the automated gate changes.

### Context Map

| Finding | Files to modify | Direct dependencies / reference patterns | Regression coverage |
| --- | --- | --- | --- |
| Protected onboarding | `src/ui/components/OnboardingModal.tsx`, `src/ui/App.tsx`, and prop plumbing in `src/ui/app/AppModals.tsx` as needed | `src/ui/api/helpers.ts`, `src/ui/api/settings.ts`, `src/ui/context/SettingsContext.tsx`, Data settings; existing `onRequestOpenSettings` handoff | `tests/ui/components/OnboardingModal.test.tsx` plus App-level coverage proving the ordered non-inert Data-settings handoff |
| Reminder identities | `src/ui/hooks/useReminders.ts` | `src/utils/ids.ts`, `src/ui/api/reminders.ts`, `src/api/reminders.ts`, `vite-api-routes/reminders.ts`, application structured-key validation | `tests/ui/hooks/useReminders.test.ts`, reminder API/direct tests, transport parity |
| Recurring reversal | `src/ui/hooks/useTaskHandlers.ts` and the smallest action/receipt owner needed to address an exact completion by task | `src/core/actions.ts`, `src/ui/context/TaskContext.tsx`, `src/ui/api/tasks.ts`, `src/core/tasks.ts` exact completion undo | task-handler/action tests, composite transaction regression, browser dogfood/e2e flow |
| Planning dialogs | `src/ui/components/DailyPlanningModal.tsx`; sibling `DailyReviewModal.tsx` if the confirmed duplicate can use the same established pattern without broad refactor | `src/ui/hooks/useFocusTrap.ts`, `ConfirmDialog.tsx`, `QuickAddModal.tsx`, `Today.tsx` lazy trigger | DailyPlanning/DailyReview component tests plus `tests/e2e/daily-planning.spec.ts` and `tests/e2e/daily-review.spec.ts` |
| Calendar controls | `src/ui/views/calendar/CalendarWeekView.tsx`, `CalendarDayView.tsx` | `src/ui/hooks/useTaskCompletion.ts`, `TaskItem.tsx`, `OverdueSection.tsx`, Calendar route/plugin adapter | day/week view tests for semantics, delayed/rejected outcomes and retry plus deterministic accessibility e2e scan |

No database migration is expected. No server validation relaxation or public API shape change is planned. The principal risks are auth-modal handoff ordering, stable acquire/renew retry identity retention and post-success rotation, stale/external completion receipts, cascade ownership, pending-mutation dismissal, and preserving Calendar click/drag/responsive behavior.

## Full Plan of Work

### Phase 1 — Root-cause map and failing coverage

Trace each defect through UI, adapter, application, and storage boundaries. Identify working patterns and recent regressions. Add the smallest focused regression for each exact browser reproduction before implementation.

### Phase 2 — Independent remediation wave

Implement independent fixes in isolated worktrees from the committed base:

- protected onboarding recovery, without changing auth enforcement;
- canonical reminder identities and retry retention;
- exact recurring completion reversal through existing receipt ownership;
- Daily Planning/Daily Review dialog and focus semantics plus Calendar sibling controls with awaited completion outcome ownership.

Integrate only non-overlapping branches, inspect every diff, and run each targeted suite before the next dependent wave.

### Phase 3 — Documentation and integration validation

Update every owning canonical doc affected by behavior or file changes. Run formatting, lint, typecheck, docs checks, focused Vitest and Playwright suites, then the broad local gate and security audits.

### Phase 4 — Review and repeat dogfood

Run auth/security, red-team, API-contract, recurrence/correctness, accessibility/frontend, and documentation/test checkpoints against the integrated diff. Fix material findings, rerun affected checks, then repeat the five exact browser reproductions plus core smoke/persistence checks with isolated data and retain evidence in a new timestamped dogfood directory.

## Concrete Steps

1. Finalize the context map and amend this plan with files, root causes, alternatives, and risks.
2. Create failing regressions for each reproduced behavior.
3. Launch isolated coder worktrees only after the plan checkpoint is accepted.
4. Integrate each worktree after diff inspection and targeted validation.
5. Update `docs/frontend/COMPONENTS.md`, `docs/frontend/VIEWS.md`, `docs/frontend/API_LAYER.md`, `docs/guides/NOTIFICATIONS.md`, and `docs/guides/ACCESSIBILITY.md` only where behavior/tests changed; review other ownership-map docs explicitly.
6. Run reviewer gates, resolve material findings, and record evidence below.
7. Run focused agent-browser dogfooding against isolated data, validate the report links, and stop all test processes.

## Validation and Acceptance

Targeted tests will include the exact affected component, hook, adapter, and e2e paths. The final command set is expected to include:

```bash
pnpm exec vitest run <focused test files>
pnpm typecheck
pnpm docs:check
pnpm build
pnpm test:e2e:accessibility
pnpm test:e2e:smoke
pnpm check
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
```

Acceptance also requires browser evidence that:

- onboarding can reach token configuration and complete under API auth;
- `/api/reminders/owner/acquire` returns success with a canonical stable key;
- recurring complete → **Mark task incomplete** leaves no execution-owned duplicate;
- Plan My Day announces and behaves as a true modal focus scope;
- Calendar Day/Week completion controls have unique task-specific names and valid sibling markup, and delayed/rejected completion remains single-flight, busy, locally recoverable, and receipt-safe;
- core create/edit/search/project/reload/restart flows remain healthy.

### Validation Evidence To Date

- Integrated targeted Vitest passed, including onboarding handoff/focus, reminder adapter/worker parity, retained completion-action lifecycle, Daily Planning/Review, Calendar, and UndoManager coverage.
- Integrated lint and TypeScript checks passed.
- Final onboarding focus integration suite passed 20 focused UI tests.
- Final Daily Planning/Review/recurrence browser run passed 20/20.
- Final Playwright smoke/accessibility run passed 35/35.
- Final `pnpm check` passed: lint, formatting, docs, workflow pins, migration chain, typecheck, and 353 test files / 4,365 passed / 5 skipped.
- Final production `pnpm build` passed, including the built-theme CSS guard.
- `pnpm test:e2e:accessibility` passed: 17/17 Chromium tests.
- Production-only and full dependency audits both reported no known vulnerabilities.

- Specialist review findings across security/red-team, API contract, correctness, accessibility/frontend, and documentation were implemented and the affected gates rerun.
- Focused repeat dogfooding passed all five original reproductions; the additional onboarding focus gap found on the first pass was fixed and passed a second pass. A clean authenticated reload produced no page/application errors and only successful tracked API requests.

## Idempotence and Recovery

All test and dogfood runs use isolated data directories. Reminder and task retries retain their original logical identities; no test should manufacture a replacement identity after an ambiguous response. Recurrence undo must remain resumable/idempotent and conflict on divergent generated state. Worktree integration is commit/cherry-pick based and can be reverted per independent remediation unit. User-owned `.gitignore` and prior dogfood artifacts are not modified or discarded.

## Reviewers and Checkpoints

- [x] Planning reviewer: approved after one revision pass closed two High findings (App-level onboarding handoff and Calendar mutation-outcome ownership).
- [x] Security reviewer + red-team reviewer: no material protected-onboarding/auth findings.
- [x] API-contract reviewer: blank/duplicate/future key parity, malformed-2xx retention, and canonical grammar-message follow-ups resolved.
- [x] Correctness reviewer: concurrency, ambiguous recovery, retention bounds, conservative reload behavior, and browser coverage resolved.
- [x] Accessibility/frontend reviewer: topmost-modal ownership, pending navigation/unload, reflow, portal stacking, valid button content, transitions, target sizes, labels, and gate coverage resolved.
- [x] Docs auditor/test reviewer: canonical docs, changelog, ownership map, regression coverage, and repeatable commands synchronized.

## Artifacts and Notes

- Original report: `dogfood-output/20260719-122538/report.md`
- Original videos: `dogfood-output/20260719-122538/videos/`
- Original screenshots: `dogfood-output/20260719-122538/screenshots/`
- Redacted reminder evidence: `dogfood-output/20260719-122538/network/issue-003-reminder-owner-acquire.json`
- Repeat-dogfood report: `dogfood-output/20260719-152358-retest/report.md`
- Repeat screenshots: `dogfood-output/20260719-152358-retest/screenshots/`
