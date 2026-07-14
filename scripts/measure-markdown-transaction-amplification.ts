import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type {
  MarkdownBackendOptions,
  MarkdownRefreshMetrics,
} from "../src/storage/markdown-backend.js";
import {
  reminderOccurrenceId,
  type ReminderOccurrenceRow,
  type TaskRow,
} from "../src/storage/interface.js";
import { serializeTaskFile, taskFilename } from "../src/storage/markdown-utils.js";
import { setDefaultLogLevel } from "../src/utils/logger.js";
import { MARKDOWN_RECOGNIZED_FILE_CEILING } from "../src/storage/markdown/capacity.js";
import {
  MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES,
  REMINDER_TERMINAL_AUDIT_MAX_ROWS,
} from "../src/storage/reminder-retention.js";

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
    creationIdentity: index === 0 ? "measure-create-identity" : null,
    creationFingerprint: index === 0 ? "measure-create-fingerprint" : null,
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

function representativeReminderHistory(): ReminderOccurrenceRow[] {
  return Array.from({ length: REMINDER_TERMINAL_AUDIT_MAX_ROWS }, (_, index) => {
    const scheduledAt = new Date(
      Date.parse("2026-04-14T00:00:00.000Z") + index * 60_000,
    ).toISOString();
    const taskId = `historical-${index % 500}`;
    return {
      id: reminderOccurrenceId(taskId, scheduledAt),
      taskId,
      scheduledAt,
      status: index % 2 === 0 ? ("delivered" as const) : ("cancelled" as const),
      claimOwner: null,
      claimExpiresAt: null,
      attempts: (index % 4) + 1,
      nextAttemptAt: scheduledAt,
      deliveredAt: index % 2 === 0 ? scheduledAt : null,
      deliveredChannel: index % 2 === 0 ? "desktop" : null,
      lastError: index % 2 === 0 ? null : "representative bounded historical failure",
      createdAt: scheduledAt,
      updatedAt: scheduledAt,
    };
  });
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
    // The stress fixture intentionally adds the two fixed reminder aggregates to the requested
    // task count. These existing-path writes remain legal even when 15,000 task files alone fill
    // the ordinary creator ceiling.
    if (result.recognizedFiles > result.tasks + 3) {
      throw new Error(`unexpected recognized Markdown files: ${result.recognizedFiles}`);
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
    if (
      result.medianSingleTaskReadUs > 250 ||
      result.medianCreationIdentityReadUs > 250 ||
      result.medianOperationReceiptReadUs > 250 ||
      result.medianListTasksMs > 100
    ) {
      throw new Error(
        `indexed read budget exceeded at ${result.tasks} tasks: target=${result.medianSingleTaskReadUs} us creation=${result.medianCreationIdentityReadUs} us receipt=${result.medianOperationReceiptReadUs} us list=${result.medianListTasksMs} ms`,
      );
    }
    if (result.medianTransactionMs > 1_000) {
      throw new Error(
        `single-task transaction latency exceeds 1,000 ms at ${result.tasks} tasks: ${result.medianTransactionMs} ms`,
      );
    }
    if (result.reminderAggregateBytes > MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES) {
      throw new Error(`reminder aggregate exceeded its hard byte bound at ${result.tasks} tasks`);
    }
    if (result.reminderHistoryRewriteCount !== 0) {
      throw new Error(`lease renewal rewrote reminder history at ${result.tasks} tasks`);
    }
    if (result.renewalJournalEntries > 4) {
      throw new Error(
        `lease renewal journal entry regression at ${result.tasks} tasks: ${result.renewalJournalEntries}`,
      );
    }
    if (result.renewalJournalPayloadBytes > result.reminderLeaseBytes * 1.25) {
      throw new Error(
        `lease renewal copied history-sized payload at ${result.tasks} tasks: ${result.renewalJournalPayloadBytes} bytes`,
      );
    }
    if (result.medianRenewalMs > 1_000) {
      throw new Error(
        `30-second lease renewal exceeds 1,000 ms at ${result.tasks} tasks: ${result.medianRenewalMs} ms`,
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
    const reminderPath = path.join(root, "_reminders.yaml");
    const leasePath = path.join(root, "_reminder_lease.yaml");
    fs.writeFileSync(
      reminderPath,
      JSON.stringify({ version: 2, occurrences: representativeReminderHistory() }),
      { mode: 0o600 },
    );
    fs.writeFileSync(
      leasePath,
      JSON.stringify({
        version: 1,
        lease: {
          scope: "global",
          ownerId: "measurement-owner",
          expiresAt: "2026-07-12T12:01:30.000Z",
          createdAt: NOW,
          updatedAt: NOW,
        },
      }),
      { mode: 0o600 },
    );
    const operationResultJson = JSON.stringify({ version: 1, hasValue: false });
    fs.writeFileSync(
      path.join(root, "_operation_receipts.json"),
      JSON.stringify({
        version: 1,
        prunedThroughIssuedAt: 0,
        updatedAt: NOW,
        receipts: [
          {
            operation: "tasks.update",
            identity: "junban-1.1.123456789012345678901",
            identityVersion: 1,
            issuedAt: 1,
            fingerprint: "a".repeat(64),
            state: "committed",
            resultJson: operationResultJson,
            resultBytes: new TextEncoder().encode(operationResultJson).byteLength,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      }),
      { mode: 0o600 },
    );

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
    const reminderHistoryBefore = fs.readFileSync(reminderPath);
    const reminderLeaseBytes = fs.statSync(leasePath).size;
    observed.length = 0;
    refreshes.length = 0;
    const renewalSamples: number[] = [];
    const renewalMetrics: Metrics[] = [];
    for (let sample = 1; sample <= 3; sample += 1) {
      const renewalNow = new Date(Date.parse(NOW) + sample * 30_000).toISOString();
      const renewalExpiry = new Date(Date.parse(renewalNow) + 90_000).toISOString();
      observed.length = 0;
      const started = performance.now();
      storage.renewReminderDeliveryLease("measurement-owner", renewalNow, renewalExpiry);
      renewalSamples.push(performance.now() - started);
      const metrics = observed.at(-1);
      if (!metrics) throw new Error(`missing renewal metrics at ${size} tasks`);
      renewalMetrics.push(metrics);
    }
    const reminderHistoryAfter = fs.readFileSync(reminderPath);
    const taskPath = path.join(
      root,
      "inbox",
      taskFilename("Representative task 0", "measure-000000"),
    );
    const targetBytes = fs.statSync(taskPath).size;
    const singleReadSamples: number[] = [];
    const creationIdentityReadSamples: number[] = [];
    const operationReceiptReadSamples: number[] = [];
    const listReadSamples: number[] = [];
    for (let sample = 0; sample < 25; sample += 1) {
      let started = performance.now();
      storage.getTask("measure-000000");
      singleReadSamples.push((performance.now() - started) * 1_000);
      started = performance.now();
      storage.getTaskByCreationIdentity("measure-create-identity");
      creationIdentityReadSamples.push((performance.now() - started) * 1_000);
      started = performance.now();
      storage.getOperationReceipt("tasks.update", "junban-1.1.123456789012345678901");
      operationReceiptReadSamples.push((performance.now() - started) * 1_000);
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
    const maximumRenewal = (key: keyof Metrics): number =>
      Math.max(...renewalMetrics.map((metrics) => metrics[key]));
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
      reminderHistoryRows: REMINDER_TERMINAL_AUDIT_MAX_ROWS,
      reminderAggregateBytes: reminderHistoryBefore.byteLength,
      reminderLeaseBytes,
      reminderHistoryRewriteCount: reminderHistoryBefore.equals(reminderHistoryAfter) ? 0 : 1,
      renewalJournalEntries: maximumRenewal("entries"),
      renewalJournalPayloadBytes: maximumRenewal("payloadBytes"),
      renewalJournalStateBytes: maximumRenewal("stateBytes"),
      medianRenewalMs: Number(percentile(renewalSamples, 0.5).toFixed(1)),
      maxRefreshParsedFiles: maximumRefresh("parsedFiles"),
      maxRefreshHashedFiles: maximumRefresh("hashedFiles"),
      medianRefreshMs: Number(
        percentile(
          refreshMetrics.map((sample) => sample.durationMs),
          0.5,
        ).toFixed(1),
      ),
      medianSingleTaskReadUs: Number(percentile(singleReadSamples, 0.5).toFixed(1)),
      medianCreationIdentityReadUs: Number(percentile(creationIdentityReadSamples, 0.5).toFixed(1)),
      medianOperationReceiptReadUs: Number(percentile(operationReceiptReadSamples, 0.5).toFixed(1)),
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
      operation:
        "update one task, perform indexed task/creation/receipt reads, and renew a constant-size owner lease every 30 seconds with 2,000 retained terminal reminder audits",
      accounting:
        "authenticated touched-path journal, split lease/history bytes, and recognized-file generation cache parse/hash counts",
      supportedRecognizedFileCeiling: MARKDOWN_RECOGNIZED_FILE_CEILING,
      budgets:
        "at 15,000 tasks plus reminder and receipt state: history unchanged by renewal, <=4 renewal journal entries, lease-sized renewal payload, <=1 changed file parsed/hashed, <=250 us task/creation-identity/receipt indexed read, <=100 ms list read, <=1000 ms median task/renewal transaction, <=2*sqrt(task-growth) latency growth, bounded journal state",
      regression:
        "passed: long-lived reminder history stays bounded and 30-second lease renewals write only constant-size lease state",
      results,
    },
    null,
    2,
  ),
);
