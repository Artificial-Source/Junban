import { describe, expect, it } from "vitest";
import { ACCENT_SWATCHES } from "../views/settings/settingsHelpers";
import { colorName } from "./colorNames";

describe("colorName", () => {
  it("gives every accent swatch a distinct spoken name", () => {
    const names = ACCENT_SWATCHES.map(colorName);
    expect(names.filter((name) => name.startsWith("#"))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("matches hex case-insensitively and reads unknown colours as-is", () => {
    expect(colorName("#10B981")).toBe("Emerald");
    expect(colorName("#123456")).toBe("#123456");
  });
});
