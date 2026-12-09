# Plugin surfaces in the native app: spike

Question: can a sandboxed plugin's declared UI surface be drawn by the native (Slint) app, with the
same limits as the web app and accessible names?

**Verdict: faithful, with the limits listed below.** All three reference surfaces (the Pomodoro
timer view and status item, plus a purpose-built gallery that uses every one of the 17 content
kinds) draw like the React ones in light and dark, at desktop and phone width. Buttons, inputs,
selects and toggles reach the plugin through the same server calls as the web and produce
byte-identical submitted values.

Nothing here ships. The preview is a separate binary behind the `plugin-surface-preview` feature of
`crates/junban-native`, so the pilot binary, its gates and its CI build are untouched.

## What was built

- `crates/junban-native/src/bin/plugin-surface-preview/surface.rs`: the toolkit-free model. It
  validates a surface with the same bounds and messages as `src/ui/plugins/parsers.ts` (depth 8,
  256 nodes, 2048 UTF-16 units per text, 32 KiB per surface, 32 options, 64 task ids, gap 64,
  progress range, control characters, duplicate ids, parent order), flattens the node list into
  rows with their children, holds what a person typed, and builds the exact values a button
  submits (field order, duplicate ids, select values must equal an option).
- `crates/junban-native/ui/plugin-surface.slint`: one `PluginSurface` component for all 17 kinds.
- `crates/junban-native/ui/plugin-surface-preview.slint`: the window, framed like the web's plugin
  view host and status bar.
- `crates/junban-native/src/bin/plugin-surface-preview/main.rs`: opens one plugin view and that
  plugin's status item through the server's `/api/v1/plugins/contributions`,
  `.../surfaces/{id}/render` and `.../actions/{id}` calls, with the same fence
  (package generation, activation epoch, host session) and retry on `plugin_busy`. After every
  action all of that plugin's surfaces draw again, as in the web.
- `gallery/`: a small signed guest plugin (Rust, wasm32-wasip2) used only for evidence. Its `kinds`
  surface shows every content kind and an eight-deep chain; its `form` surface has a text input, a
  number input, a select, a toggle and five toned buttons, and echoes what the guest received.

### Depth strategy

Slint components cannot contain themselves. The contract caps depth at 8 (root counts as 1), so the
view has exactly eight level components, `PluginSurface` and `Level2` to `Level8`, each rendering
its node and handing children to the next level. `Level8` renders leaves only. The unit test
`the_deepest_allowed_surface_is_accepted_and_one_deeper_is_refused` pins the model's bound to
`DEPTH_MAX`, and the gallery's "Eight levels deep" badge sits at depth 8 in the screenshots.

Alternatives rejected: flat indented rows (loses side-by-side layout) and a hand-written flex engine
in Rust (would reimplement what the toolkit already has).

### Layout

React stacks are flex columns and rows are wrapping flex rows. A stack is a vertical layout. A row
is Slint's wrapping `FlexboxLayout`, but its own preferred width aims for a square block, where a
browser row is as wide as its items side by side until the container is narrower. Each outermost row
therefore also holds a hidden unwrapped copy of its items and states that width and the wrapped
height on a rectangle around it. A row inside another row uses the toolkit's plain wrapping box
instead, because measuring a copy of itself inside the outer row's own measurement is a binding loop
(found with a nested row-in-stack-in-row surface; the plain box renders it correctly).

## Screenshots (device scale factor 2)

`screens/compare-{timer,form,kinds}-{light,dark}-{desktop,phone}.png`: the React render in Chrome on
the left, the native window on the right. Desktop is 1280x800 and phone is 390x844 CSS pixels,
captured at scale factor 2 in a private Xvfb. Desktop native windows are sized to the web host box.
The web side of the Pomodoro screenshots includes the status bar with the same item that the native
window shows.

## Same limits as the web

- The native preview never talks to a plugin directly. Everything goes through the server, so
  permissions, grants, the activation fence, one-call-at-a-time `plugin_busy`, action rejection and
  idempotency keys are the server's, the same as for the browser.
- A disabled plugin contributes nothing. With Pomodoro disabled, the native window and the web
  `/ext/pomodoro/timer` route both show "This plugin view is unavailable." (`limits.json`).
- Surfaces outside the contract are refused with the web's reasons (unit tests in `surface.rs`), and
  the window shows "Invalid plugin surface." with the reason on stderr.
- Pomodoro's actions reject non-empty values; the native buttons submit none, exactly as the web.

## Interactions through the existing call path (`interactions.json`)

Driven with AT-SPI and xdotool in a private X session against a release `junban-server`, and the
same edits with Chrome:

| Step | Native | Web |
|---|---|---|
| Start Pomodoro through the AT-SPI default action | timer runs (server state) | n/a |
| Pause with keyboard focus plus Space | timer paused | n/a |
| Title typed, Minutes typed `7.9` then Up, Priority set to High, Remind me toggled, Save | `title = "Native value"`, `minutes = 8`, `priority = high`, `remind-me = true` | the same with `Web value` |

The guest echoed the received values in both cases, so both shells deliver identical typed values
(a number field steps from the whole number it holds, like Chrome's).

## Accessible names (AT-SPI)

Every control has a name and a role: buttons (`Start`, `Pause`, ...), `entry` (`Title`), `spin button`
with value range (`Minutes`), `combo box` with its value (`Priority`), `check box` with checked state
(`Remind me`), `progress bar` with value and range and a name (`Interval progress`, or `Progress`
when unlabelled, as the web), `list box` with `list item` rows for task lists. Full trees are in
`interactions.json` (`tree-timer`, `tree-form`, `tree-kinds`).

## Limits

- Slint has no heading, status or alert roles. Headings read as plain labels; the empty state is a
  polite live region and the error state an assertive one instead of `role=status`/`role=alert`.
- A visual label that sits beside a control (and the bullet and id texts in a task list) is hidden
  with `accessible-role: none`, but Slint still exposes it as an `unknown` node with the same
  name, so a screen reader can read a name twice.
- No `tabular-nums`; line height is approximated with a factor. The select popup and number field are
  custom drawn, not Chrome's.
- The preview redraws after its own actions and on Retry. It does not subscribe to
  `/api/v1/plugins/contributions/events` as the web does, so a surface changed by something else
  (for example the Pomodoro timer ticking) does not update by itself. This is not a toolkit limit.
- The status slot shows only the first status item of the same plugin, not every plugin's items.
- Hidden measuring copies of a row's items double the widgets of an outermost row. Nested rows do not
  multiply this. Not measured; a surface is at most 256 nodes.
- Not checked: Orca, NVDA, VoiceOver, IME in plugin inputs, Windows and macOS.

## Reproducing

`harness/harness.py` (run inside `harness/private-x.sh`, which starts a private Xvfb, D-Bus and
AT-SPI session) installs Pomodoro from the registry and the signed gallery (`harness/gallery.sh`
builds and signs it with a throwaway key), starts a release server on a fresh profile, and takes the
screenshots (`capture`), runs the interactions (`interact`) and the disabled-plugin check
(`limits`). The scratch paths at the top of the scripts are the ones used on the build machine.
