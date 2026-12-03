# Product visual review scenes

The scene driver is [`tests/e2e/product-visual.spec.ts`](../../../../tests/e2e/product-visual.spec.ts).
It uses the existing QA entry and disposable optimized server. The seed goes through the public
HTTP API: one board project, an empty default lane, an adjacent section with one long-title calendar
task, one monthly task anchored on January 31 with a reminder, and one Inbox task. The first-run
scene has its own empty profile. The QA draw clock, timezone, locale, viewport, theme and pixel
ratio are fixed; Today caption dates are normalized only after the server returns the empty
task list. Theme and nudge settings go through the same API as the Settings UI. External requests
are blocked. Screenshots wait for the real UI checkpoint and fonts, hide the caret and disable
animations. Record actual browser and font versions with the captures.

- `connection-desktop-light`, `connection-expanded-desktop-light`: logo and centered shell retained;
  plain-language prompt, native disclosure, three steps and placeholder only.
- `pristine-today-desktop-light`: small first-run card above the inline input, with suggestions that
  fill but do not submit.
- `today-desktop-light-readme`: separate **production** entry and disposable profile; five real
  Community garden tasks seeded for the owner's actual civil date, with priorities and workload.
  Collapse More views with its real disclosure before the photo. No response rewrite, fixture
  overlay or nudge. Capture-only because the date is intentional.
- `live-updates-paused-desktop-light`: one status banner above the planner; last Inbox rows still
  visible under a transport fault.
- `save-unconfirmed-mobile-dark`: local uncertain-save feedback; draft retained; all five
  navigation targets visible. No simulated receipt.
- `nudge-above-navigation-mobile-dark`: a real empty-day nudge above the navigation's full
  bounds. The scene checks that the toast can be dismissed.
- `more-views-mobile-dark`: expanded More in drawer, with projects and Calendar reachable.
- `backup-checked-desktop-light`, `backup-restore-cancel-desktop-light`: Backup section first,
  successful check of the real downloaded file, and separate Cancel-focused restore confirmation.
- `recurrence-snooze-desktop-light`: actual projected monthly dates, named snooze actions and one
  device-timezone caption.
- `inline-today-correction-desktop-light`, `quick-add-correction-mobile-dark`: the same preview
  after a correction; no task added by the correction.
- `calendar-week-mobile-light`, `calendar-week-mobile-dark`: readable selected lane with a neighbor
  peeking, and the same region moves by touch.
- `project-board-peek-mobile-dark`: empty legal move target and edge of the next populated column;
  touch reveals the next task.
- `extensions-author-guide-desktop-light`: plain guide link, without making an AI call or trusting
  or enabling a plugin.
- `connection-expanded-mobile-forced-colors`, `inline-today-correction-nord-reflow`: reachable 320px
  instructions in forced colors and Nord reflow at half the desktop CSS dimensions. Review both the
  private immediate-touch diagnostic and the keyboard checkpoint for legible disclosure text.
  The reflow scene is not a native zoom test.

Capture to a private directory on the composed revision; never run `--update-snapshots` against
historical tests. The following command creates candidates, not approved expectations:

```bash
CAPTURE_PRODUCT_VISUAL=1 pnpm exec playwright test --project=visual-product --output "$review_dir/product"
```

Run without `CAPTURE_PRODUCT_VISUAL` to compare the reviewed product snapshots. In addition to these
scenes, collect the real signed starter's visible panel from the author acceptance journey. The kit's
disposable profile and permissions are not part of the no-plugin visual seed.

```bash
JUNBAN_AUTHOR_PLUGIN_DIR="$signed_starter_dir" JUNBAN_AUTHOR_VISUAL_DIR="$review_dir" \
  pnpm exec playwright test tests/e2e/product-plugin-author.spec.ts \
  --project=functional -g 'operator review'
```

`extensions-starter-panel-desktop-light.png` comes from the production author acceptance once the
real guest renders. Run these checks through the shared build wrapper where applicable.

## Historical comparison triage

Run the affected and adjacent scenes from each named project on the composed QA build. Inspect the
actual/diff images and the matched clean-base rendering before attributing a mismatch to the current
UI. The expected regions below are not an approval for any particular pixel delta.

- `visual-phase-2`: Today/Inbox/Upcoming composer, mobile drawer and modal Quick Add. Compare Nord
  desktop board and terminal history; only changes to shared chrome are intended there.
- `visual-phase-3`: task detail recurrence/reminder and daily/weekly review navigation. Compare
  desktop Week, mobile Month and desktop Day for changes beyond shared chrome.
- `visual-phase-4`: Data, Keyboard and phone Settings. Compare desktop Essentials, Templates
  and Diagnostics.
- `visual-phase-6`: AI mobile navigation if the scene shows shared chrome. Compare standalone voice
  and AI settings, with no intentional product-specific changes.
- `visual-phase-7`: Extensions main and mobile detail for the guide link by Browse. Compare
  permission review and registry loading/error; their content should not change.

Visual reference spot check: the historical mobile Today image has a separate floating Add button;
the historical mobile AI image has AI in the center nav. The historical Data desktop image places
Backup below Export. The historical reminder/recurrence task detail shows the rule label and the
reminder time, not projected dates or snooze choices. The historical Extensions image keeps the
policy card, search and built-in grid visible. These are readings of existing PNGs, not new captures
or a comparison verdict.

Leave independent historical PNGs and manifests immutable. Approve a new targeted comparator only
for a named intended change after inspection; retain the previous authority and do not mask or relax
unexpected pixels. Neither the QA screenshot driver nor the comparison substitutes for production
behavior journeys or physical keyboard/touch/zoom testing.

## Source detector preflight

The Impeccable changed-TSX scan on the composed UI returned four warnings (exit 2, design feedback,
not a browser-test failure). Each flagged style was already present at `3b4e1d2`:

- `ai-color-palette`, `src/ui/plugins/components/PluginCard.tsx:64,69`: violet and indigo preset
  gradients. A future restyling could use an incumbent solid accent instead.
- `side-tab`, `src/ui/views/calendar/CalendarTaskCard.tsx:94`: existing 2px/3px side borders. A
  future redesign could use a subtler accent; preserve project identification if changed.

No restyling is proposed by the evidence package. The source scan does not establish rendered
contrast, focus, or touch behavior.
