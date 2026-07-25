import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

type DependabotGroup = {
  "dependency-type": "development" | "production";
  patterns: string[];
  "exclude-patterns"?: string[];
  "update-types": string[];
};

type DependabotIgnore = {
  "dependency-name": string;
  "update-types": string[];
};

type DependabotUpdate = {
  "package-ecosystem": string;
  directory: string;
  "target-branch": string;
  schedule: { interval: string; day: string };
  "open-pull-requests-limit": number;
  groups?: Record<string, DependabotGroup>;
  ignore?: DependabotIgnore[];
};

type DependabotConfig = { version: number; updates: DependabotUpdate[] };

function matchesPattern(name: string, pattern: string): boolean {
  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${expression}$`).test(name);
}

function matchesGroup(
  name: string,
  dependencyType: DependabotGroup["dependency-type"],
  group: DependabotGroup,
): boolean {
  return (
    group["dependency-type"] === dependencyType &&
    group.patterns.some((pattern) => matchesPattern(name, pattern)) &&
    !group["exclude-patterns"]?.some((pattern) => matchesPattern(name, pattern))
  );
}

describe("Dependabot configuration", () => {
  const config = parse(
    fs.readFileSync(path.join(process.cwd(), ".github", "dependabot.yml"), "utf8"),
  ) as DependabotConfig;

  it("parses the supported ecosystem schedule and pull request policy", () => {
    expect(config.version).toBe(2);
    expect(config.updates).toHaveLength(3);

    expect(
      config.updates.map((update) => ({
        ecosystem: update["package-ecosystem"],
        directory: update.directory,
        limit: update["open-pull-requests-limit"],
      })),
    ).toEqual([
      { ecosystem: "npm", directory: "/", limit: 10 },
      { ecosystem: "github-actions", directory: "/", limit: 5 },
      { ecosystem: "cargo", directory: "/src-tauri", limit: 5 },
    ]);

    for (const update of config.updates) {
      expect(update["target-branch"]).toBe("developer");
      expect(update.schedule).toEqual({ interval: "weekly", day: "monday" });
    }
  });

  it("separates npm production and development minor/patch groups", () => {
    const npm = config.updates.find((update) => update["package-ecosystem"] === "npm");
    expect(npm?.groups).toBeDefined();

    const groups = npm!.groups!;
    expect(groups["production-deps"]["dependency-type"]).toBe("production");
    expect(groups["lint-and-format"]["dependency-type"]).toBe("development");
    expect(groups.test["dependency-type"]).toBe("development");
    expect(groups["development-tooling"]["dependency-type"]).toBe("development");

    for (const group of Object.values(groups)) {
      expect(group["update-types"]).toEqual(["minor", "patch"]);
    }
  });

  it("defers only explicitly tracked npm majors while leaving current-major fixes eligible", () => {
    const npm = config.updates.find((update) => update["package-ecosystem"] === "npm")!;

    expect(npm.ignore).toEqual([
      { "dependency-name": "eslint", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "@eslint/js", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "typescript", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "jsdom", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "@types/node", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "lint-staged", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "zod", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "better-sqlite3", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "commander", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "concurrently", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "lucide-react", "update-types": ["version-update:semver-major"] },
      {
        "dependency-name": "@testing-library/jest-dom",
        "update-types": ["version-update:semver-major"],
      },
      {
        "dependency-name": "@huggingface/transformers",
        "update-types": ["version-update:semver-major"],
      },
    ]);
  });

  it("keeps sensitive, release, and UI compiler packages individually reviewable", () => {
    const groups = config.updates.find((update) => update["package-ecosystem"] === "npm")!.groups!;

    expect(groups["production-deps"]["exclude-patterns"]).toEqual(
      expect.arrayContaining([
        "@anthropic-ai/sdk",
        "openai",
        "onnxruntime-web",
        "chrono-node",
        "@tanstack/react-virtual",
        "framer-motion",
      ]),
    );
    expect(groups["development-tooling"]["exclude-patterns"]).toEqual(
      expect.arrayContaining(["@tauri-apps/cli", "tailwindcss", "@tailwindcss/*"]),
    );
  });

  it("keeps Vitest together and leaves no broad-group overlap for representative dependencies", () => {
    const groups = config.updates.find((update) => update["package-ecosystem"] === "npm")!.groups!;

    expect(groups.test.patterns).toEqual(expect.arrayContaining(["vitest", "@vitest/*"]));

    const cases: Array<{
      name: string;
      type: DependabotGroup["dependency-type"];
      expectedGroups: string[];
    }> = [
      { name: "@dnd-kit/core", type: "production", expectedGroups: ["production-deps"] },
      { name: "@anthropic-ai/sdk", type: "production", expectedGroups: [] },
      { name: "eslint", type: "development", expectedGroups: ["lint-and-format"] },
      { name: "@playwright/test", type: "development", expectedGroups: ["test"] },
      { name: "vitest", type: "development", expectedGroups: ["test"] },
      { name: "@vitest/coverage-v8", type: "development", expectedGroups: ["test"] },
      { name: "vite", type: "development", expectedGroups: ["development-tooling"] },
      { name: "@tauri-apps/cli", type: "development", expectedGroups: [] },
      { name: "tailwindcss", type: "development", expectedGroups: [] },
      { name: "@tailwindcss/vite", type: "development", expectedGroups: [] },
    ];

    for (const { name, type, expectedGroups } of cases) {
      expect(
        Object.entries(groups)
          .filter(([, group]) => matchesGroup(name, type, group))
          .map(([identifier]) => identifier),
      ).toEqual(expectedGroups);
    }
  });
});
