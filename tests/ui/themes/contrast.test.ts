import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const [rs, gs, bs] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(hexToRgb(foreground));
  const l2 = relativeLuminance(hexToRgb(background));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function readTokenValue(file: string, token: string): string {
  const css = fs.readFileSync(path.join(process.cwd(), file), "utf-8");
  const match = css.match(new RegExp(`${token}:\\s*([^;]+)`));
  if (!match?.[1]) throw new Error(`Missing ${token}`);
  return match[1].trim();
}

function readToken(file: string, token: string): string {
  const value = readTokenValue(file, token);
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${token} is not a hex color`);
  return value;
}

describe("theme contrast tokens", () => {
  it.each([
    ["light", "src/ui/themes/light.css"],
    ["dark", "src/ui/themes/dark.css"],
    ["nord", "src/ui/themes/nord.css"],
  ])("keeps muted text at WCAG AA contrast on all %s surfaces", (_theme, file) => {
    const muted = readToken(file, "--color-on-surface-muted");

    for (const token of [
      "--color-surface",
      "--color-surface-secondary",
      "--color-surface-tertiary",
    ]) {
      const bg = readToken(file, token);
      expect(contrastRatio(muted, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each([
    ["light", "src/ui/themes/light.css"],
    ["dark", "src/ui/themes/dark.css"],
    ["nord", "src/ui/themes/nord.css"],
  ])("defines decorative and contrast-safe accent roles in %s theme", (_theme, file) => {
    for (const token of [
      "--color-accent-action",
      "--color-accent-action-hover",
      "--color-accent-foreground",
      "--color-accent-foreground-hover",
      "--color-focus",
    ]) {
      const value = readTokenValue(file, token);
      expect(value).toMatch(/^oklch\(from var\(--color-accent\)/);
      expect(value).toMatch(/ h\)$/);
    }

    expect(readToken(file, "--color-on-accent-action")).toMatch(/^#/);
  });

  it("uses system colors for semantic accent roles in forced-colors mode", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "src/ui/index.css"), "utf-8");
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
    const stateIndicatorCss = fs.readFileSync(
      path.join(process.cwd(), "src/ui/index.css"),
      "utf-8",
    );
    const rawAccentStateIndicators = Array.from(
      stateIndicatorCss.matchAll(/var\(--color-accent(?=\s*[,)]|\))/g),
      (match) => match[0],
    );

    expect(violations).toEqual([]);
    expect(rawAccentStateIndicators).toEqual([]);
    expect(stateIndicatorCss).toContain("var(--color-accent-action)");
    expect(semanticFiles.length).toBeGreaterThanOrEqual(35);
  });

  it.each([
    ["light", "src/ui/themes/light.css"],
    ["dark", "src/ui/themes/dark.css"],
    ["nord", "src/ui/themes/nord.css"],
  ])("keeps warning buttons at WCAG AA contrast in %s theme", (_theme, file) => {
    const warning = readToken(file, "--color-warning");
    const onWarning = readToken(file, "--color-on-warning");

    expect(contrastRatio(onWarning, warning)).toBeGreaterThanOrEqual(4.5);
  });
});
