import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme } from "./manager";

// public/boot.js runs before the app, so it cannot import the theme manager; these
// cases keep the two resolutions identical.
const bootScript = readFileSync(join(process.cwd(), "public/boot.js"), "utf8");

function runBoot(savedTheme: string | undefined, systemDark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: systemDark, addEventListener: vi.fn() })),
  );
  const target = window as unknown as { __JUNBAN_THEME__?: string };
  target.__JUNBAN_THEME__ = savedTheme;
  (0, eval)(bootScript);
  delete target.__JUNBAN_THEME__;
  return document.documentElement;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-startup");
});

afterEach(() => vi.unstubAllGlobals());

describe("desktop boot script", () => {
  it.each(["system", "light", "dark", "nord"])(
    "applies %s exactly as the theme manager would, in a dark and a light system",
    (saved) => {
      for (const systemDark of [true, false]) {
        document.documentElement.className = "";
        const root = runBoot(saved, systemDark);
        const booted = root.className;
        expect(root.hasAttribute("data-startup")).toBe(true);
        // The app reads the hint the script stored.
        document.documentElement.className = "";
        initTheme();
        expect(root.className).toBe(booted);
      }
    },
  );

  it("does nothing outside the desktop window", () => {
    const root = runBoot(undefined, true);
    expect(root.className).toBe("");
    expect(root.hasAttribute("data-startup")).toBe(false);
    expect(localStorage.getItem("junban-theme")).toBeNull();
  });
});
