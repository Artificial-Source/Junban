# Richer accent colours: before and after

**Status: proposal awaiting owner approval.** Accent colours are part of the approved look, so this ships only once approved.

## What changes

Every accent-derived colour (button fill, link text, focus ring and their hover shades) is `oklch(from var(--color-accent) L C h)`. Until now `C` was a fixed low number (0.14 in light, 0.12 in dark, 0.08 to 0.10 in Nord), so every swatch rendered dull. A grey swatch even rendered pink, because the fixed chroma was applied to a hue that does not exist.

- **Light and dark:** `C` becomes the accent's own chroma (`c` in CSS relative colour syntax). Lightness `L` stays fixed per token, so contrast stays predictable. A vivid swatch now stays vivid, a muted swatch stays muted, and grey stays grey.
- **Nord:** keeps a ceiling, `min(c, <old value>)`. The Nord lightness levels are so high that sRGB clipping of a vivid accent drops text contrast to 3.2:1 on the Nord surfaces (modelled over a 17-step grid of every sRGB colour). With the ceiling, Nord looks as before except that muted and grey accents follow their own chroma.
- **Nord link lightness:** `--color-accent-foreground` goes from L 0.84 to 0.86. Before this change the pink swatches measured 4.36:1 for link text on the 15% accent tint, which is under the 4.5:1 minimum. This is the only lightness that changed.
- No font, layout or component change. The screenshots below use the system font (Noto Sans) so they are unaffected by the Outfit font work.

## Gamut clamp: what the CSS does and does not do

The brief asked for chroma clamped to stay inside sRGB for the hue and lightness. CSS cannot express that: the largest in-gamut chroma depends on both hue and lightness in a non-smooth way (for example 0.30 at blue-violet but 0.07 at cyan, at L 0.44), and relative colour syntax has no lookup. Custom accents can be any hex, so per-preset constants would not cover them either.

What actually happens, measured in headless Chromium 159 (Playwright 1.65.2): an out-of-sRGB value is **clipped per channel** by the browser, not chroma-reduced. That keeps the result inside sRGB but can shift hue and lightness (for example `#fad000` in light renders as a brown-orange, hue 94 → 74, which is also what the fixed chroma did before). Firefox's style engine has a gamut-mapping implementation (`servo/components/style/color/gamut`); Safari on a wide-gamut screen may show out-of-sRGB colours. I did not run Firefox or Safari, so I modelled chroma reduction in Python instead.

Because clipping changes luminance, contrast is **measured on the painted pixels**, not assumed from `L`. The same pairs are checked in both models over a 4,913-colour sRGB grid (17 steps per channel, covering the pure primaries and secondaries):

| Theme | Tightest text pair, Chromium clipping | Tightest text pair, chroma reduction |
| ----- | ------------------------------------- | ------------------------------------ |
| Light | 4.97                                  | 5.79                                 |
| Dark  | 5.23                                  | 7.01                                 |
| Nord  | 4.56                                  | 4.72                                 |

In every case the tightest pair is link text on the 15% accent tint over the secondary surface.

## Contrast method

Rendered in headless Chromium from the built CSS, with `--color-accent` set the way the app sets it, in each theme class. Each token is painted into a swatch and the pixel is read back. Ratios use the WCAG 2.x relative-luminance formula. Text pairs need 4.5:1 and non-text pairs need 3:1.

Pairs checked for each accent and theme:

- label on the button fill, on the hovered button fill, and on `--color-accent-hover`;
- link text and hovered link text on the page, secondary and tertiary surfaces;
- link text on the 15% accent tint over the secondary surface (the badge style);
- focus ring and button fill against the page and secondary surfaces.

Accents: the 20 swatches in Settings, plus two custom ones (`#ff00cc`, `#00c8a0`). The Playwright test `accent text, fills and focus rings keep their contrast for every swatch and for custom accents` repeats this in CI for the swatches and also `#ff0000`, `#00ff00` and `#0000ff`.

### Worst text contrast per accent (before → after, minimum over all text pairs, needs 4.5:1)

| Accent             | Light       | Dark        | Nord        |
| ------------------ | ----------- | ----------- | ----------- |
| `#b8255f`          | 6.53 → 6.20 | 7.15 → 6.35 | 4.38 → 4.60 |
| `#db4035`          | 6.50 → 5.98 | 7.13 → 6.16 | 4.38 → 4.58 |
| `#ff9933`          | 6.29 → 6.33 | 7.32 → 7.02 | 4.50 → 4.78 |
| `#fad000`          | 6.16 → 6.13 | 7.44 → 7.51 | 4.59 → 4.87 |
| `#afb83b`          | 6.00 → 6.00 | 7.54 → 7.56 | 4.61 → 4.93 |
| `#7ecc49`          | 5.88 → 5.76 | 7.65 → 7.82 | 4.68 → 4.97 |
| `#299438`          | 5.77 → 5.63 | 7.69 → 7.85 | 4.66 → 4.99 |
| `#6accbc`          | 5.30 → 5.71 | 7.83 → 7.69 | 4.70 → 5.01 |
| `#158fad`          | 5.46 → 5.70 | 7.67 → 7.67 | 4.66 → 4.98 |
| `#14aaf5`          | 5.78 → 5.75 | 7.54 → 7.46 | 4.58 → 4.83 |
| `#3b82f6`          | 6.24 → 6.30 | 7.36 → 6.98 | 4.48 → 4.74 |
| `#4073ff`          | 6.32 → 6.49 | 7.28 → 6.70 | 4.47 → 4.72 |
| `#884dff`          | 6.56 → 6.46 | 7.20 → 6.29 | 4.43 → 4.68 |
| `#af38eb`          | 6.58 → 6.03 | 7.19 → 6.47 | 4.43 → 4.73 |
| `#eb96eb`          | 6.58 → 6.61 | 7.16 → 7.08 | 4.43 → 4.72 |
| `#e05194`          | 6.53 → 6.18 | 7.16 → 6.44 | 4.41 → 4.64 |
| `#ff8d85`          | 6.51 → 6.51 | 7.10 → 6.85 | 4.36 → 4.58 |
| `#808080`          | 6.51 → 6.20 | 7.14 → 7.47 | 4.39 → 4.85 |
| `#b8b8a8`          | 6.00 → 6.20 | 7.53 → 7.45 | 4.59 → 4.85 |
| `#ccac93`          | 6.33 → 6.31 | 7.31 → 7.39 | 4.50 → 4.83 |
| `#ff00cc` (custom) | 6.58 → 5.20 | 7.18 → 5.66 | 4.41 → 4.70 |
| `#00c8a0` (custom) | 5.37 → 5.31 | 7.82 → 7.90 | 4.71 → 5.04 |

### Worst non-text contrast per accent (focus ring and button fill on the page surfaces, needs 3:1)

| Accent             | Light       | Dark        | Nord        |
| ------------------ | ----------- | ----------- | ----------- |
| `#b8255f`          | 7.73 → 7.75 | 8.72 → 7.70 | 5.52 → 5.52 |
| `#db4035`          | 7.64 → 7.54 | 8.80 → 7.42 | 5.53 → 5.53 |
| `#ff9933`          | 7.37 → 7.45 | 8.92 → 8.77 | 5.64 → 5.64 |
| `#fad000`          | 7.07 → 7.05 | 9.22 → 9.23 | 5.76 → 5.76 |
| `#afb83b`          | 6.87 → 6.87 | 9.41 → 9.43 | 5.89 → 5.89 |
| `#7ecc49`          | 6.76 → 6.66 | 9.59 → 9.72 | 5.94 → 5.94 |
| `#299438`          | 6.71 → 6.56 | 9.62 → 9.76 | 5.99 → 5.99 |
| `#6accbc`          | 6.10 → 6.61 | 9.68 → 9.63 | 6.03 → 6.01 |
| `#158fad`          | 6.30 → 6.68 | 9.53 → 9.48 | 5.90 → 5.90 |
| `#14aaf5`          | 6.72 → 6.67 | 9.32 → 9.18 | 5.83 → 5.83 |
| `#3b82f6`          | 7.24 → 7.39 | 9.09 → 8.49 | 5.69 → 5.69 |
| `#4073ff`          | 7.30 → 7.63 | 9.09 → 8.09 | 5.68 → 5.68 |
| `#884dff`          | 7.57 → 8.21 | 8.92 → 7.56 | 5.59 → 5.59 |
| `#af38eb`          | 7.65 → 7.55 | 8.81 → 7.69 | 5.57 → 5.57 |
| `#eb96eb`          | 7.66 → 7.78 | 8.77 → 8.67 | 5.52 → 5.52 |
| `#e05194`          | 7.74 → 7.79 | 8.72 → 7.83 | 5.51 → 5.51 |
| `#ff8d85`          | 7.65 → 7.65 | 8.77 → 8.54 | 5.56 → 5.56 |
| `#808080`          | 7.75 → 7.18 | 8.72 → 9.19 | 5.51 → 5.77 |
| `#b8b8a8`          | 6.98 → 7.06 | 9.36 → 9.28 | 5.84 → 5.76 |
| `#ccac93`          | 7.43 → 7.21 | 8.95 → 9.07 | 5.64 → 5.71 |
| `#ff00cc` (custom) | 7.71 → 6.42 | 8.71 → 6.56 | 5.54 → 5.54 |
| `#00c8a0` (custom) | 6.19 → 6.11 | 9.68 → 9.83 | 5.99 → 5.99 |

### Tightest ratio per pair across the 22 accents (after, with the accent that sets it)

| Pair                                  | Needs | Light            | Dark             | Nord             |
| ------------------------------------- | ----- | ---------------- | ---------------- | ---------------- |
| on-accent on action                   | 4.5   | 6.66 (`#00c8a0`) | 7.05 (`#ff00cc`) | 6.84 (`#e05194`) |
| on-accent on action-hover             | 4.5   | 8.20 (`#00c8a0`) | 8.00 (`#ff00cc`) | 8.06 (`#db4035`) |
| on-accent on accent-hover             | 4.5   | 8.20 (`#00c8a0`) | 8.00 (`#ff00cc`) | 8.06 (`#db4035`) |
| foreground on surface                 | 4.5   | 7.23 (`#00c8a0`) | 7.37 (`#ff00cc`) | 7.56 (`#db4035`) |
| foreground-hover on surface           | 4.5   | 9.06 (`#ff00cc`) | 8.58 (`#ff00cc`) | 8.62 (`#ff8d85`) |
| foreground on surface-secondary       | 4.5   | 6.64 (`#00c8a0`) | 6.86 (`#ff00cc`) | 6.09 (`#db4035`) |
| foreground-hover on surface-secondary | 4.5   | 8.32 (`#ff00cc`) | 7.99 (`#ff00cc`) | 6.94 (`#ff8d85`) |
| foreground on surface-tertiary        | 4.5   | 5.92 (`#00c8a0`) | 6.48 (`#ff00cc`) | 5.22 (`#db4035`) |
| foreground-hover on surface-tertiary  | 4.5   | 7.42 (`#ff00cc`) | 7.54 (`#ff00cc`) | 5.95 (`#ff8d85`) |
| foreground on action/15 tint          | 4.5   | 5.20 (`#ff00cc`) | 5.66 (`#ff00cc`) | 4.58 (`#db4035`) |
| focus ring on surface                 | 3     | 7.23 (`#00c8a0`) | 7.37 (`#ff00cc`) | 7.21 (`#ff8d85`) |
| focus ring on surface-secondary       | 3     | 6.64 (`#00c8a0`) | 6.86 (`#ff00cc`) | 5.81 (`#ff8d85`) |
| action fill on surface                | 3     | 6.66 (`#00c8a0`) | 7.05 (`#ff00cc`) | 6.84 (`#e05194`) |
| action fill on surface-secondary      | 3     | 6.11 (`#00c8a0`) | 6.56 (`#ff00cc`) | 5.51 (`#e05194`) |

### How much richer: chroma of the button fill (OKLCH C of the rendered `accent-action`, before → after)

| Accent    | Chosen swatch C | Light       | Dark        | Nord        |
| --------- | --------------- | ----------- | ----------- | ----------- |
| `#b8255f` | 0.19            | 0.14 → 0.18 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#db4035` | 0.19            | 0.14 → 0.18 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#ff9933` | 0.16            | 0.12 → 0.14 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#fad000` | 0.18            | 0.09 → 0.09 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#afb83b` | 0.15            | 0.10 → 0.10 | 0.12 → 0.15 | 0.10 → 0.10 |
| `#7ecc49` | 0.18            | 0.13 → 0.14 | 0.12 → 0.18 | 0.10 → 0.10 |
| `#299438` | 0.16            | 0.14 → 0.15 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#6accbc` | 0.10            | 0.09 → 0.08 | 0.12 → 0.10 | 0.10 → 0.10 |
| `#158fad` | 0.11            | 0.10 → 0.09 | 0.12 → 0.11 | 0.10 → 0.10 |
| `#14aaf5` | 0.16            | 0.12 → 0.13 | 0.12 → 0.14 | 0.10 → 0.10 |
| `#3b82f6` | 0.19            | 0.14 → 0.19 | 0.11 → 0.13 | 0.09 → 0.09 |
| `#4073ff` | 0.22            | 0.14 → 0.22 | 0.11 → 0.13 | 0.09 → 0.09 |
| `#884dff` | 0.25            | 0.14 → 0.25 | 0.12 → 0.16 | 0.10 → 0.10 |
| `#af38eb` | 0.26            | 0.14 → 0.23 | 0.12 → 0.21 | 0.10 → 0.10 |
| `#eb96eb` | 0.15            | 0.14 → 0.15 | 0.12 → 0.15 | 0.10 → 0.10 |
| `#e05194` | 0.19            | 0.14 → 0.18 | 0.12 → 0.17 | 0.10 → 0.10 |
| `#ff8d85` | 0.14            | 0.14 → 0.14 | 0.12 → 0.13 | 0.10 → 0.10 |
| `#808080` | 0.00            | 0.14 → 0.00 | 0.12 → 0.00 | 0.10 → 0.00 |
| `#b8b8a8` | 0.02            | 0.09 → 0.02 | 0.12 → 0.02 | 0.10 → 0.02 |
| `#ccac93` | 0.05            | 0.12 → 0.05 | 0.12 → 0.05 | 0.10 → 0.05 |
| `#ff00cc` | 0.29            | 0.14 → 0.21 | 0.12 → 0.27 | 0.10 → 0.10 |
| `#00c8a0` | 0.14            | 0.10 → 0.10 | 0.12 → 0.14 | 0.10 → 0.10 |

## Screenshots (2×)

Each image is the top-left 800×215 CSS pixels of Today at deviceScaleFactor 2: the sidebar **Add task** primary button, the selected **Today** row, the header chips, the form **Add task** button and the accent rule. Left is `main`, right is this branch. Same seeded data, system font, light and dark.

| Accent    | Light                       | Dark                       |
| --------- | --------------------------- | -------------------------- |
| `#b8255f` | ![](today-light-b8255f.png) | ![](today-dark-b8255f.png) |
| `#db4035` | ![](today-light-db4035.png) | ![](today-dark-db4035.png) |
| `#ff9933` | ![](today-light-ff9933.png) | ![](today-dark-ff9933.png) |
| `#fad000` | ![](today-light-fad000.png) | ![](today-dark-fad000.png) |
| `#afb83b` | ![](today-light-afb83b.png) | ![](today-dark-afb83b.png) |
| `#7ecc49` | ![](today-light-7ecc49.png) | ![](today-dark-7ecc49.png) |
| `#299438` | ![](today-light-299438.png) | ![](today-dark-299438.png) |
| `#6accbc` | ![](today-light-6accbc.png) | ![](today-dark-6accbc.png) |
| `#158fad` | ![](today-light-158fad.png) | ![](today-dark-158fad.png) |
| `#14aaf5` | ![](today-light-14aaf5.png) | ![](today-dark-14aaf5.png) |
| `#3b82f6` | ![](today-light-3b82f6.png) | ![](today-dark-3b82f6.png) |
| `#4073ff` | ![](today-light-4073ff.png) | ![](today-dark-4073ff.png) |
| `#884dff` | ![](today-light-884dff.png) | ![](today-dark-884dff.png) |
| `#af38eb` | ![](today-light-af38eb.png) | ![](today-dark-af38eb.png) |
| `#eb96eb` | ![](today-light-eb96eb.png) | ![](today-dark-eb96eb.png) |
| `#e05194` | ![](today-light-e05194.png) | ![](today-dark-e05194.png) |
| `#ff8d85` | ![](today-light-ff8d85.png) | ![](today-dark-ff8d85.png) |
| `#808080` | ![](today-light-808080.png) | ![](today-dark-808080.png) |
| `#b8b8a8` | ![](today-light-b8b8a8.png) | ![](today-dark-b8b8a8.png) |
| `#ccac93` | ![](today-light-ccac93.png) | ![](today-dark-ccac93.png) |

Full-window Today at 1280×720 (2560×1440 pixels), before then after:

| Accent           | Before                            | After                            |
| ---------------- | --------------------------------- | -------------------------------- |
| `#3b82f6`, light | ![](full-before-light-3b82f6.png) | ![](full-after-light-3b82f6.png) |
| `#3b82f6`, dark  | ![](full-before-dark-3b82f6.png)  | ![](full-after-dark-3b82f6.png)  |
| `#af38eb`, light | ![](full-before-light-af38eb.png) | ![](full-after-light-af38eb.png) |
| `#af38eb`, dark  | ![](full-before-dark-af38eb.png)  | ![](full-after-dark-af38eb.png)  |
| `#fad000`, light | ![](full-before-light-fad000.png) | ![](full-after-light-fad000.png) |
| `#fad000`, dark  | ![](full-before-dark-fad000.png)  | ![](full-after-dark-fad000.png)  |

## What does not improve

At dark and Nord lightness, blue and violet hues have little room inside sRGB (about 0.11 at L 0.78 for the default blue). So the default `#3b82f6` is richer in light (C 0.14 → 0.19) but only modestly in dark (0.11 → 0.13). Making dark blues deeper would need a lower lightness, which costs contrast headroom and is a separate decision.

## Visual baselines

No committed Playwright baseline needed updating: all 275 end-to-end tests pass unchanged with this branch, including every visual project, because their tolerances (`maxDiffPixelRatio` 0.01 and a per-pixel colour threshold of 0.2 to 0.35) absorb the accent change on those screens. The Phase 6 and 7 images are copies of hash-pinned legacy captures that the repository checker forbids editing, so they were left alone.
