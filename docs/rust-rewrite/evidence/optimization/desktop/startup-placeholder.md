# Themed window while Junban starts

**Owner approval needed: this is a visible change.** The desktop window now opens in the saved theme's colour, and a static sidebar-and-list placeholder stands in for the workspace from the first paint until the real UI replaces it. On the installed Linux build the first themed pixel comes about 130 ms earlier (about 2.2 s earlier for a dark-theme first launch), the placeholder shows at about 0.5 s instead of the real sidebar at 2.5 s (cold) or 1.0 s (warm), and the first task row, memory and every earlier stage are unchanged.

## What changed

- **Native backdrop.** The shell reads the saved theme from SQLite right after the owner starts, and gives the window the page's own backdrop colour (`--color-surface-secondary`) before it is shown. A Rust test reads the three theme stylesheets so the colours cannot drift. `System` follows the window's GTK/OS theme.
- **Static placeholder.** `index.html` holds a sidebar and a Today-shaped list built from the theme's own tokens. It sits below the 2 rem window controls, so the title bar stays live and draggable. It is shown only in the desktop window (`public/boot.js` reveals it) and never in a browser.
- **Theme before JS.** The shell injects the saved theme as `window.__JUNBAN_THEME__`. `public/boot.js` writes it to the theme hint the app already reads (`junban-theme`) and sets the `dark`/`nord` class, so the placeholder, the app's first render and the loaded workspace use one theme. This also fixes the white-then-dark flash of a dark user's first launch on an empty WebKit cache. A test keeps `boot.js` identical to `applyThemeClass`.
- **Hand-over.** The workspace removes the placeholder in the layout effect of its first commit (one frame), or as soon as the connection or settings fail, so an error and its Retry button are never hidden.

Hosted browsers, Quick Capture's page and every other behaviour are untouched. The only added request is the small `/boot.js`.

## Measurement

Installed debs built from `62adf80f` (main) and `cec6cd0b` (this change) with `pnpm desktop build --bundles deb -- --locked`, installed with `install-prefix.sh`. Private Xvfb 1440×1000 + Openbox (Ubuntu 26.04.1, WebKitGTK 2.52.6), 12 alternating pairs (order flipped each pair) per theme, `JUNBAN_HEAVY_EXCLUSIVE=1`, one seeded task, cold profile then warm relaunch, as in #75's `startup-stages.md`. Intervals are 95% bootstrap intervals of the median; Δ is this change − main, paired.

The harness gained two stamps, **themed pixel** (the sidebar column holds the theme's backdrop colour) and **placeholder or sidebar visible** (that, and the main area in its own surface colour), read from the X server every 5 ms, plus a match for a task row that arrives inside a larger accessibility subtree. The patch is [`startup-placeholder/pixel-probe.patch`](startup-placeholder/pixel-probe.patch); it applies on top of #75's harness.

Light theme, ms (MB for memory):

| Stage                            | Main median [95%]    | This change median [95%] | Paired Δ median [95%]     | Faster |
| -------------------------------- | -------------------- | ------------------------ | ------------------------- | -----: |
| Cold: window mapped              | 325 [290, 331]       | 334 [327, 343]           | +13 [−37, +50]            |   5/12 |
| **Cold: first themed pixel**     | 468 [433, 477]       | 334 [328, 343]           | **−134 [−179, −91]**      |  12/12 |
| **Cold: placeholder or sidebar** | 2,484 [2,444, 2,568] | 496 [479, 1,500]         | **−1,940 [−2,026, −972]** |  11/12 |
| Cold: first task row             | 2,511 [2,471, 2,596] | 2,525 [2,499, 2,633]     | +45 [−28, +63]            |   5/12 |
| Warm: window mapped              | 375 [333, 388]       | 373 [335, 401]           | +15 [−9, +28]             |   3/12 |
| **Warm: first themed pixel**     | 530 [479, 539]       | 373 [336, 401]           | **−132 [−173, −119]**     |  12/12 |
| **Warm: placeholder or sidebar** | 1,040 [998, 1,065]   | 531 [486, 599]           | **−496 [−552, −417]**     |  11/12 |
| Warm: first task row             | 1,067 [1,025, 1,091] | 1,068 [1,031, 1,091]     | +7 [−36, +39]             |   4/12 |
| Memory at first row, cold, MB    | 288.5 [287.5, 289.6] | 284.2 [283.3, 285.1]     | −4.7 [−5.5, −1.2]         |  10/12 |
| Memory at first row, warm, MB    | 287.4 [285.6, 292.5] | 284.3 [282.4, 285.1]     | −3.3 [−7.8, −0.2]         |   9/12 |
| Settled memory (10 s), MB        | 293.3 [292.7, 293.9] | 290.1 [289.4, 290.8]     | −3.2 [−4.3, +1.1]         |   8/12 |

Dark theme saved in the profile:

| Stage                            | Main median [95%]    | This change median [95%] | Paired Δ median [95%]       | Faster |
| -------------------------------- | -------------------- | ------------------------ | --------------------------- | -----: |
| Cold: window mapped              | 292 [282, 338]       | 332 [293, 338]           | +3 [−14, +49]               |   4/12 |
| **Cold: first themed pixel**     | 2,484 [2,439, 2,522] | 332 [293, 338]           | **−2,164 [−2,221, −2,098]** |  12/12 |
| **Cold: placeholder or sidebar** | 2,484 [2,439, 2,522] | 476 [454, 495]           | **−2,015 [−2,059, −1,936]** |  12/12 |
| Cold: first task row             | 2,513 [2,467, 2,549] | 2,515 [2,496, 2,532]     | −3 [−64, +68]               |   6/12 |
| Warm: window mapped              | 386 [341, 397]       | 387 [358, 394]           | −5 [−13, +29]               |   8/12 |
| **Warm: first themed pixel**     | 1,049 [1,005, 1,070] | 387 [359, 394]           | **−668 [−679, −636]**       |  12/12 |
| **Warm: placeholder or sidebar** | 1,049 [1,005, 1,070] | 529 [502, 543]           | **−526 [−538, −487]**       |  12/12 |
| Warm: first task row             | 1,078 [1,029, 1,100] | 1,081 [1,048, 1,090]     | −1 [−20, +27]               |   6/12 |
| Memory at first row, cold, MB    | 290.4 [289.4, 293.1] | 285.1 [283.5, 286.8]     | −6.6 [−8.5, −3.6]           |  11/12 |
| Memory at first row, warm, MB    | 290.8 [285.6, 292.7] | 287.3 [284.6, 289.0]     | −3.1 [−8.4, +0.3]           |   9/12 |
| Settled memory (10 s), MB        | 292.9 [292.2, 293.3] | 289.5 [286.9, 290.3]     | −3.5 [−4.0, −2.0]           |  11/12 |

Owner record (about 116 ms) is identical on both arms. On main the first themed pixel of a dark user's cold launch is the loaded workspace itself, because the first-ever launch has no saved theme hint: the page first paints in the system theme.

Reading it:

- **Nothing earlier or later moves.** Window mapped and first task row stay inside the noise (the same build against itself moves by tens of ms, see #75's `startup-stages.md`). The placeholder does not make the task appear sooner; it changes what is on screen while the workspace loads.
- **Memory is not higher.** The few MB lower is within what these runs show between builds; it is not claimed as a saving.
- **Three of twelve light-theme cold launches** logged the placeholder only when the real sidebar appeared (the 1,500 ms upper bound and `11/12`). In 112 further cold launches captured frame by frame (10, 30, 60 and 12 harness runs) the placeholder was on screen about 0.5 s after launch every time, except two launches that were slow throughout (in the one that was captured, the window itself mapped at 1.4 s and the placeholder followed at once). The cause was not established; it fails soft, since those launches look like main with the themed backdrop. [INFERENCE: a paint timing the probe sampled around.]

## Frames

2× captures (private Xvfb 2880×2000, `GDK_SCALE=2`, windows 2400×1600 device pixels), every distinct frame of the main window from launch. Top row main, bottom row this change; the first frame is the X window before GTK's first paint, which no compositor would show.

Light, warm relaunch (the daily case):
![](startup-placeholder/launch-light-warm.png)

Dark, warm relaunch: main flashes white (frame 2) before the dark app; this change goes backdrop → placeholder → app.
![](startup-placeholder/launch-dark-warm.png)

First-ever launches: [light](startup-placeholder/launch-light-cold.png), [dark](startup-placeholder/launch-dark-cold.png). Full-size warm frames are in [`startup-placeholder/frames`](startup-placeholder/frames). The banner about plugins in the loaded frames is the prefix-install harness, present on both arms.

## Not verified

macOS and Windows builds (the same code path, never run); a real compositor and GPU session; `System` theme on a dark desktop (the native colour follows GTK's setting, the page follows `prefers-color-scheme`, and WebKit may differ); reopening a window after the theme was changed in the same session reads the saved theme again, but a window reloaded after a restore keeps the theme it was created with.
