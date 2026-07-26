import { MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES } from "../src/storage/reminder-retention.js";

export const MARKDOWN_TRANSACTION_SAMPLES_PER_SIZE = 5;
export const MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS = 1_500;
export const MARKDOWN_TRANSACTION_GROWTH_BASE_TASKS = 5_000;
export const MARKDOWN_TRANSACTION_GROWTH_TARGET_TASKS = 15_000;
export const MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO = 4;

export interface MarkdownTransactionBudgetResult {
  tasks: number;
  recognizedFiles: number;
  targetTaskBytes: number;
  journalEntries: number;
  journalPayloadBytes: number;
  journalStateBytes: number;
  maxRefreshParsedFiles: number;
  maxRefreshHashedFiles: number;
  medianSingleTaskReadUs: number;
  medianCreationIdentityReadUs: number;
  medianOperationReceiptReadUs: number;
  medianListTasksMs: number;
  medianTransactionMs: number;
  reminderAggregateBytes: number;
  reminderLeaseBytes: number;
  reminderHistoryRewriteCount: number;
  renewalJournalEntries: number;
  renewalJournalPayloadBytes: number;
  medianRenewalMs: number;
}

export function assertMarkdownTransactionBudgets(
  results: readonly MarkdownTransactionBudgetResult[],
): void {
  const growthBaseRows = results.filter(
    (result) => result.tasks === MARKDOWN_TRANSACTION_GROWTH_BASE_TASKS,
  );
  const growthTargetRows = results.filter(
    (result) => result.tasks === MARKDOWN_TRANSACTION_GROWTH_TARGET_TASKS,
  );
  if (growthBaseRows.length !== 1 || growthTargetRows.length !== 1) {
    throw new Error(
      `canonical Markdown transaction growth rows must include exactly one ${MARKDOWN_TRANSACTION_GROWTH_BASE_TASKS.toLocaleString("en-US")}-task row and exactly one ${MARKDOWN_TRANSACTION_GROWTH_TARGET_TASKS.toLocaleString("en-US")}-task row; found ${MARKDOWN_TRANSACTION_GROWTH_BASE_TASKS.toLocaleString("en-US")}=${growthBaseRows.length}, ${MARKDOWN_TRANSACTION_GROWTH_TARGET_TASKS.toLocaleString("en-US")}=${growthTargetRows.length}`,
    );
  }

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
    if (result.medianTransactionMs > MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS) {
      throw new Error(
        `single-task transaction latency exceeds ${MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS.toLocaleString("en-US")} ms at ${result.tasks} tasks: ${result.medianTransactionMs} ms`,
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
    if (result.medianRenewalMs > MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS) {
      throw new Error(
        `30-second lease renewal exceeds ${MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS.toLocaleString("en-US")} ms at ${result.tasks} tasks: ${result.medianRenewalMs} ms`,
      );
    }
  }

  const stateBytes = results.map((result) => result.journalStateBytes);
  const smallestState = Math.min(...stateBytes);
  const largestState = Math.max(...stateBytes);
  if (largestState > smallestState * 1.25 + 256) {
    throw new Error(
      `journal state scales with vault size: smallest=${smallestState} bytes largest=${largestState} bytes`,
    );
  }
  if (new Set(results.map((result) => result.journalEntries)).size !== 1) {
    throw new Error(`journal entry count changed with vault size`);
  }

  const growthBase = growthBaseRows[0];
  const growthTarget = growthTargetRows[0];
  const latencyGrowth = growthTarget.medianTransactionMs / growthBase.medianTransactionMs;
  if (latencyGrowth >= MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO) {
    throw new Error(
      `single-task refresh latency growth from ${MARKDOWN_TRANSACTION_GROWTH_BASE_TASKS.toLocaleString("en-US")} to ${MARKDOWN_TRANSACTION_GROWTH_TARGET_TASKS.toLocaleString("en-US")} tasks is ${latencyGrowth.toFixed(1)}x (must be below ${MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO.toFixed(1)}x)`,
    );
  }
}
