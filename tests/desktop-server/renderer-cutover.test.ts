import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function staticSpecifiers(source: string): string[] {
  return [
    ...source.matchAll(/(?:^|\n)\s*import(?:\s+type)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?/g),
  ].map((match) => match[1]);
}

async function collectStaticGraph(entry: string, seen = new Set<string>()): Promise<Set<string>> {
  const absolute = path.resolve(ROOT, entry);
  if (seen.has(absolute)) return seen;
  seen.add(absolute);
  const source = await readFile(absolute, "utf8");
  for (const specifier of staticSpecifiers(source)) {
    if (!specifier.startsWith(".")) continue;
    const withoutSuffix = specifier.replace(/\.js$/, "");
    const base = path.resolve(path.dirname(absolute), withoutSuffix);
    const candidates = [base, `${base}.ts`, `${base}.tsx`];
    const resolved = candidates.find(
      (candidate) => seen.has(candidate) || [".ts", ".tsx"].includes(path.extname(candidate)),
    );
    if (resolved) await collectStaticGraph(path.relative(ROOT, resolved), seen);
  }
  return seen;
}

describe("packaged renderer authority gate", () => {
  it("keeps the main static graph tiny and storage-free before native readiness", async () => {
    const graph = await collectStaticGraph("src/ui/main.tsx");
    const relative = [...graph].map((file) => path.relative(ROOT, file).replaceAll("\\", "/"));
    expect(relative).toEqual(["src/ui/main.tsx", "src/ui/desktop-runtime-config.ts"]);
    const source = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    expect(source).toContain('await import("./start-application.js")');
    for (const forbidden of ["helpers", "direct-services", "bootstrap-web", "storage"]) {
      expect(relative.some((file) => file.includes(forbidden))).toBe(false);
    }
  });

  it("routes Quick Capture to its event-only graph before requesting credentials", async () => {
    const main = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    const quick = await readFile(path.join(ROOT, "src/ui/start-quick-capture.tsx"), "utf8");
    expect(main.indexOf('pathname === "/quick-capture"')).toBeLessThan(
      main.indexOf("isPackagedDesktopMainRenderer()"),
    );
    expect(quick).toContain("QuickCapture");
    expect(quick).not.toMatch(/desktop-runtime|helpers|direct-services|bootstrap-web|apiToken/);
  });
});
