# Frontend Themes Reference

> The theme system: manager, CSS files, and configuration.

---

## Architecture Overview

The theme system uses CSS custom properties (design tokens) defined in theme-specific CSS files. A `ThemeManager` class handles switching between themes at runtime by toggling CSS classes on `<html>`. The system supports three built-in themes (Light, Dark, Nord) plus a "System" option that follows the OS preference.

```
src/config/themes.ts          -- Theme definitions (id, name, type)
src/ui/themes/manager.ts      -- ThemeManager class (runtime switching)
src/ui/themes/light.css        -- Light theme tokens (default)
src/ui/themes/dark.css         -- Dark theme tokens (override via .dark class)
src/ui/themes/nord.css         -- Nord theme tokens (override via .nord class)
src/ui/index.css               -- Imports all theme CSS, defines animations and utilities
```

---

## Theme Definitions

### src/config/themes.ts (13 lines)

- **Purpose:** Defines the `Theme` interface and the `BUILT_IN_THEMES` array.
- **Key Exports:**
  - `Theme` interface: `{ id: string; name: string; type: "light" | "dark" }`
  - `BUILT_IN_THEMES: Theme[]`
- **Built-in Themes:**
  - `{ id: "light", name: "Light", type: "light" }`
  - `{ id: "dark", name: "Dark", type: "dark" }`
  - `{ id: "nord", name: "Nord", type: "dark" }`
- **Used By:** `ThemeManager`, `AppearanceTab.tsx`

---

## Theme Manager

### src/ui/themes/manager.ts (90 lines)

- **Purpose:** Runtime theme management. Handles loading, switching, toggling, and persisting the active theme.
- **Key Exports:**
  - `ThemeManager` class
  - `themeManager` singleton instance
- **API:**
  - `getCurrent(): string` -- returns current theme ID (or `"system"`)
  - `setTheme(themeId: string): void` -- switch to a theme by ID
  - `toggle(): void` -- toggle between light and dark
  - `listThemes(): Theme[]` -- returns all built-in themes
- **Persistence:** Uses `localStorage` key `"junban-theme"`. The `"system"` option removes the key (so system preference is the default).
- **System Theme Detection:** Listens to `prefers-color-scheme: dark` media query. When current theme is `"system"`, responds to OS dark/light mode changes in real time.
- **Theme Application Logic:**
  1. Remove variant classes (e.g., `"nord"`) from `<html>`
  2. If `"system"`, check `prefers-color-scheme` and add/remove `"dark"` class accordingly
  3. If a specific theme:
     - If `type === "dark"`, add `"dark"` class
     - If `type === "light"`, remove `"dark"` class
     - If theme ID is not `"light"` or `"dark"`, add the theme ID as a class (e.g., `"nord"`)
- **Used By:** `AppearanceTab.tsx` (settings), `useAppCommands.ts` (toggle command), `main.tsx` (import triggers constructor)

---

## CSS Theme Files

### Design Token System

All themes define the same set of CSS custom properties (design tokens). The light theme defines them as defaults in a `@theme` block. Dark and Nord themes override them via class selectors.

**Token Categories:**

| Token                                                           | Purpose                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `--color-surface`                                               | Primary background                                                       |
| `--color-surface-secondary`                                     | Secondary background (sidebar, cards)                                    |
| `--color-surface-tertiary`                                      | Tertiary background (inputs, hover states)                               |
| `--color-on-surface`                                            | Primary text color                                                       |
| `--color-on-surface-secondary`                                  | Secondary text color                                                     |
| `--color-on-surface-muted`                                      | Muted/disabled text                                                      |
| `--color-border`                                                | Border color (rgba for transparency)                                     |
| `--color-accent`                                                | User-selected raw color, restricted to `aria-hidden` decoration                     |
| `--color-accent-hover`                                          | Contrast-safe legacy hover alias with a static compatibility fallback               |
| `--color-accent-action` / `--color-accent-action-hover`         | Contrast-safe filled-control colors; dynamically derived when supported             |
| `--color-accent-foreground` / `--color-accent-foreground-hover` | Contrast-safe accent text/link/icon colors for theme surfaces                       |
| `--color-on-accent-action`                                      | Static text/icon color for `--color-accent-action`                                  |
| `--color-focus`                                                 | Contrast-safe focus indicator color for every theme surface                         |
| `--color-success`                                               | Success color (green)                                                    |
| `--color-warning`                                               | Warning color (yellow/amber)                                             |
| `--color-error`                                                 | Error/danger color (red)                                                 |
| `--color-priority-1`                                            | P1 Urgent color                                                          |
| `--color-priority-2`                                            | P2 High color                                                            |
| `--color-priority-3`                                            | P3 Medium color                                                          |
| `--color-priority-4`                                            | P4 Low color                                                             |
| `--color-glass`                                                 | Glass/frosted background                                                 |
| `--color-glass-border`                                          | Glass border                                                             |
| `--radius-sm/md/lg`                                             | Border radius values                                                     |
| `--width-sidebar`                                               | Sidebar width (16rem)                                                    |
| `--height-bottom-nav`                                           | Mobile bottom nav height (3.5rem)                                        |

---

### src/ui/themes/light.css (27 lines)

- **Purpose:** Default light theme. Defines all design tokens as base values using `@theme` block.
- **Selector:** `@theme` (root-level defaults)
- **Color Palette:**
  - Surface: whites and light grays (`#ffffff`, `#f5f5f7`, `#e8e8ed`)
  - Text: dark grays (`#1d1d1f`, `#515154`, `#5f5f64`) chosen to keep muted text above contrast thresholds on light surfaces
  - Border: `rgba(0, 0, 0, 0.08)` (subtle black)
  - Decorative accent: `#8A2BE2` (purple); semantic roles first define static accessible purple fallbacks, then opt into hue-derived variants where relative colors are supported
  - Success: `#28a745`, Warning: `#e6a817`, Error: `#dc3545`

---

### src/ui/themes/dark.css (22 lines)

- **Purpose:** Dark theme overrides. Applied when `<html>` has the `dark` class.
- **Selector:** `.dark { ... }`
- **Color Palette:**
  - Surface: near-blacks (`#0a0a0a`, `#141414`, `#1a1a1a`)
  - Text: light grays (`#e8e8e8`, `#c7c7c7`, `#a0a0a0`)
  - Border: `rgba(255, 255, 255, 0.08)` (subtle white)
  - Decorative accent: `#BF5AF2` (purple); semantic roles first define static accessible purple fallbacks, then opt into lighter hue-derived variants where supported
  - Success: `#30D158`, Warning: `#FFD60A`, Error: `#FF453A` (brighter for dark backgrounds)

---

### src/ui/themes/nord.css (22 lines)

- **Purpose:** Nord color scheme theme. A dark theme variant using the Nord palette. Applied when `<html>` has the `nord` class (always combined with `dark`).
- **Selector:** `.nord { ... }`
- **Color Palette:**
  - Surface: Nord polar night (`#2E3440`, `#3B4252`, `#434C5E`)
  - Text: Nord snow storm (`#ECEFF4`, `#D8DEE9`, `#B1BDD0`) chosen to keep muted text legible on Nord surfaces
  - Border: `rgba(216, 222, 233, 0.1)` (subtle snow)
  - Decorative accent: `#88C0D0` (Nord frost -- teal/cyan); semantic roles first define static contrast-safe frost fallbacks, then opt into hue-derived variants where supported
  - Success: `#A3BE8C` (Nord aurora green), Warning: `#EBCB8B` (yellow), Error: `#BF616A` (red)

---

## Dynamic Accent Color

The accent color can be overridden via Settings > Appearance and onboarding. Runtime customization clears the former inline `--color-accent-hover` derivative and writes any validated six-digit hex only to `--color-accent`; that exact raw value is restricted to `aria-hidden` swatches/particles. It never writes semantic properties inline, so an arbitrary persisted color cannot replace the stylesheet-owned compatibility fallbacks.

Every theme declares static hex values first for action/on-action, foreground, hover, boundary/selection, and focus use. A following `@supports (color: oklch(from red l c h))` block overrides the hue-varying roles with relative OKLCH colors and explicitly restates the paired fixed on-accent colors. Light fixes supported dynamic roles to a dark lightness with white on-action text; Dark and Nord use light roles with dark on-action text. Components use `bg-accent-action`, `text-on-accent-action`, `text-accent-foreground`, `ring-focus`, and their semantic hover roles directly; there are no blanket compatibility selectors or contrast exceptions.

A WebKit/Safari or Tauri WebView that can run Junban but does not support relative-color syntax ignores the complete `@supports` block and keeps the theme's static accessible palette. The selected raw accent remains visible only in decorative swatches/particles; content-bearing controls intentionally stop following its hue on that older engine. Relative-color support is therefore progressive enhancement, not a platform prerequisite. The runtime must still meet the JavaScript/WebAssembly and system-WebView requirements in [Local Development Setup](../guides/SETUP.md#web-and-desktop-runtime-requirements).

Appearance exposes all 19 `DEFAULT_PROJECT_COLORS`; onboarding adds its own options. Browser matrices resolve every exposed color plus representative arbitrary valid hex values across Light, Dark, and Nord. They verify 4.5:1 text/link/action contrast and 3:1 action/focus boundaries on representative buttons, selections, previews, task controls, hover roles, notices, and state-indicator roles. A forced-colors matrix maps surfaces and semantic roles to `Canvas`, `CanvasText`, `Highlight`, `HighlightText`, and `LinkText`; it also verifies non-shadow focus outlines on custom controls and a non-gradient typing fallback. Static tests reject raw content-bearing accent utilities, verify every essential role has a fallback outside and an override inside the feature query, calculate representative fallback contrast, and keep runtime settings from overriding semantic properties. `pnpm build` additionally scans the emitted production CSS so minification or future tooling cannot discard either branch.

---

## Global CSS Utilities

### src/ui/index.css

- **Purpose:** Root CSS file that imports Tailwind CSS and all theme files, defines custom fonts, density/font-size utilities, forced-colors system-role mappings, and entrance animations.
- **Imports:**
  - `tailwindcss`
  - `./themes/light.css`
  - `./themes/dark.css`
  - `./themes/nord.css`
- **Custom Fonts:**
  - `Outfit` (variable weight, primary UI font)
  - `Space Grotesk` (variable weight, headings)
  - `Space Mono` (monospace, code)
- **Density System:**
  - `.density-compact` -- reduces padding by scaling (0.85x)
  - `.density-comfortable` -- increases padding by scaling (1.15x)
- **Font Size Variants:**
  - `.font-small` -- 14px base
  - `.font-large` -- 18px base
  - Default is 16px
- **Forced Colors:**
  - semantic roles map to system colors
  - a global unlayered `:focus-visible` outline using `Highlight` overrides outline-removal utilities when forced colors suppress ring box shadows
  - custom Settings segments/swatches propagate hidden radio focus to an outline on the visible label; Settings and plugin switches use `focus-within` outlines on the painted wrapper, so no indicator depends on the clipped 1px input or a box shadow
  - animated typing state falls back to a static `Highlight` fill with a `CanvasText` boundary
- **Reduce Motion:**
  - `.reduce-motion` applies the app preference globally to elements and pseudo-elements
  - `@media (prefers-reduced-motion: reduce)` applies the same behavior for the OS preference without requiring the app setting
  - both paths reduce animation/transition durations to `0.01ms`, remove delays, force one animation iteration (so shimmer/pulse cannot remain infinite), and disable smooth scrolling
- **Entrance Animations (6):**
  - `fade-in` -- opacity 0 to 1
  - `slide-up-fade` -- translate Y + fade
  - `scale-fade-in` -- scale 0.95 + fade
  - `drop-fade-in` -- translate Y from above + fade
  - `toast-in` -- vertical slide (translateY) with centered translateX held constant; no opacity change so text/background stay fully opaque and contrast-safe even when the host is re-parented (for toast notifications)
  - `pop-in` -- scale 0 to 1 (for FAB)

## 9+ remediation notes

- Muted text tokens in all built-in themes are set to WCAG AA contrast against each theme surface. `tests/ui/themes/contrast.test.ts` protects the baseline for `--color-on-surface-muted`.
- Decorative and semantic accent roles are separate. Do not use raw `--color-accent` as text, a focus indicator, a control boundary, or a filled action background.
- Keep each static semantic fallback before its relative-color override, and keep all `oklch(from ...)` declarations inside the exact feature query. Runtime settings may set only `--color-accent`.
- Runtime browser coverage protects every selectable accent, arbitrary valid persisted hex values, CSS state indicators, and forced-colors roles/focus outlines across all built-in themes.
- The `toast-in` entrance animation is slide-only and never animates opacity. Re-parenting the toast host (e.g. `RecoveryNoticeProvider` moving an actionable toast into Focus Mode) can restart the animation, so a fading entrance would composite `[data-toast-action]` text at partial opacity and produce transient WCAG contrast failures. `tests/ui/themes/contrast.test.ts` guards that the keyframe keeps translate motion and declares no `opacity`.
