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
  ])("keeps accent text/buttons at WCAG AA contrast in %s theme", (_theme, file) => {
    const bg = readToken(file, "--color-surface");
    const accent = readToken(file, "--color-accent");
    const onAccent = readToken(file, "--color-on-accent");

    expect(contrastRatio(accent, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(onAccent, accent)).toBeGreaterThanOrEqual(4.5);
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
    ]) {
      const value = readTokenValue(file, token);
      expect(value).toMatch(/^oklch\(from var\(--color-accent\)/);
      expect(value).toMatch(/ h\)$/);
    }

    expect(readToken(file, "--color-on-accent-action")).toMatch(/^#/);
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
