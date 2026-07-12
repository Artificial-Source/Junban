# Accessibility Testing

Junban uses layered accessibility checks rather than treating one automated scanner as complete proof of accessibility.

## Automated Gate

Run the focused browser gate locally with:

```bash
pnpm exec playwright install chromium # first run only
pnpm test:e2e:accessibility
```

The same spec is part of `pnpm test:e2e:smoke`, so the existing Playwright smoke CI job blocks unexpected violations. The suite uses the locked `@axe-core/playwright` integration, Chromium, the deterministic E2E reset/clock, and WCAG 2.0, 2.1, and 2.2 Level A/AA axe tags.

Current critical surfaces are:

- the app shell semantics and Inbox `#main-content` region
- the desktop Settings > Essentials path

The tests also protect the skip link/main-landmark relationship and route focus. Focus trapping, restoration, names, and modal semantics for existing accessible dialogs remain covered by focused component tests such as `ConfirmDialog` and `TaskDetailPanel`.

Automated scans do not replace keyboard, screen-reader, zoom/reflow, contrast, reduced-motion, or platform assistive-technology review. Expand the gate by adding a small deterministic workflow, not by scanning every route in every smoke run.

## Temporary Finding Handling

The gate runs all configured WCAG-tagged axe rules. It does not disable rule classes. A violation is accepted only when a node matches an explicit finding ID, rule, element signature, rationale, and expected count in `tests/e2e/accessibility.spec.ts`.

Expected counts are deliberate: a new matching node fails the gate, and a remediated node leaves a stale exception that also fails until the exception is removed. Every scan attaches full axe JSON to the Playwright report and prints the observed finding/rule counts in CI.

The initial Settings scan has temporary node-level entries for **A11Y-001** only:

- the unnamed/state-less Essentials toggle (`button-name`)
- five Settings selects that are not associated programmatically with their visible labels (`select-name`)
- the existing selected Settings tab and segmented-control contrast (`color-contrast`)

The test separately characterizes the missing Settings dialog role because axe cannot infer that a modal-looking surface should be a dialog. Settings dialog/focus semantics, toggle naming/state, control labeling/styling, and nested task/chat controls remain visible work for Milestone 5; this tooling milestone does not remediate them.

Do not add a broad selector, rule disable, impact filter, or baseline snapshot to make a failure pass. Either fix a regression or tie the smallest stable node signature to an already-registered material finding with an owner-approved rationale.

## Adding Coverage

1. Use `setupPage(page)` so authentication, data, settings, and time are deterministic.
2. Wait for lazy content to be visible before scanning.
3. Prefer a stable workflow region with `include` over unrelated background content.
4. Call `expectNoUnexpectedAxeViolations()` from `tests/e2e/accessibility.ts`.
5. Add direct semantic/keyboard assertions for behavior axe cannot infer.
6. Run the focused command and the smoke suite when shared Playwright or Vite setup changes.
7. Perform manual assistive-technology review before claiming remediation of a user barrier.
