import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Rgb = [number, number, number];

interface CssBlock {
  body: string;
  end: number;
  start: number;
}

const RELATIVE_COLOR_SUPPORT = "@supports (color: oklch(from red l c h))";
const THEME_FILES = [
  ["light", "src/ui/themes/light.css"],
  ["dark", "src/ui/themes/dark.css"],
  ["nord", "src/ui/themes/nord.css"],
] as const;
const ESSENTIAL_RELATIVE_TOKENS = [
  "--color-accent-hover",
  "--color-accent-action",
  "--color-accent-action-hover",
  "--color-accent-foreground",
  "--color-accent-foreground-hover",
  "--color-focus",
] as const;
const STATIC_ON_ACCENT_TOKENS = ["--color-on-accent", "--color-on-accent-action"] as const;

function hexToRgb(hex: string): Rgb {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as Rgb;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const [rs, gs, bs] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function contrastRatioRgb(foreground: Rgb, background: Rgb): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function contrastRatio(foreground: string, background: string): number {
  return contrastRatioRgb(hexToRgb(foreground), hexToRgb(background));
}

function blend(foreground: string, background: string, alpha: number): Rgb {
  const foregroundRgb = hexToRgb(foreground);
  const backgroundRgb = hexToRgb(background);
  return foregroundRgb.map((channel, index) =>
    Math.round(channel * alpha + backgroundRgb[index] * (1 - alpha)),
  ) as Rgb;
}

function readCss(file: string): string {
  return fs.readFileSync(path.join(process.cwd(), file), "utf-8");
}

function readTokenValues(css: string, token: string): string[] {
  return Array.from(css.matchAll(new RegExp(`${token}:\\s*([^;{}]+)`, "g")), (match) =>
    match[1].trim(),
  );
}

function readTokenValueFromCss(css: string, token: string): string {
  const values = readTokenValues(css, token);
  if (values.length !== 1) {
    throw new Error(`Expected exactly one ${token} declaration, found ${values.length}`);
  }
  return values[0];
}

function readToken(file: string, token: string): string {
  const value = readTokenValueFromCss(readCss(file), token);
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${token} is not a hex color`);
  return value;
}

function extractRelativeColorSupportBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  let searchFrom = 0;

  while (true) {
    const start = css.indexOf(RELATIVE_COLOR_SUPPORT, searchFrom);
    if (start === -1) break;
    const openingBrace = css.indexOf("{", start + RELATIVE_COLOR_SUPPORT.length);
    if (openingBrace === -1) throw new Error("Relative-color @supports block has no opening brace");

    let depth = 1;
    let cursor = openingBrace + 1;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) throw new Error("Relative-color @supports block is unbalanced");

    blocks.push({ start, end: cursor, body: css.slice(openingBrace + 1, cursor - 1) });
    searchFrom = cursor;
  }

  return blocks;
}

function removeBlocks(css: string, blocks: CssBlock[]): string {
  let result = "";
  let cursor = 0;
  for (const block of blocks) {
    result += css.slice(cursor, block.start);
    cursor = block.end;
  }
  return result + css.slice(cursor);
}

function readFallbackCss(file: string): string {
  const css = readCss(file);
  return removeBlocks(css, extractRelativeColorSupportBlocks(css));
}

describe("theme contrast tokens", () => {
  it.each(THEME_FILES)(
    "keeps muted text at WCAG AA contrast on all %s surfaces",
    (_theme, file) => {
      const muted = readToken(file, "--color-on-surface-muted");

      for (const token of [
        "--color-surface",
        "--color-surface-secondary",
        "--color-surface-tertiary",
      ]) {
        const bg = readToken(file, token);
        expect(contrastRatio(muted, bg)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(THEME_FILES)(
    "defines static essential accent fallbacks before supported relative-color overrides in %s",
    (_theme, file) => {
      const css = readCss(file);
      const supportBlocks = extractRelativeColorSupportBlocks(css);
      expect(supportBlocks).toHaveLength(1);
      const fallbackCss = removeBlocks(css, supportBlocks);
      const overrideCss = supportBlocks[0].body;

      for (const token of ESSENTIAL_RELATIVE_TOKENS) {
        const fallback = readTokenValueFromCss(fallbackCss, token);
        expect(fallback, `${token} fallback`).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(css.indexOf(`${token}:`), `${token} fallback order`).toBeLessThan(
          supportBlocks[0].start,
        );

        const override = readTokenValueFromCss(overrideCss, token);
        expect(override, `${token} override`).toMatch(
          /^oklch\(from var\(--color-accent\) [\d.]+ [\d.]+ h\)$/,
        );
      }

      for (const token of STATIC_ON_ACCENT_TOKENS) {
        const fallback = readTokenValueFromCss(fallbackCss, token);
        expect(fallback, `${token} fallback`).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(css.indexOf(`${token}:`), `${token} fallback order`).toBeLessThan(
          supportBlocks[0].start,
        );
        expect(readTokenValueFromCss(overrideCss, token), `${token} override`).toBe(fallback);
      }
    },
  );

  it.each(THEME_FILES)(
    "keeps the static %s accent fallbacks safe for actions, text, hover, focus, and selection",
    (_theme, file) => {
      const fallbackCss = readFallbackCss(file);
      const accentHover = readTokenValueFromCss(fallbackCss, "--color-accent-hover");
      const action = readTokenValueFromCss(fallbackCss, "--color-accent-action");
      const actionHover = readTokenValueFromCss(fallbackCss, "--color-accent-action-hover");
      const foreground = readTokenValueFromCss(fallbackCss, "--color-accent-foreground");
      const foregroundHover = readTokenValueFromCss(fallbackCss, "--color-accent-foreground-hover");
      const focus = readTokenValueFromCss(fallbackCss, "--color-focus");
      const onAction = readTokenValueFromCss(fallbackCss, "--color-on-accent-action");

      expect(contrastRatio(onAction, action), "filled action text").toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(onAction, actionHover),
        "filled action hover text",
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onAction, accentHover), "legacy hover text").toBeGreaterThanOrEqual(4.5);

      for (const token of [
        "--color-surface",
        "--color-surface-secondary",
        "--color-surface-tertiary",
      ]) {
        const surface = readTokenValueFromCss(fallbackCss, token);
        expect(contrastRatio(foreground, surface), `${token} foreground`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          contrastRatio(foregroundHover, surface),
          `${token} hover text`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(accentHover, surface), `${token} legacy hover`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(contrastRatio(action, surface), `${token} action boundary`).toBeGreaterThanOrEqual(
          3,
        );
        expect(
          contrastRatio(actionHover, surface),
          `${token} hover boundary`,
        ).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(focus, surface), `${token} focus indicator`).toBeGreaterThanOrEqual(3);

        const selectionBackground = blend(action, surface, 0.1);
        expect(
          contrastRatioRgb(hexToRgb(foreground), selectionBackground),
          `${token} selection text`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatioRgb(hexToRgb(action), selectionBackground),
          `${token} selection boundary`,
        ).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it("uses system colors for semantic accent roles in forced-colors mode", () => {
    const css = readCss("src/ui/index.css");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("--color-accent-action: Highlight");
    expect(css).toContain("--color-on-accent-action: HighlightText");
    expect(css).toContain("--color-accent-foreground: LinkText");
    expect(css).toContain("--color-focus: Highlight");
    expect(css).toContain(":focus-visible");
    expect(css).toContain("outline: 2px solid Highlight !important");
    expect(css).toContain("border: 1px solid CanvasText");
    expect(css).toContain("background-image: none");
  });

  it("routes all content-bearing accent utilities through semantic roles", () => {
    const sourceRoots = ["src/ui", "src/plugins"];
    const sourceFiles: string[] = [];
    const collect = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) collect(entryPath);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) sourceFiles.push(entryPath);
      }
    };
    sourceRoots.forEach(collect);

    const rawAccentUtility =
      /(?<![\w-])(?:(?:bg|text|shadow)-accent|(?:border|ring)(?:-[trblxy])?-accent|accent-accent)(?=$|[/\s"'`])/gm;
    const violations = sourceFiles.flatMap((file) => {
      const source = fs.readFileSync(file, "utf-8");
      return Array.from(source.matchAll(rawAccentUtility), (match) => `${file}:${match[0]}`);
    });
    const semanticFiles = sourceFiles.filter((file) =>
      /(?:accent-action|accent-foreground|ring-focus)/.test(fs.readFileSync(file, "utf-8")),
    );
    const stateIndicatorCss = readCss("src/ui/index.css");
    const rawAccentStateIndicators = Array.from(
      stateIndicatorCss.matchAll(/var\(--color-accent(?=\s*[,)]|\))/g),
      (match) => match[0],
    );

    expect(violations).toEqual([]);
    expect(rawAccentStateIndicators).toEqual([]);
    expect(stateIndicatorCss).toContain("var(--color-accent-action)");
    expect(semanticFiles.length).toBeGreaterThanOrEqual(35);
  });

  it.each(THEME_FILES)("keeps warning buttons at WCAG AA contrast in %s theme", (_theme, file) => {
    const warning = readToken(file, "--color-warning");
    const onWarning = readToken(file, "--color-on-warning");

    expect(contrastRatio(onWarning, warning)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the toast-in entrance animation fully opaque so portal moves cannot create transient low contrast", () => {
    const css = readCss("src/ui/index.css");
    const name = "@keyframes toast-in";
    const start = css.indexOf(name);
    expect(start, "@keyframes toast-in presence").toBeGreaterThanOrEqual(0);

    const openingBrace = css.indexOf("{", start);
    expect(openingBrace, "@keyframes toast-in opening brace").toBeGreaterThan(start);

    let depth = 1;
    let cursor = openingBrace + 1;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    expect(depth, "@keyframes toast-in braces balanced").toBe(0);

    const keyframeBody = css.slice(openingBrace + 1, cursor - 1);
    // Strip comments so an explanatory note cannot be mistaken for a declaration.
    const declarations = keyframeBody.replace(/\/\*[\s\S]*?\*\//g, "");

    // The entrance must retain slide/translate motion (horizontal centering plus
    // a vertical slide) so the toast still animates in.
    expect(declarations, "toast-in keeps translate motion").toMatch(/translate/);

    // Opacity must never animate: a restarted entrance (e.g. when
    // RecoveryNoticeProvider re-parents the toast host into Focus Mode) would
    // otherwise composite actionable toast text/background at partial opacity
    // and produce transient WCAG contrast failures.
    expect(declarations, "toast-in must not animate opacity").not.toMatch(/opacity/);
  });
});
