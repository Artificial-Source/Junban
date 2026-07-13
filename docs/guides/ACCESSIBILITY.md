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

- a dedicated app-shell scan covering the skip link, desktop sidebar, and navigation outside `#main-content`
- the Inbox `#main-content` region with one deterministic seeded task
- the task-detail reminder date/time dialog at a 320px-wide, short viewport
- every desktop Settings tab plus the mobile Settings index and Essentials drill-down at 320x240

The tests also protect the skip link/main-landmark relationship and route focus, including navigation between two full task routes. Settings coverage asserts one named `aria-modal` dialog on desktop and mobile, initial focus, containment, Escape/backdrop dismissal, inactive background content, native control state/keyboard behavior, and exact desktop/mobile trigger restoration. Focus trapping, restoration, names, and modal semantics for other dialogs remain covered by focused component tests such as `ConfirmDialog`, `TaskDetailPanel`, and `DatePicker`. Shared Settings-control tests cover label/description association, native radio arrow-key behavior, required toggle names, checked/disabled state, and color radio groups. Toast component tests cover persistent actionable alerts, queued action/dismiss behavior, and safe focus return.

The reminder date/time picker is a labeled modal dialog with a focus trap. It moves focus into the calendar, restores trigger focus after Escape, Apply, or Cancel, and labels month navigation, calendar days, time, timezone, and repeated-time offset choices. When Task Details owns the picker, its portal remains inside that owning `aria-modal` subtree; a context-menu picker instead receives the task row as an explicit return target. Its Apply/Cancel row remains available in a scrollable, viewport-clamped surface at 320px and mobile-landscape heights. A nonexistent daylight-saving wall time is announced as an error and disables Apply; an ambiguous repeated time exposes explicit Earlier/Later choices with deterministic UTC-offset labels. Component tests cover these semantics, focus trapping/restoration, and discard behavior for Cancel, Escape, and outside click.

Reminder timestamps have **absolute-instant semantics**: Junban stores one canonical UTC ISO instant and converts that instant to the host's current local date, time, and offset whenever the editor opens. Changing the operating-system timezone therefore changes the displayed wall time but not the scheduled instant. The UTC offset is only chosen explicitly when a local wall time occurs twice during a daylight-saving transition. Custom due-date Apply results also carry their selected local wall-time fields, so local midnight remains untimed in non-UTC zones and non-midnight selections remain timed without inferring meaning from the serialized UTC suffix.

Automated scans do not replace keyboard, screen-reader, zoom/reflow, contrast, reduced-motion, or platform assistive-technology review. Expand the gate by adding a small deterministic workflow, not by scanning every route in every smoke run.

## Temporary Finding Handling

The gate runs all configured WCAG-tagged axe rules. It does not disable rule classes. A violation is accepted only when its rule, complete axe target, and exact HTML match one singular fingerprint tied to a finding ID and rationale in `tests/e2e/accessibility.spec.ts`. Container fingerprints also match the exact offending child targets and HTML reported in `relatedNodes`.

Every fingerprint must be observed exactly once. A new node cannot replace a remediated node by preserving a shared class fragment or count: the new target is unexpected and the old fingerprint is stale, so both conditions fail the gate. Each scan attaches the complete axe result (including passes, incomplete checks, inapplicable rules, and violations) plus gate classification evidence.

The app-shell scan has temporary node-level entries for **A11Y-001** only: the Add Task and selected Inbox contrast nodes, plus the undersized My Projects drag and New Project controls. The Inbox scan separately fingerprints the seeded task-list container and its exact offending task row/child controls.

Settings has no A11Y-001 fingerprint exceptions. The former unnamed-select, selected-tab/segmented-control contrast, and missing-dialog characterizations were removed when their exact nodes were remediated. Settings controls now expose native selected/checked/disabled state and programmatic names matching their visible labels; dependent controls are truly disabled instead of relying on `pointer-events`. The remaining A11Y-001 fingerprints are limited to the unchanged app-shell/sidebar and Inbox task-list/task-row findings described above.

In CI, Playwright keeps the terminal `list` reporter and also writes an HTML report to `playwright-report/`. With the locked Playwright version, the full axe JSON attachments are embedded in the self-contained `playwright-report/index.html` and linked from each test result. The smoke job uploads that directory as the `playwright-report` artifact even when tests fail; a missing report now fails the artifact-upload step.

Do not add a broad selector, rule disable, impact filter, or baseline snapshot to make a failure pass. Either fix a regression or tie the smallest stable node fingerprint to an already-registered material finding with an owner-approved rationale.

## Adding Coverage

1. Use `setupPage(page)` so authentication, data, settings, and time are deterministic.
2. Wait for lazy content to be visible before scanning.
3. Prefer a stable workflow region with `include` over unrelated background content. For the shell, scan `body` while explicitly excluding the separately scanned main region. Settings scans use `settings-surface` after each lazy tab reports visible content.
4. Call `expectNoUnexpectedAxeViolations()` from `tests/e2e/accessibility.ts`.
5. Add direct semantic/keyboard assertions for behavior axe cannot infer.
6. Run the focused command and the smoke suite when shared Playwright or Vite setup changes.
7. Perform manual assistive-technology review before claiming remediation of a user barrier.
