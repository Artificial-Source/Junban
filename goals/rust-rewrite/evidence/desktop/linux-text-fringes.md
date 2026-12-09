# Linux desktop text: no coloured fringes

**Problem.** GTK3 reads the GNOME setting `font-antialiasing=rgba`, so WebKitGTK draws LCD subpixel text. Under Wayland the compositor then resamples the buffer (drawn at scale 2, shown at 1.3333), which leaves coloured fringes on every glyph.

**Change.** `use_grayscale_text` in `src-tauri/src/shell.rs` sets `gtk-xft-rgba=none` on Junban's own `gtk::Settings` after tao starts GTK and before the setup hook creates the first webview. It touches no user setting and exists only on Linux.

**X11 too.** The setting is applied on X11 as well, deliberately:

- Fringes need a resampling compositor, but X11 sessions have them too (compositor-scaled Xwayland, GNOME on Xorg with fractional scaling, translucent or recorded windows), and the same binary cannot tell them apart before the first window exists.
- Grayscale has no panel-layout assumption (BGR, rotated, OLED, non-RGB all look right); LCD text is wrong on every one of them.
- The cost is a little horizontal sharpness on a plain 1x RGB LCD. The Laplacian sharpness below does not drop on Wayland. A plain 1x X11 panel was not measured.

**Measurement.** Private headless sway (`WLR_BACKENDS=headless`), output at scale 1.3333 (2580x1080 logical), the real installed debs (before = main `a2017cce`, after = this change) run from private prefixes, Inter font, 8 seeded tasks, a private keyfile GSettings backend holding the owner's GNOME values (`font-antialiasing='rgba'`, `font-rgba-order='rgb'`, `font-hinting='slight'`). `grim` captures physical pixels; boxes are the same window-relative pixels in both builds.

- Chroma = mean of (max - min) over RGB in the box, on black text.
- Sharpness = variance of the 4-neighbour Laplacian of luma.

Numbers are in `linux-text-fringes-metrics.json`; 2x crops are `linux-text-fringes-light.png` and `linux-text-fringes-dark.png`.

| Text box          | Theme | Chroma before -> after | Sharpness before -> after |
| ----------------- | ----- | ---------------------- | ------------------------- |
| Task title        | light | 11.41 -> 0.25          | 13004 -> 13432            |
| Second task title | light | 8.73 -> 0.20           | 10760 -> 11066            |
| Today heading     | light | 8.68 -> 0.37           | 9536 -> 10014             |
| Task title        | dark  | 11.21 -> 0.00          | 12610 -> 12972            |
| Second task title | dark  | 8.58 -> 0.00           | 10430 -> 10678            |
| Today heading     | dark  | 8.38 -> 0.00           | 9232 -> 9642              |

**Regression.** `shell::tests::linux_text_is_grayscale_even_when_the_desktop_prefers_lcd` (ignored; the desktop workflow runs it under Xvfb) forces the LCD settings GNOME hands to GTK, calls `use_grayscale_text`, and asserts the screen's cairo font options (what WebKit reads) go from subpixel to grayscale. The call order relative to webview creation is covered only by this measurement: the capture shows no fringes in the real build.
