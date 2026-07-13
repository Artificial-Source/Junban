import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { MarkdownBackend } from "../src/storage/markdown-backend.js";
import type { TaskRow } from "../src/storage/interface.js";
import { setDefaultLogLevel } from "../src/utils/logger.js";

setDefaultLogLevel("error");

const NOW = "2026-07-12T12:00:00.000Z";
const DEFAULT_SIZES = [100, 500, 1_000];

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

const results: Array<Record<string, number>> = [];
for (const size of parseSizes()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-${size}-`));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-state-${size}-`));
  const previousState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    const storage = new MarkdownBackend(root);
    storage.initialize();
    storage.runInTransaction(() => {
      for (let index = 0; index < size; index += 1) storage.insertTask(makeTask(index));
    });

    const before = treeStats(root);
    const taskPath = path.join(
      root,
      "inbox",
      fs.readdirSync(path.join(root, "inbox")).find((entry) => entry.endsWith("-000000.md"))!,
    );
    const targetBytes = fs.statSync(taskPath).size;
    const samples: number[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      const started = performance.now();
      storage.runInTransaction(() => {
        storage.updateTask("measure-000000", {
          title: `Representative task 0 revision ${sample}`,
          updatedAt: NOW,
        });
      });
      samples.push(performance.now() - started);
    }

    results.push({
      tasks: size,
      vaultFiles: before.files,
      vaultBytes: before.bytes,
      targetTaskBytes: targetBytes,
      fullSnapshotByteAmplification: Number((before.bytes / targetBytes).toFixed(1)),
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

console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      samplesPerSize: 3,
      operation: "update one task inside runInTransaction",
      accounting: "vault bytes copied into the full-tree recovery snapshot / target task bytes",
      results,
    },
    null,
    2,
  ),
);
