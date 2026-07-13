import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type {
  MarkdownBackendOptions,
  MarkdownRefreshMetrics,
} from "../src/storage/markdown-backend.js";
import type { TaskRow } from "../src/storage/interface.js";
import { serializeTaskFile, taskFilename } from "../src/storage/markdown-utils.js";
import { setDefaultLogLevel } from "../src/utils/logger.js";
import { MARKDOWN_RECOGNIZED_FILE_CEILING } from "../src/storage/markdown/capacity.js";

setDefaultLogLevel("error");
const { MarkdownBackend } = await import("../src/storage/markdown-backend.js");

const NOW = "2026-07-12T12:00:00.000Z";
const DEFAULT_SIZES = [100, 500, 1_000, 5_000, MARKDOWN_RECOGNIZED_FILE_CEILING];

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

function assertBudgets(results: Array<Record<string, number>>): void {
  for (const result of results) {
    if (result.recognizedFiles > MARKDOWN_RECOGNIZED_FILE_CEILING) {
      throw new Error(
        `measurement exceeded the supported Markdown ceiling: ${result.recognizedFiles}`,
      );
    }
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
    if (result.maxRefreshParsedFiles > 1 || result.maxRefreshHashedFiles > 1) {
      throw new Error(
        `changed-file cache regression at ${result.tasks} tasks: parsed=${result.maxRefreshParsedFiles} hashed=${result.maxRefreshHashedFiles}`,
      );
    }
    if (result.medianSingleTaskReadUs > 250 || result.medianListTasksMs > 100) {
      throw new Error(
        `task read budget exceeded at ${result.tasks} tasks: target=${result.medianSingleTaskReadUs} us list=${result.medianListTasksMs} ms`,
      );
    }
    if (result.medianTransactionMs > 1_000) {
      throw new Error(
        `single-task transaction latency exceeds 1,000 ms at ${result.tasks} tasks: ${result.medianTransactionMs} ms`,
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

  if (results.length > 1) {
    const smallest = results.reduce((left, right) => (left.tasks < right.tasks ? left : right));
    const largest = results.reduce((left, right) => (left.tasks > right.tasks ? left : right));
    const taskGrowth = largest.tasks / smallest.tasks;
    const latencyGrowth = largest.medianTransactionMs / Math.max(smallest.medianTransactionMs, 1);
    const allowedLatencyGrowth = Math.max(4, Math.sqrt(taskGrowth) * 2);
    if (latencyGrowth >= allowedLatencyGrowth) {
      throw new Error(
        `single-task refresh latency is not sublinear enough: tasks grew ${taskGrowth.toFixed(1)}x, latency grew ${latencyGrowth.toFixed(1)}x (budget ${allowedLatencyGrowth.toFixed(1)}x)`,
      );
    }
  }
}

const results: Array<Record<string, number>> = [];
for (const size of parseSizes()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-${size}-`));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-amplification-state-${size}-`));
  const previousState = process.env.XDG_STATE_HOME;
  const previousLocalAppData = process.env.LOCALAPPDATA;
  process.env.XDG_STATE_HOME = state;
  process.env.LOCALAPPDATA = state;
  try {
    const inboxPath = path.join(root, "inbox");
    fs.mkdirSync(inboxPath, { recursive: true, mode: 0o700 });
    for (let index = 0; index < size; index += 1) {
      const task = makeTask(index);
      fs.writeFileSync(
        path.join(inboxPath, taskFilename(task.title, task.id)),
        serializeTaskFile(task, task.title, task.description, []),
        { mode: 0o600 },
      );
    }

    const observed: Metrics[] = [];
    const refreshes: MarkdownRefreshMetrics[] = [];
    const storage = new MarkdownBackend(root, true, {
      onTransactionMetrics: (metrics) => observed.push(metrics),
      onRefreshMetrics: (metrics) => refreshes.push(metrics),
    });
    storage.initialize();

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
      taskFilename("Representative task 0", "measure-000000"),
    );
    const targetBytes = fs.statSync(taskPath).size;
    const singleReadSamples: number[] = [];
    const listReadSamples: number[] = [];
    for (let sample = 0; sample < 25; sample += 1) {
      let started = performance.now();
      storage.getTask("measure-000000");
      singleReadSamples.push((performance.now() - started) * 1_000);
      started = performance.now();
      storage.listTasks();
      listReadSamples.push(performance.now() - started);
    }

    observed.length = 0;
    refreshes.length = 0;
    const samples: number[] = [];
    const transactionMetrics: Metrics[] = [];
    const refreshMetrics: MarkdownRefreshMetrics[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      observed.length = 0;
      refreshes.length = 0;
      const started = performance.now();
      storage.runInTransaction(() => {
        storage.updateTask("measure-000000", {
          priority: (sample % 3) + 1,
          updatedAt: NOW,
        });
      });
      samples.push(performance.now() - started);
      const metrics = observed.at(-1);
      const refresh = refreshes.at(-1);
      if (!metrics || !refresh) throw new Error(`missing storage metrics at ${size} tasks`);
      transactionMetrics.push(metrics);
      refreshMetrics.push(refresh);
    }

    const maximum = (key: keyof Metrics): number =>
      Math.max(...transactionMetrics.map((metrics) => metrics[key]));
    const maximumRefresh = (key: keyof MarkdownRefreshMetrics): number =>
      Math.max(...refreshMetrics.map((metrics) => metrics[key] as number));
    results.push({
      tasks: size,
      vaultFiles: before.files,
      vaultBytes: before.bytes,
      targetTaskBytes: targetBytes,
      journalEntries: maximum("entries"),
      journalPayloadBytes: maximum("payloadBytes"),
      journalStateBytes: maximum("stateBytes"),
      journalStateByteAmplification: Number((maximum("stateBytes") / targetBytes).toFixed(1)),
      recognizedFiles: maximumRefresh("recognizedFiles"),
      maxRefreshParsedFiles: maximumRefresh("parsedFiles"),
      maxRefreshHashedFiles: maximumRefresh("hashedFiles"),
      medianRefreshMs: Number(
        percentile(
          refreshMetrics.map((sample) => sample.durationMs),
          0.5,
        ).toFixed(1),
      ),
      medianSingleTaskReadUs: Number(percentile(singleReadSamples, 0.5).toFixed(1)),
      medianListTasksMs: Number(percentile(listReadSamples, 0.5).toFixed(1)),
      medianTransactionMs: Number(percentile(samples, 0.5).toFixed(1)),
      maxTransactionMs: Number(Math.max(...samples).toFixed(1)),
    });
  } finally {
    if (previousState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousState;
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
}

assertBudgets(results);
console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      samplesPerSize: 3,
      readSamplesPerSize: 25,
      operation: "update one task inside runInTransaction after a cached initialization",
      accounting:
        "authenticated touched-path journal plus recognized-file generation cache parse/hash counts",
      supportedRecognizedFileCeiling: MARKDOWN_RECOGNIZED_FILE_CEILING,
      budgets:
        "at the <=15000 recognized-file ceiling: <=1 changed file parsed/hashed, <=250 us target read, <=100 ms list read, <=1000 ms median transaction, <=2*sqrt(task-growth) latency growth, bounded journal state",
      regression:
        "passed: the supported ceiling remains inside the transaction budget while changed-file parsing and journal state stay bounded",
      results,
    },
    null,
    2,
  ),
);
