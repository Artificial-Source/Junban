import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { MarkdownBackendOptions } from "../src/storage/markdown-backend.js";
import type { TaskRow } from "../src/storage/interface.js";
import { setDefaultLogLevel } from "../src/utils/logger.js";

setDefaultLogLevel("error");
const { MarkdownBackend } = await import("../src/storage/markdown-backend.js");

const NOW = "2026-07-12T12:00:00.000Z";
const DEFAULT_SIZES = [100, 500, 1_000];

type Metrics = Parameters<NonNullable<MarkdownBackendOptions["onTransactionMetrics"]>>[0];

function makeTask(index: number): TaskRow {
  return {
    id: `measure-${String(index).padStart(6, "0")}`,
    title: `Representative task ${index}`,
    description: `Representative Markdown transaction amplification payload for task ${index}.`,
    status: "pending",
    priority: index % 4 || null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: index,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function treeStats(root: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const visit = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(entryPath).size;
      }
    }
  };
  visit(root);
  return { files, bytes };
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
}

function parseSizes(): number[] {
  const values = process.argv
    .slice(2)
    .map(Number)
    .filter((value) => Number.isInteger(value) && value > 0);
  return values.length > 0 ? values : DEFAULT_SIZES;
}

function assertBounded(results: Array<Record<string, number>>): void {
  for (const result of results) {
    if (result.journalEntries > 4) {
      throw new Error(
        `journal entry regression at ${result.tasks} tasks: ${result.journalEntries}`,
      );
    }
    if (result.journalPayloadBytes > result.targetTaskBytes * 1.25) {
      throw new Error(
        `journal payload regression at ${result.tasks} tasks: ${result.journalPayloadBytes} bytes`,
      );
    }
  }
  const stateBytes = results.map((result) => result.journalStateBytes);
  const smallest = Math.min(...stateBytes);
  const largest = Math.max(...stateBytes);
  if (largest > smallest * 1.25 + 256) {
    throw new Error(
      `journal state scales with vault size: smallest=${smallest} bytes largest=${largest} bytes`,
    );
  }
  if (new Set(results.map((result) => result.journalEntries)).size !== 1) {
    throw new Error(`journal entry count changed with vault size`);
  }
}

const results: Array<Record<string, number>> = [];
for (const size of parseSizes()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-${size}-`));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-state-${size}-`));
  const previousState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    const observed: Metrics[] = [];
    const storage = new MarkdownBackend(root, true, {
      onTransactionMetrics: (metrics) => observed.push(metrics),
    });
    storage.initialize();
    storage.runInTransaction(() => {
      for (let index = 0; index < size; index += 1) storage.insertTask(makeTask(index));
    });

    // These deliberately inflate the vault and must never enter a one-task journal.
    fs.mkdirSync(path.join(root, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(root, "attachments", "unrelated.bin"), Buffer.alloc(64 * 1024, 7));
    fs.mkdirSync(path.join(root, ".git", "objects"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".git", "objects", "unrelated.bin"),
      Buffer.alloc(64 * 1024, 9),
    );

    const before = treeStats(root);
    const taskPath = path.join(
      root,
      "inbox",
      fs.readdirSync(path.join(root, "inbox")).find((entry) => entry.endsWith("-000000.md"))!,
    );
    const targetBytes = fs.statSync(taskPath).size;
    const samples: number[] = [];
    const transactionMetrics: Metrics[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      observed.length = 0;
      const started = performance.now();
      storage.runInTransaction(() => {
        storage.updateTask("measure-000000", {
          title: `Representative task 0 revision ${sample}`,
          updatedAt: NOW,
        });
      });
      samples.push(performance.now() - started);
      const metrics = observed.at(-1);
      if (!metrics) throw new Error(`missing transaction metrics at ${size} tasks`);
      transactionMetrics.push(metrics);
    }

    const maximum = (key: keyof Metrics): number =>
      Math.max(...transactionMetrics.map((metrics) => metrics[key]));
    results.push({
      tasks: size,
      vaultFiles: before.files,
      vaultBytes: before.bytes,
      targetTaskBytes: targetBytes,
      journalEntries: maximum("entries"),
      journalPayloadBytes: maximum("payloadBytes"),
      journalStateBytes: maximum("stateBytes"),
      journalStateByteAmplification: Number((maximum("stateBytes") / targetBytes).toFixed(1)),
      medianTransactionMs: Number(percentile(samples, 0.5).toFixed(1)),
      maxTransactionMs: Number(Math.max(...samples).toFixed(1)),
    });
  } finally {
    if (previousState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousState;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
}

assertBounded(results);
console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      samplesPerSize: 3,
      operation: "rename/update one task inside runInTransaction",
      accounting: "authenticated journal payload/state for only the touched task paths",
      regression: "passed: journal entries and bytes remain bounded as vault size grows",
      results,
    },
    null,
    2,
  ),
);
