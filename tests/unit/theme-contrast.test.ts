/**
 * @vitest-environment node
 *
 * WCAG contrast of the token pairs that carry text or control boundaries in every theme.
 * Dark and Nord override the light defaults, as they do at runtime.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Rgb = [number, number, number];

function tokens(theme: string): Record<string, Rgb> {
  const css = readFileSync(join(process.cwd(), `src/ui/themes/${theme}.css`), "utf8");
  // Only the static block: the @supports block derives accent shades at runtime.
  const base = css.split("@supports")[0]!;
  const result: Record<string, Rgb> = {};
  for (const [, name, hex] of base.matchAll(/(--[\w-]+):\s*#([0-9a-f]{6});/gi)) {
    result[name!] = [0, 2, 4].map((at) => parseInt(hex!.slice(at, at + 2), 16) / 255) as Rgb;
  }
  return result;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** `fg` at `alpha` painted over `bg`, as Tailwind's `/NN` opacity modifier renders it. */
function over(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return fg.map((c, i) => c * alpha + bg[i]! * (1 - alpha)) as Rgb;
}

const light = tokens("light");
const themes = {
  light,
  dark: { ...light, ...tokens("dark") },
  nord: { ...light, ...tokens("nord") },
};

describe.each(Object.entries(themes))("%s theme", (_name, t) => {
  const surfaces = ["--color-surface", "--color-surface-secondary", "--color-surface-tertiary"];

  it.each([1, 2, 3, 4])("P%i labels reach 4.5:1 on surfaces and on their own tint", (level) => {
    const text = t[`--text-color-priority-${level}`]!;
    const tint = over(t[`--color-priority-${level}`]!, 0.15, t["--color-surface"]!);
    for (const background of [...surfaces.map((name) => t[name]!), tint]) {
      expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("labels on error fills reach 4.5:1 at rest and on hover", () => {
    for (const fill of ["--color-error", "--color-error-hover"]) {
      expect(contrast(t["--color-on-error"]!, t[fill]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("an off switch keeps a 3:1 outline and knob", () => {
    const muted = t["--color-on-surface-muted"]!;
    for (const name of surfaces.slice(0, 2)) {
      expect(contrast(over(muted, 0.8, t[name]!), t[name]!)).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(muted, t["--color-surface-tertiary"]!)).toBeGreaterThanOrEqual(3);
  });
});
