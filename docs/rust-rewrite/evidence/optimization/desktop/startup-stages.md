# Installed Linux desktop startup, per stage

**None of four proposed startup changes measurably shortens startup, so none ships.** The desktop harness now stamps each stage when it happens, which made the question answerable: the earlier "+73 ms cold, +130 ms warm" for the combined change did not reproduce (now −16 ms cold and +25 ms warm, both within the noise), though the combined change does hold about 12 MB more process-tree PSS at the first task row.

## What the old stamps could not resolve

Before this change `scripts/desktop-qa/linux.py` polled all three stages in one loop. The loop slept 50 ms between rounds, but each round also spawned `xdotool` to find the window and then walked the whole accessibility tree for the task row. While the page was loading that walk is slow: the first walk that finds the row began about 0.55 s after spawn and returned about 2.1 s later. So `owner_record` and `frame_mapped` were only visible at the next round boundary (stamps clustered at 117 ms and 224 ms, a 107 ms period) and `first_row` was late by up to one walk (the announcing event arrived about 30 ms earlier). The walk also made the application answer tree queries while it was starting.

| Stage          | Now stamped by                                                                                             | Checked against                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `owner_record` | native read of `runtime.json` every 2 ms                                                                   | file mtime: stamp 3–5 ms later (mtime itself is rounded down to a jiffy) |
| `frame_mapped` | native X11 client-list query every 2 ms                                                                    | independent `xdotool` poll: stamp 3–6 ms earlier in 4 of 4 launches      |
| `first_row`    | the AT-SPI `children-changed` / `showing` event that announces the control, after checking that exact node | a full-tree walk in the same launch: event 30 ms earlier in 5 of 5       |

A walk of the accessibility tree remains only as a backstop after eight seconds; it fired in none of the 400 measured launches. Owner-record stamps now sit at 113–118 ms in the quiet batches instead of two clusters 107 ms apart.

## Method

Base is `5de9edf7`. Each variant is the base plus exactly one change, built from the same sources; the three frontend variants swap only `dist/` in a repacked deb (an unmodified rebuild of `dist/` is byte-identical to the base's, apart from `.vite/manifest.json` key paths), and the shell variant is a full `pnpm desktop build --bundles deb`. All runs are `linux.py calibrate` in a private Xvfb + Openbox session under `JUNBAN_HEAVY_EXCLUSIVE=1`, one launch of each arm per adjacent pair, order flipped every pair, light persona (one seeded task), cold profile then warm relaunch of the same profile. The A/A control runs the same build as both arms. Intervals are 95% bootstrap intervals of the paired median.

Paired difference, variant − base, median [95% interval], ms for stages and MB for PSS at the first task row:

| Change (10 pairs unless noted)             |     cold frame |  cold first row |    warm frame | warm first row |              cold MB |             warm MB |
| ------------------------------------------ | -------------: | --------------: | ------------: | -------------: | -------------------: | ------------------: |
| A/A control, same build (30 pairs)         |   −8 [−37, −5] | −59 [−131, +19] | +4 [−17, +32] | +13 [−16, +54] |    −0.5 [−1.4, +0.4] |   −0.1 [−0.5, +0.4] |
| 3a direct IPC invoke                       |  +3 [−39, +25] |   +14 [−9, +34] | −6 [−28, +29] |  +13 [−9, +61] |    +4.9 [−4.5, +7.9] |  +7.5 [+2.4, +10.4] |
| 3b bootstrap at module scope               |  −2 [−45, +25] |   −4 [−35, +22] | +1 [−45, +48] | +32 [−15, +43] |    +2.1 [−0.5, +9.4] | +11.7 [+4.8, +13.1] |
| 5 memoised `Intl` formatters               |  +1 [−24, +44] |  +17 [−23, +29] |  +6 [−6, +32] |   +5 [−2, +36] |    −0.8 [−2.1, +1.2] |   +1.2 [+0.5, +3.7] |
| 6 asynchronous tray D-Bus query (30 pairs) |   −3 [−22, +7] |   +1 [−16, +23] | −10 [−41, +1] |  −11 [−53, −0] |    +2.4 [−0.0, +3.4] |   +2.5 [+1.1, +3.4] |
| All four together (10 pairs)               | −38 [−56, −11] |  −16 [−35, +15] | −2 [−36, +33] | +25 [−19, +63] | +12.0 [+10.0, +13.3] | +11.4 [−0.0, +13.9] |

## Reading it

- **The noise is larger than any effect.** The same build against itself produced an interval for cold frame that excludes zero and a cold first-row difference of −59 ms. A difference has to clear that, and none does. In the quiet batches, cold spawn → first task is 2.4 s and warm is 1.0 s on every arm; the owner record is 115 ms and the frame 0.3–0.4 s whatever the change.
- **3a and 3b** save nothing on time and leave 5–12 MB more process-tree PSS at the first task row in roughly half the launches (a larger web-process heap at that instant; settled memory after ten seconds is equal, 303–305 MB). They are dropped.
- **5** is neutral. It stays a valid cleanup for long lists but is not a startup change.
- **6** is the only one that leans the right way (warm first row −11 ms, 21 of 30 pairs faster). Its interval touches zero, the control shows the harness produces intervals like that by chance, and it adds 2.5 MB at the first row and a race (a hidden launch decides on an assumed tray). Not shipped. Its worst case (a 500 ms wait for a missing tray watcher) needs a session without a watcher and was not measured.
- The combined build's cold frame gain (−38 ms, 9 of 10 pairs faster) is not reproduced by the shell change alone and is not trusted.

The second batch of the shell comparison (20 of the 30 pairs) ran in a noisier session (a few launches 0.5–2.5 s late; median PSS at the first row 270 MB rather than 297 MB), which is why the control is pooled the same way.

## Records

Raw per-launch reports and the harness inputs are in `$HOME/.cache/junban-overnight/StartupMeasure/` (`results/`, `summarize.py`, `table.py`, `variants.sh`), outside the repository. The seat gate and the memory gates are unchanged.
