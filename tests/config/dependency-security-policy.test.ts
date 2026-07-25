import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

type PnpmLockfile = {
  overrides: Record<string, string>;
  patchedDependencies: Record<string, { path: string }>;
  packages: Record<string, unknown>;
  snapshots: Record<string, { dependencies?: Record<string, string> }>;
};

type PackageManifest = {
  devDependencies?: Record<string, string>;
  pnpm?: {
    overrides?: Record<string, string>;
    patchedDependencies?: Record<string, string>;
  };
};

const root = process.cwd();
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
) as PackageManifest;
const lockfile = parse(fs.readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8")) as PnpmLockfile;

describe("dependency security policy", () => {
  it("forces the patched official brace-expansion release through every dependency", () => {
    expect(packageManifest.pnpm?.overrides).toMatchObject({ "brace-expansion": "5.0.8" });
    expect(
      Object.keys(packageManifest.pnpm?.overrides ?? {}).filter((name) =>
        name.startsWith("brace-expansion"),
      ),
    ).toEqual(["brace-expansion"]);
    expect(lockfile.overrides["brace-expansion"]).toBe("5.0.8");
    expect(
      Object.keys(lockfile.packages).filter((name) => name.startsWith("brace-expansion@")),
    ).toEqual(["brace-expansion@5.0.8"]);

    for (const [name, snapshot] of Object.entries(lockfile.snapshots).filter(([name]) =>
      name.startsWith("minimatch@"),
    )) {
      expect(snapshot.dependencies?.["brace-expansion"], name).toBe("5.0.8");
    }
  });

  it("keeps the versioned minimatch v3 CommonJS compatibility patch", () => {
    const patch = "patches/minimatch@3.1.5.patch";

    expect(packageManifest.pnpm?.patchedDependencies).toEqual({ "minimatch@3.1.5": patch });
    expect(lockfile.patchedDependencies).toMatchObject({ "minimatch@3.1.5": { path: patch } });
    expect(fs.readFileSync(path.join(root, patch), "utf8")).toContain(
      "typeof braceExpansion === 'function' ? braceExpansion : braceExpansion.expand",
    );
  });

  it("keeps ESLint's legacy minimatch glob behavior with brace-expansion v5", () => {
    const require = createRequire(import.meta.url);
    const eslintManifest = require.resolve("eslint/package.json");
    const minimatch = require(
      require.resolve("minimatch", { paths: [path.dirname(eslintManifest)] }),
    ) as (path: string, pattern: string) => boolean;

    expect(minimatch("src/ui/App.tsx", "src/**/*.{ts,tsx}")).toBe(true);
    expect(minimatch("src/ui/App.css", "src/**/*.{ts,tsx}")).toBe(false);
    expect(
      minimatch("tests/config/dependency-security-policy.test.ts", "tests/{config,ui}/**/*.ts"),
    ).toBe(true);
  });

  it("keeps structured-clone at the compatible CWE-502 remediation floor", () => {
    const structuredClonePackages = Object.keys(lockfile.packages).filter((name) =>
      name.startsWith("@ungap/structured-clone@"),
    );

    expect(structuredClonePackages).toEqual(["@ungap/structured-clone@1.3.3"]);
    expect(lockfile.snapshots["@ungap/structured-clone@1.3.3"]).toEqual({});
    expect(
      lockfile.snapshots["mdast-util-to-hast@13.2.1"]?.dependencies?.["@ungap/structured-clone"],
    ).toBe("1.3.3");
    expect(JSON.stringify(lockfile)).not.toContain("@ungap/structured-clone@1.3.0");
  });

  it("does not retain the deprecated tar stub types", () => {
    expect(packageManifest.devDependencies?.["@types/tar"]).toBeUndefined();
    expect(JSON.stringify(lockfile)).not.toContain("@types/tar");
  });
});
