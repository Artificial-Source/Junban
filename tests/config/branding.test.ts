import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");

function readPngDimensions(relativePath: string): { width: number; height: number } {
  const file = fs.readFileSync(path.join(root, relativePath));
  expect(file.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  return {
    width: file.readUInt32BE(16),
    height: file.readUInt32BE(20),
  };
}

describe("web branding", () => {
  it("declares the branded Junban favicon before any other browser icon", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const firstFavicon = html.match(/<link\s+[^>]*rel="icon"[^>]*>/)?.[0];

    expect(firstFavicon).toContain('type="image/png"');
    expect(firstFavicon).toContain('href="/images/favicon-32x32.png"');
    expect(html).not.toContain("data:image");
  });

  it.each([
    ["public/images/favicon-16x16.png", 16],
    ["public/images/favicon-32x32.png", 32],
    ["public/images/apple-touch-icon.png", 180],
  ])("keeps the expected branded PNG asset at %s", (relativePath, size) => {
    expect(readPngDimensions(relativePath)).toEqual({ width: size, height: size });
  });
});
