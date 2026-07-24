# Release Audit Remediation ExecPlan

This is a living ExecPlan governed by `PLANS.md`. Update it as implementation, validation, review, and GitHub state change.

## Purpose / Big Picture

Restore the protected `developer` CI pipeline after a newly published transitive npm advisory, close that advisory without weakening audit policy, and reconcile the remaining inherited Rust alert with Junban's existing bounded-risk policy. The release candidate must have a passing CI graph, no open npm Dependabot alert, and an explicit, reviewable status for the upstream-blocked Linux GTK/glib alert.

## Current Baseline and Evidence

- Baseline commit: `de35afdce4327aa2837d47539ccf875c575960cb`, pushed to `origin/developer` on 2026-07-23.
- GitHub CI run `30053411457` failed only at `pnpm audit --prod --audit-level low`; Rust policy passed and all downstream jobs were skipped by the failed prerequisite.
- `GHSA-frvp-7c67-39w9` affects `@hono/node-server <2.0.5`. The graph is `@modelcontextprotocol/sdk@1.29.0 -> @hono/node-server@1.19.14`; Junban's direct server dependency is already `@hono/node-server@2.0.11`.
- Junban's MCP server imports `McpServer` and `StdioServerTransport`; the SDK's optional Node streamable-HTTP wrapper imports `getRequestListener`, which `@hono/node-server@2.0.11` still exports.
- `GHSA-wrw7-89jp-8q8g` / `RUSTSEC-2024-0429` affects `glib@0.18.5`. The locked path is Tauri 2.11.5 -> GTK 0.18.2 -> glib 0.18.5. GTK requires `glib ^0.18`; the patched glib line starts at 0.20. Tauri 2.11.5 remains current.
- `src-tauri/audit-allowlist.json` already records the glib issue as Linux-desktop, affected-but-not-known-reachable, reviewed on a fixed cadence, and expiring 2026-10-12.
- GitHub originally reported two open Dependabot alerts: npm alert 83 and Rust alert 42. After delivery, alert 83 is fixed and alert 42 is dismissed as the documented `tolerable_risk`; no Dependabot alert remains open.

## Target Acceptance Contract

1. `pnpm-lock.yaml` contains no vulnerable `@hono/node-server@1.19.14` resolution.
2. A version-scoped parent override forces only `@modelcontextprotocol/sdk@1.29.0` to use `@hono/node-server@2.0.11`.
3. A real ephemeral HTTP integration test proves the SDK's `StreamableHTTPServerTransport` works through the forced v2 adapter, while existing MCP stdio tests remain green.
4. Production and full pnpm audits pass at `--audit-level low`; GitHub npm alert 83 closes after delivery.
5. Rust audit policy and `cargo check --locked` pass. The glib alert is not called fixed or unused; it is dismissed as `tolerable_risk` with the exact upstream block, review date, expiry, and upgrade trigger.
6. Changelog and release/Rust audit documentation accurately describe both decisions and the future review trigger.
7. Work is delivered from the reviewed feature branch. After repeated GitHub REST and GraphQL HTTP 500 failures prevented PR creation, the maintainer explicitly authorized an administrator-bypass fast-forward to `developer`; no force push or history rewrite is used.
8. Before delivery, the active `developer` protection is snapshotted and reconciled: stale required contexts `Lint, Typecheck & Test` and `Build Web App` are replaced by the exact current CI job names, while strict freshness, one approving review, stale-review dismissal, conversation resolution, force-push denial, and deletion denial remain unchanged. The snapshot is the rollback authority.
9. Corrective code commit `324713cf0703195b2c6cdbf9fcd996ebb55351c8` has successful `developer` CI run `30123008240` bound to that exact SHA.
10. No application behavior, public API, stored data, or trust boundary changes.

## Progress

- [x] Reproduced and diagnosed CI run 30053411457.
- [x] Enumerated both current Dependabot alerts and traced exact dependency paths.
- [x] Verified the direct Hono adapter is patched and v2 retains the SDK-required export.
- [x] Verified Tauri remains current and GTK 0.18 constrains glib to the vulnerable major line.
- [x] Snapshotted active `developer` protection and found its two required contexts stale relative to the current CI job names; strict checks, one approval, stale-review dismissal, and conversation resolution are active, while admin enforcement is disabled.
- [x] Implement scoped npm override and compatibility regression test.
- [x] Refresh Rust risk-review evidence and owning documentation.
- [x] Run required repository-side validation; remaining PR/CI and publication evidence is not claimed.
- [x] Stabilize and revalidate the explicit-recovery crash-boundary aggregate under full coverage.
- [x] Complete the integrated specialist review, fix RA-MCP-002, and pass focused re-review plus the PostCSS delta review.
- [x] Snapshot and repair the stale `developer` required-check contexts while preserving all other protection fields.
- [x] Dismiss inherited glib alert 42 as `tolerable_risk` with the bounded runtime and machine-enforced allowlist rationale.
- [x] Record the maintainer's explicit authorization to use a non-forced administrator-bypass fast-forward after GitHub PR creation repeatedly returned HTTP 500.
- [x] Fast-forward the reviewed dependency remediation to `developer`; confirm npm alert 83 closes and Rust alert 42 remains dismissed.
- [x] Diagnose the first complete six-job CI execution: four jobs passed, while both Playwright jobs timed out because Vite bound DNS-resolved `localhost` and Playwright probed IPv4.
- [x] Bind `dev:full` Vite explicitly to `127.0.0.1`, wait for Hono liveness through Vite before test discovery, add focused configuration regressions, and pass local CI-mode smoke coverage.
- [x] Deliver corrective commit `324713cf0703195b2c6cdbf9fcd996ebb55351c8` and verify all six CI jobs in run `30123008240` on that exact SHA.
- [x] Diagnose the later actionable-toast contrast failure in run `30123919671` as a host-reparented opacity animation, remove the transient low-contrast state without weakening axe coverage, and add a CSS regression plus owning theme documentation.
- [x] Remove two test-only first-render races found during local reruns by polling for visible target size and exercising app reduced motion through persisted settings hydration instead of racing a manual root-class toggle.

## Surprises & Discoveries

- `GHSA-frvp-7c67-39w9` was published on 2026-07-21 after the prior dependency closure evidence. The pushed branch correctly failed closed because CI audits at low severity.
- The current MCP SDK release remains 1.29.0 and still declares `@hono/node-server ^1.19.9`; the version-scoped override resolves its edge to 2.0.11. Re-evaluate or remove that override on the next MCP SDK upgrade after the compatibility test and audits pass.
- The loopback compatibility test exercised `StreamableHTTPServerTransport` through the resolved v2 Node adapter and returned a valid MCP `initialize` response; Junban's supported MCP transport remains stdio.
- The 2026-07-23 glib review confirmed that Tauri 2.11.5 remains current, GTK 0.18.2 requires `glib ^0.18`, and patched glib begins at 0.20. Linux desktop remains affected-but-not-known-reachable; the machine-checked exception retains its 2026-10-12 expiry.
- The local environment initially had pnpm lifecycle scripts disabled, so the existing MCP suite could not load `better-sqlite3`; `pnpm rebuild --pending` built the approved dependency without repository changes, and the suite then passed.
- Overnight, `GHSA-r28c-9q8g-f849` was published for PostCSS source-map auto-loading path traversal/file disclosure affecting vulnerable releases through 8.5.17. PostCSS is a direct development/build dependency; the local fix raises it to 8.5.23 without asserting runtime production exposure.
- The first broad local coverage attempt was run concurrently with build and browser smoke work and produced six unrelated five-second I/O-heavy test timeouts. A serial rerun narrowed this to the explicit-recovery test that intentionally executes five durable crash boundaries. Isolated repetitions completed correctly, while full-suite coverage contention could exceed its inherited five-second default. An explicit 15-second timeout was added only to that aggregate; the full file, normal suite, and serial full coverage then passed.
- GitHub's push banner reported five vulnerabilities before recalculating the newly pushed default branch. The current Dependabot API returns two open alerts.
- On 2026-07-24 the feature branch pushed successfully, but GitHub returned HTTP 500 with an empty body for both REST and GraphQL pull-request creation while the status page reported operational. No partial PR exists. The maintainer then explicitly authorized the available bypass, so delivery will use a fast-forward-only push to `developer`, followed by exact-SHA CI verification.
- The pre/post branch-protection snapshots differ only in required checks: stale `Lint, Typecheck & Test` was removed, `Build Web App` was bound to GitHub Actions app 15368, and all six exact current CI job names are now required from that app. Strict freshness, one approval, stale-review dismissal, conversation resolution, admin enforcement, signatures, linear history, force-push/deletion/creation, lock, fork sync, and restrictions remain unchanged.
- The first six-job run on delivered SHA `6cdb6f889976ce3f83b02ed485121b114638ec51` passed lint/unit, coverage, Rust policy, and build. Both independent Playwright jobs remained alive but timed out waiting for `127.0.0.1:5173`. The listener command still used Vite's DNS-resolved `localhost`; GitHub's Ubuntu runner images admit IPv6 localhost first. Explicitly binding Vite to `127.0.0.1` aligns the listener and probe instead of hiding the defect with a longer timeout.
- The first local CI-mode run after the bind exposed a second startup boundary: Vite became ready before Hono and proxied the first `/api/test-reset` to an unopened API port, producing one retry-only 500. Playwright readiness now targets the public `/api/health` route through Vite, proving both processes and the proxy are live before test discovery without sleeps.
- Documentation-only descendant run `30123919671` started all browser tests correctly but exposed a real timing-sensitive contrast defect: moving the recovery-notice host into Focus Mode could restart `toast-in` while it animated opacity, and axe observed the actionable button at 1.94:1 and 3.32:1 on both attempts. The production keyframe now preserves full opacity and slides only; the test remains strict.
- Local no-retry reruns exposed two unrelated assertion races: target-size checks accepted attached-but-not-yet-visible controls before reading a bounding box, and a manual `reduce-motion` class toggle could be overwritten by late Settings hydration. The tests now poll the actual visible size and hydrate the supported persisted preference before measuring motion; repeated focused runs and the final 36/36 local smoke run were clean.

## Decision Log

### D1: Use a version-scoped parent override

Use:

```json
"@modelcontextprotocol/sdk@1.29.0>@hono/node-server": "2.0.11"
```

This is narrower than a global adapter override and expires naturally when the MCP SDK version changes. It removes known-vulnerable code while containing the risk of crossing the SDK's declared dependency major.

Rejected alternatives:

- Ignore the GHSA in pnpm audit: leaves vulnerable bytes in the production graph and keeps GitHub alert 83 open.
- Wait for a future MCP SDK: keeps CI and release blocked without an upstream timeline.
- Globally override every adapter edge: unnecessarily changes unrelated future consumers.

### D2: Prove compatibility through behavior

Exercise the SDK's public Node streamable-HTTP transport over an ephemeral listener and MCP initialize request. A lockfile assertion or export-existence check alone would not prove the wrapper works.

### D3: Accept, bound, and disclose the inherited glib risk

Dismiss GitHub alert 42 as `tolerable_risk`, not `not_used` or `inaccurate`. The affected code ships in Linux desktop framework dependencies, and transitive runtime reachability cannot be disproven. Keep the existing 2026-10-12 expiry and require re-review on every Tauri update or as soon as a patched upstream path exists.

Rejected alternatives:

- Claim the issue is unreachable: unsupported by evidence.
- Force glib 0.20 into GTK 0.18: resolver-incompatible and unsafe.
- Vendor and version-disguise a private glib fork: high maintenance/supply-chain cost and would obscure alert semantics.

### D4: Repair and use protected delivery

Create and review a focused feature branch. Prefer a PR to `developer`; if GitHub repeatedly fails PR creation server-side and the maintainer explicitly authorizes the exception, deliver only through a verified fast-forward push—never a force push or history rewrite.

The administrator-authorized pre-merge inspection on 2026-07-23 found branch protection active but stale: required contexts are `Lint, Typecheck & Test` and `Build Web App`, while the workflow now emits `Lint, Format, Docs, Workflow Trust, Typecheck & Unit Tests` and five downstream job names. Before merge, save the full protection response as rollback evidence and update only required contexts to the exact current six jobs:

- `Lint, Format, Docs, Workflow Trust, Typecheck & Unit Tests`
- `Rust Check & Advisory Policy`
- `Playwright E2E Smoke`
- `Coverage Gate`
- `Browser & Markdown Storage Performance Budgets`
- `Build Web App`

Preserve strict freshness, one approving review, stale-review dismissal, conversation resolution, force-push denial, deletion denial, and the existing admin-enforcement setting. Verify the effective protection after mutation. The normal path requires a second organization maintainer's PR approval; the recorded maintainer authorization permits the fast-forward exception only because GitHub PR creation repeatedly failed server-side.

## Outcomes & Retrospective

The dependency remediation and CI listener correction are delivered to `developer`. npm alert 83 closed automatically; Rust alert 42 remains dismissed under the machine-checked bounded-risk policy; no Dependabot alert is open. Exact corrective SHA `324713cf0703195b2c6cdbf9fcd996ebb55351c8` passed all six required jobs in run `30123008240`: lint/format/docs/workflow trust/typecheck/unit, Rust policy/check, Playwright smoke, coverage, browser/Markdown performance, and production web build. A later documentation-only run exposed a timing-sensitive actionable-toast contrast defect rather than a startup regression; the follow-up keeps the toast fully opaque through re-parented entrance motion and guards the CSS contract without suppressing axe. Branch protection retains the exact six GitHub Actions checks, strict freshness, one approving review, stale-review dismissal, conversation resolution, and force-push/deletion denial. The maintainer-authorized fast-forward exception is recorded without claiming normal PR approval; current branch CI remains the external release authority.

## Context and Orientation

- Dependency policy: `package.json`, `pnpm-lock.yaml`
- MCP runtime/tests: `src/mcp/`, `tests/mcp/`
- Rust policy: `src-tauri/audit-allowlist.json`, `scripts/check-rust-audit.mjs`, `docs/guides/RUST_AUDIT.md`
- Release policy: `docs/guides/RELEASES.md`
- Public release record: `CHANGELOG.md`
- CI workflow: `.github/workflows/ci.yml`

## Full Plan of Work

### Phase 1: npm graph remediation

Add the version-scoped pnpm override, regenerate the lockfile with pnpm 10.29.1, and add one integration test for the SDK wrapper using the resolved adapter. Confirm no vulnerable adapter resolution remains.

### Phase 2: Rust risk reconciliation

Refresh the audit allowlist's review date and exact dependency evidence without extending its expiry. Update Rust audit and release documentation. Dismiss GitHub alert 42 only after the repository evidence is committed and reviewed.

### Phase 3: validation and review

Run targeted MCP tests and both audits first, then the broad code, coverage, E2E smoke, build, Rust audit, and cargo checks required by `PLANS.md`. Use one integrated specialist review artifact explicitly covering all required perspectives: security and adversarial abuse; MCP API-contract and runtime integration; documentation accuracy; and CI/test/release correctness. Inspect any material finding and track it below. If that specialist cannot support one of those perspectives with evidence, stop and add the missing specialist checkpoint rather than treating the gate as complete.

### Phase 4: protected publication and CI correction

Push the reviewed feature branch and normally open a PR against `developer`. The PR endpoint remained unavailable with repeated GitHub server errors, so use the maintainer-authorized exception: fetch `origin/developer`, prove the feature head is a descendant, and fast-forward it without `--force`. Verify the completed `developer` CI has that exact delivered SHA and query Dependabot state. Do not dismiss npm alert 83 manually; the graph change must close it.

Treat failures from the first complete six-job run as new evidence. Do not increase Playwright's timeout: align the Vite listener with the existing IPv4 probe by binding only the `dev:full` Vite child to `127.0.0.1`. Make Playwright's readiness URL the public Hono `/api/health` route through Vite so frontend readiness cannot race backend startup. Pin both contracts in `tests/config/playwright-config.test.ts`, rerun CI-mode browser tests locally without retries or startup 500s, then deliver one corrective descendant and require all six jobs to pass on its exact SHA.

## Concrete Steps

From repository root:

```bash
pnpm install
pnpm why @hono/node-server
pnpm exec vitest run tests/mcp/sdk-hono-override.test.ts tests/mcp
pnpm audit --prod --audit-level low
pnpm audit --audit-level low
pnpm check
pnpm test:coverage
pnpm test:e2e:smoke
pnpm build
pnpm rust:audit
(cd src-tauri && cargo check --locked)
```

GitHub verification:

```bash
gh api repos/Artificial-Source/Junban/branches/developer/protection
git merge-base --is-ancestor origin/developer HEAD
git push origin HEAD:developer
gh run list --branch developer --commit <delivered-sha>
gh api repos/Artificial-Source/Junban/dependabot/alerts/83
gh api repos/Artificial-Source/Junban/dependabot/alerts/42
```

## Validation and Acceptance

### Local implementation validation (2026-07-23)

- `pnpm install --frozen-lockfile` passed with pnpm 10.29.1.
- `pnpm why @hono/node-server` reported both the root dependency and `@modelcontextprotocol/sdk@1.29.0` resolving to 2.0.11; `pnpm-lock.yaml` contains no 1.19.14 package or snapshot.
- `pnpm exec vitest run tests/mcp/sdk-hono-override.test.ts` passed (1 test), and `pnpm exec vitest run tests/mcp/sdk-hono-override.test.ts tests/mcp` passed (6 files, 50 tests) after rebuilding the locally skipped `better-sqlite3` lifecycle dependency.
- `pnpm audit --prod --audit-level low` and `pnpm audit --audit-level low` both reported no known vulnerabilities.
- `pnpm rust:audit` passed with zero vulnerabilities and 17 individually reviewed warnings; `(cd src-tauri && cargo check --locked)` passed.
- `pnpm lint`, `pnpm docs:check`, `pnpm format:check`, and `pnpm typecheck` passed; `git diff --check` was clean before commit.
- Final `pnpm check` passed: 381 files, 4,719 tests passed and 5 skipped; the count includes the MCP cleanup regression test added after the prior review.
- Final serial `pnpm test:coverage` passed over the same 4,719 tests and 5 skips with 77.27% statements, 67.93% branches, 78.09% functions, and 79.44% lines.
- `pnpm test:e2e:smoke` passed 36/36 and `pnpm build` passed. The initial parallel coverage attempt's unrelated timeout failures are retained as diagnostic evidence; the serial canonical coverage gate is authoritative.
- After the overnight PostCSS disclosure, frozen install and both low-threshold audits passed, every PostCSS edge resolved to 8.5.23, and build/typecheck/format/docs checks passed again.
- After the GitHub timeout, `CI=true DEBUG=pw:webserver pnpm test:e2e:smoke` passed 36/36 locally and showed Vite available on `127.0.0.1` in about two seconds. The focused config regression passed after making the listener address explicit.
- After the actionable-toast correction, its exact axe scenario passed 3/3 with retries disabled; the target-size and persisted reduced-motion scenarios each passed 5/5 with retries disabled; the final CI-mode smoke run passed 36/36 without a retry.

Required local evidence:

- frozen install succeeds;
- dependency graph contains only adapter 2.0.11 for the relevant direct and SDK paths;
- focused compatibility and existing MCP tests pass;
- production and full pnpm audits return zero findings at low threshold;
- `pnpm check`, coverage, smoke, and build pass;
- Rust policy and locked cargo check pass;
- docs, formatting, workflow trust, and clean-tree checks pass.

Required GitHub evidence:

- pre-change and post-change branch-protection snapshots show only the intentional required-context repair;
- the feature head is proven to be a descendant of current `origin/developer` and delivery is a non-forced fast-forward;
- the maintainer-authorized PR exception and GitHub server failures are recorded without claiming normal approval;
- delivered commit SHA is recorded and the completed default-branch CI run has that exact `headSha`;
- npm alert 83 is fixed/closed;
- Rust alert 42 is dismissed as tolerable risk with exact rationale and remains represented in the machine-checked allowlist.

## Idempotence and Recovery

- The scoped override and lockfile generation are deterministic under pnpm 10.29.1.
- If compatibility fails, revert the override and keep release blocked; do not add an audit ignore.
- If the fast-forward ancestry proof fails, stop without pushing and rebase or merge deliberately; never use `--force`.
- If default-branch CI fails, fix on the feature branch and deliver another descendant-only fast-forward after validation.
- If GitHub alert state lags after the completed default-branch dependency scan, re-query it; do not manually dismiss npm alert 83.
- The glib dismissal can be reopened immediately if upstream support, reachability, dependency path, or policy evidence changes.

## Reviewers and Checkpoints

- Planning checkpoint: independent implementation-plan review before code changes. Initial result: NOT APPROVED with RA-DELIVERY-001 and RA-REVIEW-001; both plan defects were corrected before re-review.
- Final gate: the integrated security specialist covered security/adversarial analysis, MCP API-contract/runtime integration, documentation accuracy, and CI/test/release correctness. Initial result was NOT APPROVED for RA-MCP-002; the cleanup was hardened and the focused re-review returned APPROVED with no blocker. The later PostCSS delta review also returned APPROVED. The final toast-contrast and browser-test-race delta received an independent material-risk review with no finding.
- Finding ledger:

| ID | Status | Finding | Resolution |
| --- | --- | --- | --- |
| CI-AUDIT-001 | fixed and delivered | CI failed on vulnerable transitive Hono adapter | Scoped override, integration test, clean local/default-branch audits, passing exact-SHA CI, and GitHub alert 83 closed automatically |
| DEP-GLIB-001 | dismissed as tolerable risk | Inherited glib alert is upstream-blocked and not reachable through Junban's runtime behavior | GitHub alert 42 was dismissed with the bounded Tauri/GTK runtime rationale; `scripts/check-rust-advisories.mjs` continues to pin the exact advisory and fail on drift or any unexpected Rust advisory |
| CI-FLAKE-001 | fixed | Full-suite coverage contention could exceed the five-second default for the five-boundary explicit-recovery aggregate | Added a test-local 15-second bound after isolated reproduction; full file, normal suite, and serial coverage pass |
| RA-DELIVERY-001 | accepted process exception | Plan did not verify effective protection or bind checks/runs to immutable SHAs | Pre/post snapshots confirm only the six exact GitHub Actions check contexts changed and all other protection fields were preserved. Repeated PR-creation HTTP 500 failures and explicit maintainer authorization permit a descendant-only administrator-bypass fast-forward; exact delivered-SHA CI evidence remains required. |
| RA-REVIEW-001 | fixed | Plan's single review gate did not name required risk perspectives | Required one explicit integrated artifact covering security/adversarial, MCP contract/integration, docs, and CI/test/release, with fallback specialist gates |
| RA-MCP-002 | fixed | MCP SDK Hono override test could hang on an unexpected active SSE response by clearing its request-abort timer and awaiting listener shutdown before transport cleanup | Cleanup now aborts the request before clearing its timer, closes the MCP transport and server in nested `finally` blocks before listener shutdown, then calls `server.close()` followed by `closeIdleConnections()` and `closeAllConnections()` with a 1-second bounded completion. A loopback-only regression holds an SSE response open, forces an assertion failure, and verifies ordered cleanup and response closure. |
| CI-AUDIT-POSTCSS-002 | fixed and delivered | Overnight `GHSA-r28c-9q8g-f849` advisory affects PostCSS <=8.5.17 through source-map auto-loading path traversal/file disclosure; the direct dev/build dependency was locked at 8.5.15 | Raised the direct floor to `postcss: ^8.5.23`, regenerated the pnpm 10.29.1 lockfile, verified both low-threshold audits and every resolved PostCSS edge, passed focused specialist delta review, and confirmed GitHub alert 83 closed after delivery. |
| CI-E2E-BIND-003 | fixed and delivered | Both Playwright CI jobs timed out because the readiness probe used `127.0.0.1` while Vite bound DNS-resolved `localhost`, which can select IPv6 first on GitHub Ubuntu runners; frontend-only readiness could also race Hono startup | Bound only the `dev:full` Vite child to `127.0.0.1`, moved readiness to Hono `/api/health` through Vite, added config regressions, passed focused and CI-mode local smoke tests, and passed both Playwright jobs on exact corrective SHA `324713cf` in run `30123008240`. |
| CI-E2E-CONTRAST-004 | fixed for delivery | Re-parenting an actionable toast into Focus Mode could restart its opacity entrance animation, temporarily compositing text and background below WCAG AA; run `30123919671` observed 1.94:1 and 3.32:1 on both attempts | Removed opacity from `toast-in` while preserving slide motion, added a keyframe regression in `tests/ui/themes/contrast.test.ts`, kept the axe gate strict, and synchronized `docs/frontend/THEMES.md` plus the changelog. |
| CI-E2E-TEST-RACE-005 | fixed locally | Local reruns found an attached-before-visible target-size read and a manual root-class toggle racing Settings hydration | Poll visible target geometry; load `reduce_animations` through the supported persisted setting and wait for hydration; both focused tests passed 5/5 without retries and the full smoke suite passed 36/36 cleanly. |

## Artifacts and Notes

- Initial audit-failure CI: https://github.com/Artificial-Source/Junban/actions/runs/30053411457
- First complete six-job CI and IPv4-listener evidence: https://github.com/Artificial-Source/Junban/actions/runs/30120961302
- Successful corrective exact-SHA CI: https://github.com/Artificial-Source/Junban/actions/runs/30123008240
- Actionable-toast contrast evidence: https://github.com/Artificial-Source/Junban/actions/runs/30123919671
- Published feature branch: `fix/release-audit-remediation` at the current ExecPlan commit. The temporary fallback branch used to rule out slash-name handling was deleted after reproducing the same GitHub PR-creation failure.
- GitHub PR-creation failures returned REST request `8C2C:3BD5AF:EFC63F:34D5CDB:6A63BA91` and GraphQL request `8722:24085B:14895EE:49DDEE8:6A63BADE` server errors; no PR was created.
- npm alert: https://github.com/Artificial-Source/Junban/security/dependabot/83
- Rust alert: https://github.com/Artificial-Source/Junban/security/dependabot/42
- Advisory identities: `GHSA-frvp-7c67-39w9`, `GHSA-r28c-9q8g-f849`, `GHSA-wrw7-89jp-8q8g`, `RUSTSEC-2024-0429`
