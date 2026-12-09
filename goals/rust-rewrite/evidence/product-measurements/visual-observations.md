# Product visual observations

## Reviewed product snapshots

The thirteen affected historical scenes passed on desktop `729cffe0c1c8685cf2cb8bf97a3522cc20c8c010`.
We rendered the same scenes on product `9bd37c97e4eae92624556ead349010d2833d78e3` before
selecting versioned expectations. Both used Playwright 1.65.1, pinned Linux Chromium 159.0.8154.6
and Noto Sans (`fonts-noto-core` 20201225-2build1). No historical authority PNG, mask or tolerance
was changed. The `wave-4/` subdirectories under the three historical snapshot directories select
these thirteen expectations only.

- **Today desktop and phone, Upcoming, Nord board:** the labelled composer and Add task button
  move existing rows or lanes down. Phone Add moves into navigation; there is no second floating Add.
- **Navigation drawer, Quick Add template:** the drawer groups secondary views; the template popup
  remains open with the changed composer.
- **Dark task detail:** the underlying planner moves. The visible editor interior (x=510–943,
  y=97–827) is unchanged from the matched desktop render, including Markdown description padding.
- **Phone Calendar Month:** taller period controls precede the same grid, with the changed phone
  navigation below.
- **Desktop and phone Data:** backup and separate file check precede import/export; the layout no
  longer matches the old Export-first screen.
- **Desktop Inbox and Project List:** the same composer moves the visible task list down. The
  final change from `2097f0fa` removed only the main landmark focus outline; this pushed the
  combined difference above the old threshold. Their content interiors matched the prior product
  render pixel for pixel.
- **Desktop Stats:** compared with `2097f0fa`, only the main outline and the three sidebar review
  entries changed. The chart, figures and overdue nudge did not change. Matched desktop-base and
  prior-product captures independently passed all three Inbox, Project List and Stats controls.

The [product scenes](visual-scenes.md) passed all 17 capture journeys, including both distinct Week
themes, readable forced-color disclosure and focus, a toast above all five mobile navigation
targets, and an uncertain write with its original draft. The [18 fixed snapshots](../../../../tests/e2e/product-visual.spec.ts-snapshots/)
exclude the dated [production Today photograph](../../../../docs/images/today.png). The separate
[signed starter photograph](extensions-starter-panel.png) shows the real sidebar contribution
after explicit operator review and enable. It includes the normal transient nudge and is not a
pixel expectation.

The final capture used QA manifest `a0f2bd3cac0512e0ec0f35eca189c7e7c646c37e9d40c49d5870b61603b459cc`
and production manifest `a77733ef6e3fbe85848861ac4e30061b5b22d333f16af0120bbfe8195d283653`.
The optimized server SHA-256 was `18138ccec7154cf1d69a8f6b192fd0b5eea4b63752edd059e7114e38bf6203f8`.
The [SHA-256 manifest](visual-sha256.txt) covers all 31 pixel expectations and both photographs;
run `sha256sum -c goals/rust-rewrite/evidence/product-measurements/visual-sha256.txt` from the root.
The review-icon and focus retake changed ten product snapshots: the author guide, both backup
scenes, inline correction and recurrence/snooze changed in the sidebar; paused live updates
changed there and at the main outline; both phone Weeks, the nudge and the board changed at
the outline. Of the ten previous historical replacements, only the Nord board, both Today
views and Upcoming changed, all at the outline. No other product image was refreshed except
the production README photograph, taken with More views collapsed. A separate production
keyboard check verified arrival and skip-link focus on the undecorated main landmark and a
visible focus indicator on the next interactive control.
All 35 Phase 2–4 checks ran before promotion: 31 passed; phone Today, desktop Inbox, desktop
Project List and Stats exceeded the old limits. After the image review the focused comparator
run passed all 26 applicable journeys, including those four and the unchanged Phase 6 mobile
AI and Phase 7 desktop/mobile Extensions anchors. Its only skip was the dated README photograph,
already captured from production.
Earlier observations below describe previous candidates, not additional authorities.

## Build and authority

These observations are from optimized `junban-server` and the QA entry built from composed source
`dc2e8e5d3579d0b8a2a8fc097f0f692d31106c52` on Linux x86_64. The tracked contract generated before
compilation was committed in that revision. The composed branch subsequently received test-only
fixes. Provenance confirmed by the integration lead's build receipt; artifact fingerprints:

- Optimized server SHA-256: `9a1dcd1a709ccb2eecb8acce3daa451b2fc4c94cee743c65ea6a184eef11cc92`.
- QA Vite manifest SHA-256: `07e68638ed6b4cfa22fbd113e582279e31606e3897428f95ad3ad99787e2b443`.
- Production Vite manifest SHA-256: `edefd98ad95309eba41854cfc292808384d92095f44003f7e0baebb5999c5d28`.

The production release-graph check passed on these build artifacts: four JS files, 781,807 bytes in
its static main closure; 51 JS files, 3,859,003 bytes across both release entry roots with dynamic
imports. Those are release-graph check counts, not measured transfer or a matched delta.

The collector's static-inventory step on that same production manifest found 887,447 raw /
225,285 gzip bytes in the six-file main closure, and 53,226,619 raw / 19,944,712 gzip bytes in
51 dynamic-only files. A separate filename inventory found 54,825,513 raw / 20,712,751 gzip
bytes in 38 shipped voice artifacts. The two inventories overlap. Piper data and two separate
ORT Wasm binaries dominate optional disk size; this is not evidence of a browser downloading them.
`pnpm check:local-voice-assets` passed, independently checking the static voice boundary.

## Historical comparisons: inspected candidate differences

The unmodified historical comparators ran on the composed QA artifacts. These are direct
comparisons with retained PNGs, **not** a matched clean desktop-base capture. No approved reference,
mask, pixel threshold, or tolerance was changed.

- **Today desktop/mobile and Upcoming desktop:** 19,025 / 21,490 / 16,007 differing pixels. The
  labelled Task field and Add task control increase composer height and shift downstream rows. On
  the phone, the separate floating button is gone and Add is in the nav. Existing row titles and
  hierarchy are still recognizable. Adjacent Inbox desktop and Project List desktop passed their
  historical comparators as written, which does not imply byte-identical images.
- **Drawer, Nord board, Quick Add template:** 10,977 / 18,377 / 15,579 differing pixels. Drawer
  differences are concentrated in changed navigation and the darkened composer. The desktop board
  still has its lanes and cards; the composer above it moves their positions. Quick Add changes are
  concentrated in the modal composer and template shell.
- **Desktop task detail:** 20,757 differing pixels in both the editor and underlying planner.
  The backdrop moved down with the taller composer, but the description box starts at the same
  position and contains less top padding in the composed editor. The controls below it move up.
  That interior difference needs a matched clean-base run, not acceptance as shared chrome.
- **Calendar Month mobile:** 6,670 differing pixels. Beside expected phone-nav changes, the
  calendar grid moves down with the new 44-pixel mobile period controls. In four interior bands,
  the lead's check matched all 901 salient pixels after a 6-pixel vertical translation. Verify
  the header and bottom regions against the matched desktop base. Calendar Day, Calendar Week
  desktop, and the historical reminder/recurrence comparator passed as written.
- **Review and Settings journeys:** three historical review selectors matched both More and Today
  buttons; the desktop Settings locator looked for a button rather than the new link. These
  were journey failures before screenshot, not pixel deviations. The lead owns the corrected
  historical journeys and approval.

## Provisional production candidate: theme and forced colors

The corrected capture ran on `8786cd709e94ed1ccdd303e3de3033d649f31281`. The optimized server,
production manifest and QA manifest hashes were checked before the run.

- **320×640 forced colors:** Chromium reported black text, a white background, and a transparent
  tap highlight. Both actual PNGs show the readable disclosure label and native open marker.
  The keyboard PNG also shows a distinct focus outline. Unlike the prior touch capture, the
  disclosure is not obscured by a black rectangle.
- **390×844 Calendar Week:** the authenticated Light and Dark captures are distinct after the
  real application settings update (329,144 of 329,160 pixels differ under exact equality).
  The 720×450 reflow journey also confirmed that Nord was applied.
- **1440×900 production Today:** the five API-seeded Community garden tasks and the 1h 55m
  estimated workload are visible; no credentials, fixture overlay, or nudge appear. The original
  `today-desktop-light-readme.png` has SHA-256
  `38de602ac9e922705993a3297507179e08dca92e2a3ba1df019449bcef006251`. This is a candidate for the
  lead, not an approved README image or comparison authority.
- **Pristine Today and phone toast:** 15 of 17 provisional journeys passed on the first run.
  A fixture Settings write had made the empty profile non-pristine, and the toast geometry was
  read before the entrance motion finished. Both focused journeys passed on the same artifact
  hashes after fixing those fixtures. The five nav centers were hit-testable before waiting for
  settled geometry, and the final 390×844 PNG has a visible gap above navigation. The separate
  pristine capture shows the starter card above the composer, with no toast covering either.

## Signed starter production evidence

The author team's real Chromium operator-review journey rendered `Pending Task Preview` and
`No pending tasks.` after explicitly enabling the signed Rust starter in a disposable profile.
The 1440×900 capture `extensions-starter-panel-desktop-light.png` (SHA-256
`457bf6d408d7f48349a0c172d452125b28c397b98a24495a191959fe81cc190e`) was inspected. The panel is
readable in the sidebar; no credentials are visible. A transient nudge toast is also visible, so
retain it as functional visual evidence rather than a stable comparator.
