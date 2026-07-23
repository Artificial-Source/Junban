import { access, readFile } from "node:fs/promises";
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
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")];
    let resolved: string | undefined;
    for (const candidate of candidates) {
      try {
        await access(candidate);
        resolved = candidate;
        break;
      } catch {
        // Try the next TypeScript source candidate; CSS and assets are not modules.
      }
    }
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

  it("routes Quick Capture to its complete event-only graph before requesting credentials", async () => {
    const main = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    const graph = await collectStaticGraph("src/ui/start-quick-capture.tsx");
    const relative = [...graph].map((file) => path.relative(ROOT, file).replaceAll("\\", "/"));
    expect(main.indexOf('pathname === "/quick-capture"')).toBeLessThan(
      main.indexOf("isPackagedDesktopMainRenderer()"),
    );
    expect(relative).toContain("src/ui/views/QuickCapture.tsx");
    for (const forbidden of [
      "src/ui/desktop-runtime-config.ts",
      "src/ui/api/helpers.ts",
      "src/ui/api/direct-services.ts",
      "src/bootstrap-web.ts",
      "src/db/persistence.ts",
    ]) {
      expect(relative).not.toContain(forbidden);
    }
  });

  it("restores existing theme, diagnostics, performance, and native lifecycle startup after the gate", async () => {
    const start = await readFile(path.join(ROOT, "src/ui/start-application.tsx"), "utf8");
    expect(start).toContain('import "./themes/manager.js"');
    expect(start).toContain("installGlobalErrorHandlers()");
    expect(start).toContain('beginNamedPerfSpan("junban:startup")');
    expect(start).toContain("installNativeLifecycleEarly()");
  });
});
