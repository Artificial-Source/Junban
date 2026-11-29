#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const js = /\.[cm]?js$/i;
const webSource = /\.(?:html|[cm]?js)$/i;
const qaPath =
  /(?:tests\/harness\/|\b(?:Phase2TaskDetailVisualFixture|Phase6VisualRoot|Phase7VisualRoot|Phase6SettingsAiScene|Phase6SettingsVoiceScene|phase6FixtureData|LocalVoiceAcceptanceRoot|runLocalVoiceAcceptance|phase6LocalVoiceAcceptance|phase[67]VisualFixture|visualFixture|aiFixture|voiceFixture)[./-]|\bui\/(?:ai\/phase6\/|plugins\/phase7\/|voice\/(?:acceptance\/|fixtures\.)))/i;
const qaSourceMarkers = [
  /Junban QA Harness/i,
  /__JUNBAN_QA__|__junbanLocalVoiceAcceptance|localVoiceAcceptance|data-local-voice-acceptance/,
  /visual-fixture|phase2-detail-fixture|phase2-legacy-today-fixture|phase-6-local-voice/i,
  /["'`]settings-(?:ai|voice)["'`]|settings-ai-(?:unconfigured|configured-masked)-desktop|settings-voice-(?:defaults|cloud)-desktop/i,
  /phase[67]-scene-root|local-voice-acceptance-(?:root|run|progress|report)/i,
  /ai-conversation-tools-desktop-light|focused-task-launch-desktop-light|settings-extensions-main-desktop-light/i,
  /Fixture mode|Publish plugin author guide|I found three open documentation tasks/i,
  /Failed to load plugin registry: Plugin registry is temporarily unavailable/i,
];

function requireFile(file) {
  const stat = statSync(join(dist, file), { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`Missing release artifact: ${file} (run pnpm build)`);
  return stat;
}

function assertNoQaPath(file) {
  if (qaPath.test(file)) throw new Error(`QA module in production graph: ${file}`);
}

function walk(manifest, roots, includeDynamic) {
  const seen = new Set();
  const files = new Set();
  const pending = [...roots];
  while (pending.length > 0) {
    const key = pending.pop();
    if (seen.has(key)) continue;
    const entry = manifest[key];
    if (!entry?.file) throw new Error(`Missing manifest entry: ${key}`);
    seen.add(key);
    assertNoQaPath(key);
    if (entry.src) assertNoQaPath(entry.src);
    for (const file of [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]) {
      assertNoQaPath(file);
      requireFile(file);
      files.add(file);
    }
    pending.push(...(entry.imports ?? []));
    if (includeDynamic) pending.push(...(entry.dynamicImports ?? []));
  }
  return files;
}

function summarize(files) {
  let count = 0;
  let bytes = 0;
  for (const file of files) {
    if (!js.test(file)) continue;
    count += 1;
    bytes += requireFile(file).size;
  }
  return `${count} JS files / ${bytes} bytes`;
}

function checkRelease() {
  const manifestFile = ".vite/manifest.json";
  requireFile(manifestFile);
  requireFile("index.html");
  const manifest = JSON.parse(readFileSync(join(dist, manifestFile), "utf8"));
  const index = readFileSync(join(dist, "index.html"), "utf8");
  const entry = manifest["index.html"];
  if (!entry?.isEntry || !index.includes("<title>Junban - Task Management</title>")) {
    throw new Error("dist/index.html is not the production Vite entry");
  }
  const moduleScripts = [...index.matchAll(/<script\b[^>]*>/gi)]
    .filter(([tag]) => /\btype=["']module["']/i.test(tag))
    .map(([tag]) => tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]);
  if (!moduleScripts.includes(`/${entry.file}`)) {
    throw new Error("dist/index.html does not load the production manifest entry");
  }

  const roots = Object.keys(manifest).filter((key) => manifest[key].isEntry);
  const reachable = walk(manifest, roots, true);
  const startup = walk(manifest, ["index.html"], false);

  // Workers and copied public scripts are not necessarily represented in the Vite manifest.
  for (const file of readdirSync(dist, { recursive: true })) {
    if (!webSource.test(file)) continue;
    assertNoQaPath(file.replaceAll("\\", "/"));
    const source = readFileSync(join(dist, file), "utf8");
    const marker = qaSourceMarkers.find((pattern) => pattern.test(source));
    if (marker) throw new Error(`QA-only marker ${marker} in production artifact: ${file}`);
  }

  console.log(`Production entry (static imports): ${summarize(startup)}`);
  console.log(
    `Production graph (${roots.length} entry roots, including dynamic imports): ${summarize(reachable)}`,
  );
}

try {
  checkRelease();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
