#!/usr/bin/env tsx

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const DOCS_INDEX = path.join(ROOT, "docs", "README.md");
const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx"]);

function readFile(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

function normalizePath(target: string): string {
  return target.replace(/\\/g, "/");
}

function collectMarkdownFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      results.push(...collectMarkdownFiles(fullPath));
      continue;
    }
    if (MARKDOWN_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }

  return results;
}

function extractOwnershipDocPaths(indexContents: string): string[] {
  const docPaths = new Set<string>();
  const lines = indexContents.split(/\r?\n/);

  for (const line of lines) {
    const matches = [...line.matchAll(/`([^`]+\.md)`/g)];
    for (const match of matches) {
      const raw = match[1];
      if (raw.startsWith("src/")) continue;
      docPaths.add(raw);
    }
  }

  return [...docPaths];
}

function validateOwnershipDocs(): string[] {
  const contents = readFile(DOCS_INDEX);
  const docPaths = extractOwnershipDocPaths(contents);
  const errors: string[] = [];

  for (const docPath of docPaths) {
    const absolute =
      docPath.startsWith("docs/") ||
      docPath.startsWith(".github/") ||
      docPath.startsWith(".agents/")
        ? path.resolve(ROOT, docPath)
        : !docPath.includes("/")
          ? path.resolve(ROOT, docPath)
          : path.resolve(path.dirname(DOCS_INDEX), docPath);
    if (!fs.existsSync(absolute)) {
      errors.push(`Missing documentation target from docs/README.md ownership map: ${docPath}`);
    }
  }

  return errors;
}

function normalizeTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim().replace(/^<|>$/g, "");
  return trimmed.split(/[?#]/, 1)[0];
}

function shouldValidateLink(target: string): boolean {
  if (!target || target.startsWith("#") || target.startsWith("//")) return false;
  return !/^[a-z][a-z\d+.-]*:/i.test(target);
}

function validateLocalTarget(
  filePath: string,
  relativeSource: string,
  rawTarget: string,
  kind: "markdown link" | "HTML target",
): string | null {
  const target = normalizeTarget(rawTarget);
  if (!shouldValidateLink(target)) return null;

  const resolved = path.resolve(path.dirname(filePath), target);
  if (!fs.existsSync(resolved)) {
    return `Broken ${kind} in ${relativeSource}: ${rawTarget}`;
  }

  return null;
}

function validateMarkdownLinks(markdownFiles: string[]): string[] {
  const errors: string[] = [];
  const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
  const htmlTargetRegex = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  const srcsetRegex = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

  for (const filePath of markdownFiles) {
    const contents = readFile(filePath);
    const relativeSource = normalizePath(path.relative(ROOT, filePath));

    for (const match of contents.matchAll(linkRegex)) {
      const error = validateLocalTarget(filePath, relativeSource, match[1], "markdown link");
      if (error) errors.push(error);
    }

    for (const match of contents.matchAll(htmlTargetRegex)) {
      const rawTarget = match[1] ?? match[2] ?? match[3];
      const error = validateLocalTarget(filePath, relativeSource, rawTarget, "HTML target");
      if (error) errors.push(error);
    }

    for (const match of contents.matchAll(srcsetRegex)) {
      const srcset = match[1] ?? match[2] ?? match[3];
      for (const candidate of srcset.split(",")) {
        const rawTarget = candidate.trim().split(/\s+/, 1)[0];
        const error = validateLocalTarget(filePath, relativeSource, rawTarget, "HTML target");
        if (error) errors.push(error);
      }
    }
  }

  return errors;
}

function main() {
  if (!fs.existsSync(DOCS_INDEX)) {
    console.error("docs/README.md not found");
    process.exit(1);
  }

  const agentsSkillsRoot = path.join(ROOT, ".agents", "skills");
  const markdownFiles = [
    ...collectMarkdownFiles(path.join(ROOT, "docs")),
    ...collectMarkdownFiles(path.join(ROOT, ".github")),
    ...(fs.existsSync(agentsSkillsRoot) ? collectMarkdownFiles(agentsSkillsRoot) : []),
    path.join(ROOT, "README.md"),
    path.join(ROOT, "CONTRIBUTING.md"),
    path.join(ROOT, "AGENTS.md"),
    path.join(ROOT, "CLAUDE.md"),
  ].filter((filePath, index, all) => all.indexOf(filePath) === index && fs.existsSync(filePath));

  const errors = [...validateOwnershipDocs(), ...validateMarkdownLinks(markdownFiles)];

  if (errors.length > 0) {
    console.error("Documentation checks failed:\n");
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  console.log(`Documentation checks passed for ${markdownFiles.length} markdown files.`);
}

main();
