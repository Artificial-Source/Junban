# Today and Quick Capture: visual comparison

Each pair shows the existing React interface on the **left** and the Slint pilot on the **right**, at original pixel size. Open the PNGs at 100% to compare text, focus outlines and task rows. The pictures are inputs to the owner's design decision, not an assertion of visual parity.

| Screen        | Light                      | Dark                     | Client area per side |
| ------------- | -------------------------- | ------------------------ | -------------------- |
| Today         | [Light](today-light.png)   | [Dark](today-dark.png)   | 1200 × 800           |
| Quick Capture | [Light](capture-light.png) | [Dark](capture-dark.png) | 680 × 140            |

For both screens together, open the [light comparison](combined-light.png) or [dark comparison](combined-dark.png).

Both applications start from copies of the **same 240-task profile** (200 pending, 40 completed, 10 projects, 15 tags; seed 739; December 7, 2026). The initial database SHA-256 is `397dd7ec7d970a213d7716d89215e96082484c22e385cbdddea0a5cc31e1b006`. Screens were captured before performing any task edits. Each pair uses the default blue accent and comfortable density.

- **React Today** is the hosted release at `184e57d`, with production assets and a real local server. Chromium measured the rendered action color as `#1d4f9e` in light and `#89b8ff` in dark. The unmodified [light](react-today-light.png) and [dark](react-today-dark.png) screenshots include the real overdue notification.
- **React Quick Capture** cannot run standalone in a hosted browser: it needs Junban's desktop bridge. The [light](react-capture-light.png) and [dark](react-capture-dark.png) originals are from the real packaged desktop at that same revision, not a mock bridge or synthetic rendering. The private 1440 × 1000 desktop placed the client window at (380, 430).
- **Native** is the release executable built from the design-fix commit on `native-pilot-final`, SHA-256 `fcd7b8d32be1933a44f7ac6f04873643073358e820984b9a2786b36711b6463b`. The profile's due dates were moved forward one day so that, on the day of this capture (December 8, 2026), the Overdue section holds the same 24 tasks as the React reference; the dates shown on rows are therefore one day later than in the React plates. All launches used private Xvfb, D-Bus, accessibility bus and home directories. The user's desktop and data were not used. No image of a product was resized or retouched.
- **Design fixes since the first plates.** Disabled **Add task** keeps its label contrast; row and sidebar calendar icons are outlined at React's weight; Close, menu chevron and plus icons are thinner; the active **Today** item uses the accent colour, a 10% tint and React's 32px height and inset; the page title sits at React's height; **Overdue** has its warning triangle, count and weight; **Load more tasks** is a compact button at the end of the list; rows follow React's rhythm, hover area and date weight; each tag is its own chip with a colour dot, and projects show their colour. Each row's accessible description now states overdue state and priority. The completion ring, the faint overdue outline and appearance settings (accent, density, text size, system and Nord themes, typeface, date format) are not changed. [Native-only Today rows](native-today-rows-light.png) ([dark](native-today-rows-dark.png)) show the tag chips and project dots further down the list. The [structured observations](design-fixes-observations.json) from the AT-SPI and keyboard run on this executable list the row descriptions.
- **Launch sanity pair after the fixes.** One matched private-session launch each (installed desktop, then native, light 240-task profile, exclusive machine): the previous native executable (`7d4e007e…`) settled at 45.3 MB PSS with its first real task painted at 122 ms; this executable at 44.9 MB and 125 ms. A single pair is a regression check, not a gate result.

The pilot deliberately implements two screens. Today opens Quick Capture from **Add task**; it has no inline entry, planning toolbar, project switcher, or rescheduling controls. Rows expose edit and completion actions rather than the full React task detail panel. The menus shown in the pilot are actionable; missing product areas aren't drawn as pretend controls.

**Contrast caveat.** In the React reference, the enabled Add task text has 7.88:1 contrast in light and 9.77:1 in dark. The unselected overdue checkbox's outline is much fainter: 1.56:1 (`#cfcfd0` on `#ffffff`) and 1.61:1 (`#353535` on `#0a0a0a`). The pilot uses the same 30%-opacity outline at rest, with a separate keyboard focus ring. A pass for named controls and keyboard operation is not a claim of WCAG contrast conformance. The owner could approve a more discernible outline in both interfaces (at least [3:1 non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) if it is the sole identifying cue).

## What the private checks established

| Check                 | Result                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controls and actions  | No unnamed focusable/actionable nodes in ten AT-SPI snapshots covering Today, Capture, open menu, About and editing. Keyboard alone and separate AT-SPI `Action`/`EditableText` calls added, edited, completed and undid tasks. CLI and hosted API returned identical complete documents for both created tasks.                                                                         |
| Hidden capture        | Before opening, after Escape, after a window-manager close, and after an acknowledged add, the hidden input and actions were unavailable. An unsent draft reopened intact with usable text focus. Slint may leave an empty, inactive frame on the bus.                                                                                                                                   |
| Concurrent title edit | After another client changed the title and a new capture refreshed the list, Save did not overwrite the newer stored title or discard the unsaved draft. Keyboard focus returned to a visible Add task control on Cancel at both 1200px and 620px.                                                                                                                                       |
| Text input            | Private IBus Cangjie showed the [composition candidate](ime-preedit.png). Space [committed 日](ime-committed.png) without submitting; a separate Enter submitted the task. Keyboard editing changed `Proof שלום` to `Proof שלם`, confirmed by the owner API. The pilot adds no motion to these transitions; keyboard row focus scrolls into view instantly.                              |
| Display scale         | At 1×, Today was 1200×800 and Capture 680×140 at (380, 430). At 2×, Today was 2400×1600 and Capture 1360×280 at (760, 860), using actual 192-DPI X11 settings. The [native field accepted typing](native-capture-2x.png) at the same physical dimensions as the [packaged React field](react-capture-2x.png). The 1200px Today list measured 896px wide instead of 300px before the fix. |

The [structured observations](observations.json) include roles, names, actions, readbacks, display bounds and image digests. These are Linux automation results, not a screen-reader user study or approval for release.

## Repeating the interaction regressions

On a Linux test machine with Xvfb, Openbox, `xdotool`, `xrdb`, Python GI/AT-SPI and the matching release binaries, run this from the checkout:

```sh
scripts/desktop-qa/x11-session.sh /usr/bin/python3 \
  goals/rust-rewrite/evidence/native-pilot/ui/check-edit.py \
  /absolute/path/to/junban-native /absolute/path/to/junban
```

This uses disposable profiles. It checks that the list actually uses the wide window, then resizes to 620px. A CLI edit races an open native draft; a separate capture refreshes the displayed model before Save. Both the stored title and the unsaved draft must survive. Cancel must return keyboard focus to the visible Add task button. Fresh capture windows at two platform scales must center correctly, accept keyboard input and double **both** physical dimensions, not just the text size or the window height.

For a **real screen-reader listen**, use a disposable profile. From Today, activate Add task, enter a title, and submit it. Confirm that “Task” has focus as soon as Quick Capture opens and that the hidden entry is no longer offered after Escape. Back in Today, navigate by task title, toggle completion, Undo, edit a title and save. Check that the spoken action and task name stay together, that the confirmation is heard, and that focus returns to a visible control. Listening with real Orca, NVDA and VoiceOver and judging the visuals remain separate owner checks.
