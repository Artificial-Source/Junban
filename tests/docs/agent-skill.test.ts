import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(".");
const skillDir = path.join(root, ".agents", "skills", "junban");
const skillPath = path.join(skillDir, "SKILL.md");
const cliRefPath = path.join(skillDir, "references", "cli.md");
const mcpRefPath = path.join(skillDir, "references", "mcp.md");

function read(relativeOrAbsolute: string): string {
  const absolute = path.isAbsolute(relativeOrAbsolute)
    ? relativeOrAbsolute
    : path.join(root, relativeOrAbsolute);
  return fs.readFileSync(absolute, "utf8");
}

function collectMarkdownFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectMarkdownFiles(entryPath);
    return entry.isFile() && entry.name.endsWith(".md") ? [entryPath] : [];
  });
}

function parseFrontmatter(contents: string): Record<string, string> {
  expect(contents.startsWith("---\n")).toBe(true);
  const end = contents.indexOf("\n---\n", 4);
  expect(end).toBeGreaterThan(0);
  const block = contents.slice(4, end);
  const fields: Record<string, string> = {};
  let currentKey: string | null = null;
  let currentValue: string[] = [];

  const flush = () => {
    if (!currentKey) return;
    fields[currentKey] = currentValue.join("\n").trim();
    currentKey = null;
    currentValue = [];
  };

  for (const line of block.split("\n")) {
    const match = /^(name|description):\s*(.*)$/.exec(line);
    if (match) {
      flush();
      currentKey = match[1];
      const remainder = match[2];
      if (remainder === ">" || remainder === ">-") {
        currentValue = [];
      } else {
        currentValue = [remainder.replace(/^['"]|['"]$/g, "")];
      }
      continue;
    }
    if (currentKey && (line.startsWith("  ") || line.startsWith("\t"))) {
      currentValue.push(line.trim());
      continue;
    }
    if (line.trim() === "" && currentKey) {
      currentValue.push("");
      continue;
    }
    flush();
  }
  flush();
  return fields;
}

describe("junban agent skill package", () => {
  it("ships valid frontmatter, name, and progressive references", () => {
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.existsSync(cliRefPath)).toBe(true);
    expect(fs.existsSync(mcpRefPath)).toBe(true);

    const skill = read(skillPath);
    const frontmatter = parseFrontmatter(skill);

    expect(frontmatter.name).toBe("junban");
    expect(frontmatter.description).toBeTruthy();
    expect(frontmatter.description.length).toBeGreaterThan(40);
    expect(frontmatter.description.toLowerCase()).toMatch(/cli/);
    expect(frontmatter.description.toLowerCase()).toMatch(/mcp/);

    // Progressive disclosure links must resolve inside the package.
    expect(skill).toContain("references/cli.md");
    expect(skill).toContain("references/mcp.md");
    expect(skill).toMatch(/\[references\/cli\.md\]\(references\/cli\.md\)/);
    expect(skill).toMatch(/\[references\/mcp\.md\]\(references\/mcp\.md\)/);
  });

  it("resolves every local Markdown link from a standalone installed copy", () => {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "junban-skill-install-"));
    const installedSkill = path.join(temporaryRoot, "junban");

    try {
      fs.cpSync(skillDir, installedSkill, { recursive: true });
      const installedRoot = `${path.resolve(installedSkill)}${path.sep}`;

      for (const markdownPath of collectMarkdownFiles(installedSkill)) {
        const contents = fs.readFileSync(markdownPath, "utf8");
        for (const match of contents.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
          const rawTarget = match[1].trim().replace(/^<|>$/g, "");
          if (!rawTarget || rawTarget.startsWith("#") || /^[a-z][a-z\d+.-]*:/i.test(rawTarget)) {
            continue;
          }

          const localTarget = rawTarget.split(/[?#]/, 1)[0];
          const resolved = path.resolve(path.dirname(markdownPath), localTarget);
          expect(
            `${resolved}${path.sep}`.startsWith(installedRoot) ||
              resolved === path.resolve(installedSkill),
            `link escapes installed skill: ${rawTarget} in ${markdownPath}`,
          ).toBe(true);
          expect(fs.existsSync(resolved), `broken installed-skill link: ${rawTarget}`).toBe(true);
        }
      }
    } finally {
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }

    expect(fs.existsSync(temporaryRoot)).toBe(false);
  });

  it("teaches shared safety and contract phrases without freezing tool counts", () => {
    const skill = read(skillPath);
    const cli = read(cliRefPath);
    const mcp = read(mcpRefPath);
    const combined = `${skill}\n${cli}\n${mcp}`;

    const requiredPhrases = [
      "junban-tool-catalog",
      "tool call",
      "input-json",
      "YYYY-MM-DD",
      "stderr",
      "stdout",
      "dynamic-plugin-tool",
      "origin",
      "pnpm --dir",
      "API token",
      "Tailscale",
      "packaged",
      "DB_PATH",
    ];

    for (const phrase of requiredPhrases) {
      expect(combined.includes(phrase), `missing phrase: ${phrase}`).toBe(true);
    }

    // UTC today semantics for MCP; process-local for CLI.
    expect(mcp.toLowerCase()).toMatch(/utc/);
    expect(cli.toLowerCase()).toMatch(/process-local|local calendar/);

    // Exact fallback remains authoritative.
    expect(cli).toMatch(/exact raw name|raw-name|tool call <raw/);

    // No brittle hardcoded catalog sizes in the skill package.
    expect(combined).not.toMatch(/\b38\s+tools\b/i);
    expect(combined).not.toMatch(/exactly\s+\d+\s+tools/i);

    // Tokens must not appear as example secret values in URLs.
    expect(combined).not.toMatch(/[?&](api)?token=/i);
    expect(combined.toLowerCase()).toMatch(/never put api tokens in urls|tokens in urls/i);
  });

  it("is linked from public README and docs index", () => {
    const readme = read("README.md");
    const docsIndex = read("docs/README.md");
    const cliDoc = read("docs/backend/CLI.md");
    const mcpDoc = read("docs/backend/MCP.md");

    expect(readme).toContain(".agents/skills/junban");
    expect(readme).toContain("npx skills add Artificial-Source/Junban@junban");
    expect(docsIndex).toContain(".agents/skills/junban");
    expect(cliDoc).toMatch(/junban tools|tool call|junban-tool-catalog/);
    expect(mcpDoc).toMatch(/\.agents\/skills\/junban|Agent skill|shared ToolRegistry/);
  });
});
