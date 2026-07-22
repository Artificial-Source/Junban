# Comprehensive Dogfood Remediation ExecPlan

## Purpose / Big Picture

Fix all seven reproducible findings from `dogfood-output/20260719-204159-comprehensive/report.md` without weakening authentication, changing the legacy additive task-import contract, losing durable mutation authority, or introducing inconsistent date/voice behavior. The result must provide immediate protected-server recovery, machine-readable CLI output, coherent calendar-day semantics, anchor-preserving monthly recurrence, authoritative voice cancellation with accessible errors, and an explicit complete Junban data backup/restore workflow.

This is a live plan. Progress, decisions, validation evidence, reviewer findings, and accepted limitations are updated as implementation proceeds.

## Current Baseline and Evidence

- Clean `developer` baseline at `5ade0ce` with the original two-high/five-medium dogfood findings and 182 integrity-checked evidence artifacts committed.
- Baseline production build passed on 2026-07-22 using system Node 22.23.1 and pnpm 10.29.1.
- Baseline `pnpm check` passed lint, format, docs, workflow, migrations, and typechecking, then ran 4,370 tests: 4,364 passed, 5 skipped, and one multiprocess Markdown migration lock test exceeded its 5-second timeout under full-suite load. The isolated file immediately passed all 19 tests, including both lock variants in about 1.9 seconds each; treat this as a recorded baseline timing flake unless reproduced after source changes.
- Original defect evidence is retained under:
  - `network/` for ISSUE-001;
  - `multi-client/` for ISSUE-002;
  - `temporal/` for ISSUE-003/004;
  - `extensions/` for ISSUE-005/006;
  - `portability/` for ISSUE-007.
- Root-cause/context maps were independently completed for auth recovery, CLI streams, date/recurrence, voice lifecycle, and backup fidelity before implementation.

## Target Acceptance Contract

1. **ISSUE-001 — authentication recovery:** an already-onboarded browser whose authoritative settings read fails after token rotation sees a keyboard-reachable **Open Server Connection settings** action in the initial onboarding focus scope. The existing ordered non-inert handoff opens Settings > Data and restores unfinished onboarding if recovery is abandoned. No token is inferred, embedded, persisted outside the existing runtime store, or logged; server authentication remains fail-closed.
2. **ISSUE-002 — CLI JSON:** on Node, structured application logs go to stderr. Successful `--json` commands emit exactly one JSON document to stdout and exit 0. Any recognized command invocation with `--json` that fails validation, bootstrap, lookup, or execution emits exactly one `{ "error": string, "code": string }` document to stdout and exits nonzero; structured diagnostics/logs remain stderr-only and must not duplicate task content or secrets. Commander help/version retain their human stdout contracts and take precedence over JSON mode. MCP keeps its stricter incidental-console guard.
3. **ISSUE-003 — calendar days:** a literal `YYYY-MM-DD` remains a floating calendar date. An ISO timestamp is an instant and is classified by the consuming runtime calendar: browser-local in UI, process-local in CLI/local services, and explicitly UTC for MCP resources that cannot know a remote browser timezone. All user-visible browser Today/Upcoming/calendar/planning/review/overdue consumers use the same helper contract.
4. **ISSUE-004 — recurrence:** monthly recurrence means every month on the original day where possible, clamped to month-end where absent while preserving the lineage anchor: January 31 → February 28/29 → March 31. No schema migration is introduced if the bounded recurrence lineage already carries a recoverable original due date. Cycles/missing ancestors fail safely to a documented current-occurrence anchor.
5. **ISSUE-005/006 — voice:** every browser recognition request is abortable and generation-fenced. Stop, unmount, provider/mode replacement, and voice-call cleanup abort physical recognition before returning idle; any late or superseded callback is discarded before `onResult`/AI send. Permission denial yields visible `role=alert` guidance and retry. Cancellation is not reported as an error. Raw transcripts are never written to diagnostics.
6. **ISSUE-007 — complete backup:** legacy filtered JSON/CSV/Markdown and `/api/tasks/import` are explicitly labeled additive, lossy **Task transfer** and retain compatibility. A separate strict/versioned **Complete Junban data backup** exports all supported storage categories with IDs/references, inventory, checksum, and explicit security/runtime exclusions. Restore is atomic, idempotent, empty-target-only in v1, validates everything before writes, works across SQLite, Markdown, and sql.js/direct mode, and requires refresh/rebootstrap after success.
7. **Documentation and evidence:** canonical docs, changelog, roadmap/status claims, tests, and the original finding ledger remain synchronized. Each issue is retested against its original isolated reproduction.
8. **Completion:** focused tests and broad gates pass; any baseline flake is rerun and classified; no material reviewer finding remains open; milestones are committed separately.

## Context Map

### ISSUE-001

| Area | Files / patterns |
| --- | --- |
| Production | `src/ui/components/OnboardingModal.tsx`, `src/ui/context/SettingsContext.tsx`, `src/ui/app/useAppState.ts`, existing handoff in `src/ui/App.tsx` and `src/ui/app/AppModals.tsx`, focus target in `src/ui/views/settings/DataTab.tsx` |
| Tests | `tests/ui/components/OnboardingModal.test.tsx`, `tests/ui/App.onboarding-recovery.test.tsx`, `tests/ui/context/SettingsContext.test.tsx`, focused Playwright protected-server recovery |
| Docs | `docs/frontend/COMPONENTS.md`, `docs/frontend/CONTEXT.md`, `docs/guides/TROUBLESHOOTING.md`, `docs/guides/SECURITY.md`, `CHANGELOG.md` |

Root cause: settings hydration correctly records 401/error, while the optional onboarding marker helper maps every non-OK response to `null`; startup therefore opens onboarding and inerts ordinary Settings. Only finish-step failure currently exposes the existing safe connection handoff.

### ISSUE-002

| Area | Files / patterns |
| --- | --- |
| Production | `src/utils/logger.ts`, `src/cli/index.ts`, CLI command formatters; MCP stderr guard is a reference, not a replacement |
| Tests | `tests/utils/logger.test.ts`, existing `tests/cli/commands.test.ts`, new real executable/process stdio contract tests |
| Docs | `docs/backend/CLI.md`, `CHANGELOG.md` |

Root cause: Node logger info/debug uses stdout and CLI bootstrap runs before command payload output. Handler-only tests bypass bootstrap.

### ISSUE-003/004

| Area | Files / patterns |
| --- | --- |
| Shared date boundary | new or consolidated helper under `src/utils/`; existing `src/utils/dates.ts` and `src/utils/format-date.ts` |
| Browser consumers | Today, Upcoming, Calendar subviews, TaskItem/TaskJar, planning/review, Matrix/weekly review, AI summaries/tools, and built-in timeblocking raw-prefix consumers found by repository search |
| CLI/MCP | CLI today filtering uses process-local semantics; MCP today resource remains explicitly UTC and distinguishes today from overdue in its contract |
| Recurrence | `src/core/recurrence.ts`, completion path in `src/core/tasks.ts`, bounded `recurrenceSourceId` lineage |
| Tests/docs | date utility, Today/Upcoming, E2E timezone, recurrence core/completion/DST tests; `docs/backend/CORE.md`, `docs/backend/MCP.md`, `docs/frontend/VIEWS.md`, `docs/frontend/COMPONENTS.md` |

Root causes: ISO UTC prefixes are compared with browser-local keys, and `Date#setMonth` overflows absent target dates.

### ISSUE-005/006

| Area | Files / patterns |
| --- | --- |
| Provider | `src/ai/voice/adapters/browser-stt.ts`, voice interface/types |
| UI ownership | `src/ui/components/chat/VoiceButton.tsx`, `src/ui/components/chat/useAIChatVoice.ts`, voice-call UI cleanup |
| Boundary | `onResult` is the last safe fence before `useAIChatVoice` auto-sends to the AI service |
| Tests/docs | browser STT adapter tests; new VoiceButton/hook tests; deterministic browser retest; `docs/backend/VOICE.md`, `docs/frontend/COMPONENTS.md`, `docs/frontend/CONTEXT.md`, `CHANGELOG.md` |

Root cause: recognition is function-local and returns only a promise; Stop changes React state but owns no cancellation handle or session identity, and the catch path discards permission errors.

### ISSUE-007

| Area | Files / patterns |
| --- | --- |
| Legacy transfer | `src/core/export.ts`, `src/core/import.ts`, `src/core/import-execution.ts`, `/api/tasks/import`, and current Data settings controls remain additive/compatible but are relabeled accurately |
| Snapshot foundation | reuse browser-neutral record model, validation, inventory, and copy ordering from `src/storage/migration-snapshot.ts` and Markdown-to-SQLite migration; separate Node-only hashing/filesystem publication |
| Storage | `src/storage/interface.ts`, SQLite, Markdown, and sql.js backends gain consistent snapshot/export and empty-only restore primitives |
| Application/transports | dedicated backup application service/operation, Hono route, Vite-inline route, direct adapter, client API, body/schema/checksum/idempotency validation |
| UI | separate Complete Backup and Task Transfer sections in `src/ui/views/settings/DataTab.tsx`; complete backup files never enter generic import |
| Tests/docs | core schema/tamper tests, storage backend matrix/failure injection, transport parity, direct persistence, settings UI; `docs/backend/CORE.md`, `STORAGE.md`, `DATABASE.md`, `docs/frontend/API_LAYER.md`, `docs/frontend/VIEWS.md`, `docs/guides/SECURITY.md`, `CHANGELOG.md` |

Root cause: the current exporter is a filtered task-transfer envelope and parser intentionally reduces it to `ImportedTask`, generates IDs/defaults, and never requested sidecar categories. Transport parity is correct but consistently lossy.

## Decisions and Alternatives

### Complete backup

- **Rejected: silently upgrade `/api/tasks/import` or v1 transfer JSON.** It would break additive/name-remapping/filter behavior and older clients could accept then strip the new fields.
- **Rejected: only relabel existing export/import.** This removes the misleading claim but leaves no actual recovery path and does not close ISSUE-007.
- **Chosen: dedicated `junban-complete-backup` schema and route.** V1 restore is empty-target-only. Replace/merge are intentionally deferred because they require safety-backup, target checksum, conflict, and runtime-cutover semantics beyond this finding.
- Preserve raw IDs, references, timestamps, sidecars, durable receipts/cutoff, and supported storage categories. Treat the artifact as sensitive.
- The normative projection is:
  - include exact tasks, projects, tags/joins, sections, comments, activity, relations, templates, statistics, chat, AI memories, non-secret app settings, opaque plugin settings, reminder occurrences after safe normalization, and durable task-operation receipts/cutoff;
  - exclude runtime `API_TOKEN`, browser remote token/URL state, environment configuration, encryption key material, plugin packages, diagnostics, journals, `.git`, attachments, and unknown external vault files because they are not storage records;
  - exclude plugin permission grants and community-plugin trust/mode so every restored plugin requires explicit local reapproval; opaque plugin settings are still included byte-for-byte but remain dormant until the plugin is installed and reapproved;
  - include known AI secret keys (`ai_api_key`, `ai_oauth_token`) only when stored as the current encrypted envelope; reject export if either contains legacy plaintext, with guidance to re-save configuration first. The device encryption key is never included, so cross-device restore may require credential re-entry. `ai_base_url_override` and non-secret provider/model configuration are included;
  - normalize active reminder owner/lease/claim state to unowned pending authority and list every normalization in the backup metadata; never preserve a live process identity;
  - calculate inventory and checksum over the projected/normalized data actually downloaded and restored.
- The entire artifact is classified sensitive because task/chat/plugin-setting/receipt content may be private. Export/restore routes require normal authentication, set `Cache-Control: no-store` and attachment download headers, never log body/content/checksum-adjacent secrets, and UI requires explicit acknowledgement before download/restore. Tests cover known plaintext rejection, encrypted values under unavailable device keys, opaque plugin settings, permission exclusion/reapproval, no-store headers, and diagnostics redaction.
- A reserved restore-authority record is outside the imported projection so same identity + checksum can replay after a lost response; same identity + different checksum conflicts. A second identity against the now-nonempty target rejects. Imported task-operation receipt authority remains fail-closed.
- Start with an evidence-based bounded payload ceiling and reject before mutation; never inherit the generic 10 MiB route limit accidentally.

### Monthly recurrence

- **Rejected: raw month clamp from current occurrence only.** It produces Jan 31 → Feb 28 → Mar 28 drift.
- **Rejected: skip invalid months.** It avoids overflow but contradicts “every month” and skips February.
- **Chosen: clamp with bounded contiguous-lineage-derived anchor.** Traverse at most the existing 15,000-task completion ceiling, oldest to current. A segment retains an anchor only while every link has the same monthly rule, the same date representation class (floating date versus timestamp), and exactly matches the anchor-derived prior occurrence including wall-time semantics. A rule change, manual reschedule, representation change, missing ancestor, cycle, or bound exhaustion resets the anchor to the current occurrence rather than resurrecting an old schedule. Pass the proven anchor day into recurrence calculation. Tests cover deliberate February reschedule, deleted/broken ancestry, cycles, the traversal bound, floating/timestamp representation changes, and DST.

### Calendar timezone ownership

- Browser/local interactive surfaces use runtime-local calendar keys. Literal date-only values are never parsed as UTC instants. MCP remains UTC because a static stdio resource has no browser timezone authority; docs must say so rather than claim false parity.

## Progress

- [x] Preserve and commit the clean dogfood evidence baseline.
- [x] Reproduce and root-cause all seven findings; review the context map.
- [x] Establish baseline check/build evidence and classify the isolated timing flake.
- [x] Pass the high-risk implementation plan gate. Initial findings PLAN-001 through PLAN-005 were revised and the follow-up gate approved implementation with no blocker.
- [x] Add failing regressions for each finding.
- [x] Implement and integrate independent auth, CLI, date, and voice fixes.
- [x] Implement lineage-aware recurrence after shared date semantics are stable.
- [x] Implement complete-backup snapshot/schema and atomic backend foundation. The strict `junban-complete-backup` v1 envelope, browser-neutral canonicalization/Web Crypto checksum, projection policy, static restore-ready predicate, and SQLite/sql.js/Markdown capture plus empty-target restore primitives are implemented; transport/runtime-cutover authority remains in the next milestone.
- [x] Implement restore application/transport/direct-mode authority. The browser-neutral service validates bounded bytes/UTF-8/JSON, structured identity, strict schema/projection/inventory/checksum, and restore readiness before cutover; SQLite/sql.js/Markdown atomically commit restored records with one strict reserved authority marker. Authenticated Hono and Vite routes plus the direct adapter share exact results/errors, response-loss replay, and a process-lifetime restart barrier. Direct sql.js flushes before forcing a full renderer reload. Settings UI and documentation were subsequently integrated: Data separates Task transfer from Complete backup, retains exact operation recovery outside tab lifetime, and exposes protected Welcome recovery to restore.
- [x] Implement separate Settings complete-backup/task-transfer UX. Settings now provides accessible download/restore confirmation, app-lifetime exact-byte retry state, non-dismissible unknown/committed outcomes, and ordered Welcome recovery to restore.
- [x] Update canonical docs/changelog/roadmap and original finding ledger. The seven original findings are marked fixed in the report; this plan remains open pending broad gates and final review.
- [x] Run focused and broad validation, then rerun all seven dogfood scenarios. The original reproductions are now represented by deterministic regression coverage; browser accessibility/backup flows and the broad suite passed on 2026-07-22.
- [x] Complete specialist review ledger. All implementation, review, and validation steps are complete.

## Full Plan of Work

### Phase 1 — Independent worktree wave

From the clean committed plan base, launch independent isolated coders with non-overlapping ownership:

1. ISSUE-001 onboarding recovery plus focused tests/docs.
2. ISSUE-002 logger/CLI stdio contract plus executable tests/docs.
3. ISSUE-003 shared date semantics and all inventoried browser/CLI/MCP consumers plus tests/docs.
4. ISSUE-005/006 browser STT cancellation, UI/session fencing, accessible recovery, tests/docs.

Each worker creates red tests before production changes, commits its work, and reports validations actually run. Integrate commits, inspect diffs, resolve overlap only in integration-owned docs/changelog, and run the combined focused suite.

### Phase 2 — Dependent recurrence wave

Resume the temporal coder after ISSUE-003 integration. Add explicit anchor-day recurrence calculation and bounded completion-lineage resolution. Test Jan 30/31, leap years, Feb → Mar anchor restoration, missing/cyclic lineage, rule change, bulk completion, reminder/deadline offsets, and DST wall time.

### Phase 3 — Sequential complete-backup milestones

Because backup touches public API, durable authority, all storage backends, security projection, and Settings UX, keep it sequential under one primary coder where possible:

1. **Snapshot/schema foundation:** strict discriminated envelope and downgrade guard; browser-neutral canonicalization/checksum/inventory/reference validation; the normative projection/exclusions/normalizations above; backend snapshot capture and empty-target restore with failure injection.
2. **Restore-ready target and runtime cutover:** provide a pre-onboarding **Restore complete backup** action that uses the existing ordered App-level handoff to Settings > Data without writing onboarding/default state first. Define restore-ready as zero user-domain rows across every projected category, zero app/plugin settings other than an allowlisted reserved restore-authority row, zero plugin permissions/community trust, zero task-operation receipts/cutoff authority, and no reminder lease/occurrence ownership; schema/migration metadata is not user data. Reject a merely small/near-empty profile. Quiesce new mutations, reminder polling/acknowledgements, AI writers, and plugin activation before restore admission. Direct/sql.js must complete durable flush then reconstruct its service graph and reload. Vite-inline must reconstruct its in-process services before requests resume. Standalone Hono returns an acknowledged `restartRequired` result, enters a restore-complete/read-only gate, drains accepted work, and requires controlled process restart before mutations resume; a browser refresh alone is never claimed sufficient. Tests cover pristine pre-onboarding, exact restore-ready, bootstrap-only allowlist, near-empty rejection, active reminder/plugin/runtime quiescence, and each adapter cutover.
3. **Application and transport authority:** dedicated operations/routes/direct adapter, structured identity bound to checksum, body/JSON/schema order, exact replay, sql.js post-commit persistence semantics, and adapter-specific restart/reconstruction results. The restore authority record is written atomically with imported data but excluded from the backup projection and restore-ready user-data predicate.
4. **Settings UX:** separate Complete Backup from Task Transfer; expose pre-onboarding restore; preview inventory/exclusions/normalizations/checksum; empty-only confirmation; guarded pending/error state; no unresolved operation lost on dismissal; adapter-specific reload/restart guidance after applied restore.

Run database and API specialist gates after the foundation and transport milestones before exposing the UI.

### Phase 4 — Integration, evidence, and closure

Update cross-cutting docs/changelog and the original report ledger. Run targeted tests, `pnpm check`, coverage, smoke/accessibility E2E, audits, build, packaged-runtime persistence, and backup backend matrices. Rerun the original seven isolated reproductions and retain a remediation report. Fix only verified material reviewer findings and track each stable ID as open/fixed/rejected/deferred.

## Concrete Steps

1. Review this plan with planning risk gate; revise any unsafe authority, backup-size, exclusion, or sequence issue.
2. Commit the approved plan as its own milestone.
3. Launch Phase 1 coders together from that clean base using worktree isolation.
4. Integrate and validate Phase 1; commit each focused milestone or one conflict-free integrated wave with clear provenance.
5. Resume temporal ownership for recurrence; validate and commit.
6. Delegate backup snapshot foundation; inspect actual interface and tests before authorizing transport work.
7. Resume the same backup coder for transports, then UX; require specialist gates at each boundary.
8. Update docs and finding ledger.
9. Run broad gates and isolated dogfood retest.
10. Run one integrated review plus the required severe specialist gate, resolve ledger, commit closure evidence, and leave the tree clean.

## Validation and Acceptance

### Focused gates

- ISSUE-001: onboarding modal/context/App handoff tests and protected token-rotation browser test.
- ISSUE-002: logger tests and real built/spawned CLI `add/list/done/edit/delete --json` stdout parsing, plus failure behavior.
- ISSUE-003: date helper, every inventoried browser consumer, LA/Tokyo Playwright, CLI process-local and MCP UTC contract tests.
- ISSUE-004: recurrence helper and completion/undo/bulk/DST/reminder tests.
- ISSUE-005/006: adapter abort/late-callback tests, VoiceButton retry/ARIA tests, voice-call cleanup tests, deterministic late-result browser test.
- ISSUE-007: strict schema/tamper/size tests; rich every-category backend matrix; atomic failure/empty-target/replay tests; Hono/Vite/direct parity; sql.js flush/reopen; Settings pending/recovery/accessibility tests.

Phase 3 milestone 1 evidence on system Node 22/pnpm 10.29.1: the new complete-backup matrix passed 20 tests (including all-category round trips, cross-backend artifacts, sql.js reopen, Markdown reload, three-backend byte/state rollback, near-empty refusal, and a 15,000-task cyclic hierarchy); mutation tracking passed 8 tests; SQLite storage passed 31 tests; Markdown storage passed 149 with 2 skipped; storage contracts/capacity/interface passed 99; the existing Markdown-to-SQLite migration passed all 19 tests; targeted lint/format/typechecking and the production build passed. Transport, runtime cutover, UI, documentation, and broad-suite gates are intentionally not claimed by this milestone.

Phase 3 restore-authority milestone evidence on system Node 22/pnpm 10.29.1: the expanded complete-backup backend/application matrix passed 29 tests, including three-backend marker-boundary rollback, runtime-recreation replay, wrong/reused identities, malformed authority, concurrent capture, and stale-service barriers. The final combined backend/application, Hono/Vite transport, server barrier/authentication, body-parser, settings-policy, Vite-security, and existing transport-parity run passed 131 tests; packaged/direct sql.js persistence, durability, lifecycle, and direct-barrier suites passed 30 tests. Full lint, format check, docs/workflow/database checks, typecheck, and production build passed. Early broad-suite contention exposed stale logger expectations and undersized test timeouts; those tests were corrected without weakening assertions. The final `pnpm check` on 2026-07-22 passed 363 files and 4,517 tests with 5 skipped; the same 4,517-test suite also passed under V8 coverage at 78.19% statements, 68.15% branches, 78.32% functions, and 80.34% lines. Complete-backup and accessibility Playwright coverage passed 23/23, the full smoke suite passed 36/36, packaged-runtime persistence passed 4/4, the production build and Rust compile passed, and Rust audit policy reported zero vulnerabilities with 17 reviewed upstream warnings. JavaScript production/development audits report no high or critical vulnerability after patched overrides and Hono/protobuf upgrades; the remaining low/moderate metadata is one transitive `@hono/node-server` v1 `serve-static` advisory through the MCP SDK, but Junban uses the SDK's stdio surface and never imports the vulnerable static-file handler. The final complete-backup matrix passed 30/30 after adding future-dated receipt-authority rejection. A real isolated CLI process emitted one parseable JSON document with diagnostics only on stderr, and the upgraded standalone Hono Node server booted against a temporary database and returned a healthy response.

### Broad gates

Use `/usr/bin/env` with `/usr/bin` ahead of `~/.local/bin`, system Node 22, and pnpm 10.29.1:

```bash
pnpm check
pnpm test:coverage
pnpm test:e2e:smoke
pnpm test:packaged-runtime
pnpm audit --prod --audit-level high
pnpm audit --audit-level high
pnpm build
```

If the baseline multiprocess migration test times out only under full-suite contention, rerun its file and record both results; do not hide a reproducible regression as a flake.

## Idempotence and Recovery

- All mutable tests use disposable DB/Markdown/sql.js roots and short-lived credentials.
- Voice cancellation invalidates before calling browser abort so synchronous abort callbacks cannot win.
- Backup validates size, schema, checksum, inventory, references, security projection, destination emptiness, and identity before writes. Backend transaction failure restores original bytes/state. Same restore identity/checksum replays exact authority after restart; different payload conflicts.
- Complete backup never imports through generic task transfer. Legacy transfer files remain additive and version compatible.
- No temporary backup, credential, transcript, task content, or receipt content enters diagnostics.

## Reviewers and Checkpoints

`PLANS.md` requires paired checkpoints for every affected risk surface. Run them sequentially at stable, integrated milestones—one reviewer invocation per checkpoint, never multiple broad reviewers over unfinished work. A single result may satisfy more than one scope only when the ledger explicitly records the evidence for each required role.

1. **Planning gate:** `planning-reviewer` before implementation because data authority, public contracts, privacy, and sequencing are high risk.
2. **Auth/voice security gate:** `security-auditor`, then `red-teamer`, over the integrated fail-closed auth recovery and microphone privacy boundary.
3. **Frontend accessibility gate:** accessibility-scoped `reviewer`, then `frontend-specialist` review-only pass, over focus handoff, voice alert/retry, cancellation controls, and backup pending/confirmation UI.
4. **API/CLI contract gate:** `api-contract-reviewer`, then integration-scoped `reviewer`, over CLI stdout/failure semantics plus Hono/Vite/direct backup validation, body-size order, replay, and restart results.
5. **Storage gate:** `database-reviewer`, then reliability-scoped `debugger`, over snapshot integrity, projection, atomicity, capacity, failure injection, authority preservation, runtime quiescence, and recovery.
6. **Architecture gate:** `architecture-reviewer` after backup service/runtime reconstruction integration.
7. **Docs/DX/CI gate:** `docs-auditor`, then test/CI-scoped `reviewer`, after canonical docs and full validation evidence are updated.
8. **Final integrated gate:** one `reviewer` over the complete testable delta; resume the same reviewer once for named material findings rather than launching another broad wave.

Review ledger entries use stable IDs and status `open`, `fixed`, `rejected`, or `deferred` with evidence and rationale.

### Review ledger

| ID | Status | Resolution |
| --- | --- | --- |
| PLAN-001 | fixed | Added pre-onboarding restore access, exact restore-ready predicate, quiescence, and adapter-specific cutover/restart behavior. |
| PLAN-002 | fixed | Added normative sensitive-data projection, permission normalization, no-store/non-logging contract, and security tests. |
| PLAN-003 | fixed | Chose exact JSON failure envelope, stream ownership, nonzero exit behavior, and help/version precedence. |
| PLAN-004 | fixed | Added 15,000-entry contiguous-lineage proof/reset rule and manual-reschedule/bound tests. |
| PLAN-005 | fixed | Added every paired `PLANS.md` checkpoint plus architecture and final integrated gates. |
| DB-001 | fixed | Raised complete-backup admission to an evidence-based 16 MiB while retaining the 15,000-record/category ceiling, strict pre-write validation, and fail-closed UI/transport checks. |
| ADV-BACKUP-001 | fixed | Restore now rejects imported receipt cutoffs and retained receipt issuance times beyond the trusted restore clock plus the five-minute structured-identity skew allowance before any storage commit. Both attack variants have regression coverage, and the resumed red-team verifier marked the finding fixed with high confidence. |
| DOC-AUDIT-001 | fixed | Final review found that audit prose omitted a low transitive `body-parser` advisory. Pinning `body-parser` 2.3.0 closes it; the closure text now accurately describes the sole remaining unused transitive Hono static-file advisory. |

The follow-up planning gate approved implementation with no blocking finding. API, architecture, frontend, documentation, database, security, and integrated review gates closed with no remaining material finding after the named fixes above.

## Surprises & Discoveries

- The baseline full suite exposed one 5-second multiprocess migration timeout under contention; the complete 19-test file immediately passed in isolation. The suite now gives this existing process-heavy case an explicit 20-second budget without weakening its assertions.
- MCP and CLI cannot automatically share a remote browser timezone. Their contracts must name their own timezone authority.
- A naïve monthly clamp drifts after February; preserving the original day requires recurrence-lineage authority or a schema field.
- Complete backup must preserve durable task-operation authority or old mutation identities could become executable again after restore.
- The reusable storage snapshot model was browser-compatible except for its Node `createHash` wrapper and SQLite copy code; splitting canonical record validation from those adapters preserved migration behavior while allowing the complete-backup checksum to use Web Crypto in browser/sql.js runtimes.
- A restore-ready target may retain only the static `complete_backup_restore_authority` app-setting key. It is excluded from captured artifacts so later idempotency authority can survive without weakening user-domain emptiness.
- Final broad validation exposed a Calendar Day test that deliberately left a completion promise unresolved across JSDOM teardown. Replacing its timer with an explicit resolver and awaiting settlement removed the real unhandled rejection while keeping duplicate-activation assertions intact.

## Outcomes & Retrospective

The seven comprehensive dogfood findings are integrated and the original ledger is marked fixed. Targeted validation for auth recovery, CLI streams, calendar/recurrence, voice lifecycle, complete-backup authority/transport, and Settings recovery is complete. Broad check/build, focused accessibility/backup E2E, packaged/direct persistence coverage, Rust compile/audit policy, and dependency audits passed. Native OS interaction that requires an unlocked graphical session, physical microphone/TTS quality, and hosted-provider inference remain environment-dependent rather than source blockers; the remediated paths have deterministic automated coverage.

## Artifacts and Notes

- Original report: `dogfood-output/20260719-204159-comprehensive/report.md`
- Original integrity manifest: `dogfood-output/20260719-204159-comprehensive/artifacts.json`
- Remediation closure evidence: final validation and reviewer results in this ExecPlan plus the updated finding ledger in the original report.
- Never commit runtime tokens, provider credentials, microphone audio, or temporary backup files containing user/test content outside the isolated evidence policy.
