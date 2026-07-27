import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import packageJson from "../../package.json";
import cliProcessConfig from "../../vitest.cli-process.config.js";
import vitestConfig from "../../vitest.config.js";

const CLI_PROCESS_SUITES = [
  "tests/cli/executable.test.ts",
  "tests/cli/tool-executable.test.ts",
] as const;

const REGULAR_PROJECTS = ["unit", "ui", "plugin-ui"] as const;

function unitProjectConfig(): {
  test?: {
    name?: string;
    exclude?: string[];
    include?: string[];
  };
} {
  const projects = vitestConfig.test?.projects;
  expect(Array.isArray(projects)).toBe(true);
  const unit = (projects as Array<{ test?: { name?: string } }>).find(
    (project) => project.test?.name === "unit",
  );
  expect(unit).toBeDefined();
  return unit as { test?: { name?: string; exclude?: string[]; include?: string[] } };
}

function scriptMentionsOnlyRegularProjects(script: string): void {
  for (const project of REGULAR_PROJECTS) {
    expect(script).toContain(`--project ${project}`);
  }
  expect(script).not.toContain("vitest.cli-process.config");
  expect(script).not.toMatch(/--project\s+cli(?:-process)?\b/);
}

describe("Vitest project scheduling", () => {
  it("keeps cold CLI process suites out of the ordinary unit project", () => {
    const unit = unitProjectConfig();
    const exclude = unit.test?.exclude ?? [];

    for (const suite of CLI_PROCESS_SUITES) {
      expect(exclude).toContain(suite);
    }

    const projectNames = (
      (vitestConfig.test?.projects ?? []) as Array<{ test?: { name?: string } }>
    )
      .map((project) => project.test?.name)
      .filter(Boolean);
    expect(projectNames).toEqual([...REGULAR_PROJECTS]);
  });

  it("runs cold CLI process suites only through the serial standalone config", () => {
    expect(cliProcessConfig.resolve?.alias).toMatchObject({
      "@": path.resolve(process.cwd(), "src"),
    });
    expect(cliProcessConfig.test?.globals).toBe(true);
    expect(cliProcessConfig.test?.restoreMocks).toBe(true);
    expect(cliProcessConfig.test?.include).toEqual([...CLI_PROCESS_SUITES]);
    expect(cliProcessConfig.test?.maxWorkers).toBe(1);
    expect(cliProcessConfig.test?.fileParallelism).toBe(false);
    expect(cliProcessConfig.test?.projects).toBeUndefined();

    const processConfigSource = fs.readFileSync(
      path.join(process.cwd(), "vitest.cli-process.config.ts"),
      "utf8",
    );
    expect(processConfigSource).not.toMatch(/\bprojects\s*:/);
  });

  it("builds the CLI once before the standalone process lane and keeps regular lanes separate", () => {
    const scripts = packageJson.scripts;

    expect(scripts["test:cli-process"]).toBe(
      "pnpm build:cli && vitest run --config vitest.cli-process.config.ts",
    );
    expect(scripts["test:cli-process"]).not.toMatch(/build:cli.*build:cli/);

    expect(scripts.test).toMatch(
      /^vitest run --project unit --project ui --project plugin-ui && pnpm test:cli-process$/,
    );
    scriptMentionsOnlyRegularProjects(scripts.test.split("&&")[0]!.trim());
    expect(scripts.test).toContain("pnpm test:cli-process");

    scriptMentionsOnlyRegularProjects(scripts["test:watch"]);
    expect(scripts["test:watch"]).toMatch(
      /^vitest --project unit --project ui --project plugin-ui$/,
    );

    expect(scripts["test:coverage"]).toMatch(/^pnpm test:cli-process && /);
    scriptMentionsOnlyRegularProjects(scripts["test:coverage"].split("&&")[1]!.trim());
    expect(scripts["test:coverage"]).toContain("--coverage");
    expect(scripts["test:coverage"]).toContain("--project unit");
    expect(scripts["test:coverage"]).toContain("--project ui");
    expect(scripts["test:coverage"]).toContain("--project plugin-ui");
  });
});
