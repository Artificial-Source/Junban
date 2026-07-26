import { describe, expect, it } from "vitest";
import {
  assertMarkdownTransactionBudgets,
  MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO,
  MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS,
  type MarkdownTransactionBudgetResult,
} from "../../scripts/markdown-transaction-budgets.js";

function validResult(
  tasks: number,
  overrides: Partial<MarkdownTransactionBudgetResult> = {},
): MarkdownTransactionBudgetResult {
  return {
    tasks,
    recognizedFiles: tasks + 3,
    targetTaskBytes: 600,
    journalEntries: 4,
    journalPayloadBytes: 600,
    journalStateBytes: 800,
    maxRefreshParsedFiles: 1,
    maxRefreshHashedFiles: 1,
    medianSingleTaskReadUs: 250,
    medianCreationIdentityReadUs: 250,
    medianOperationReceiptReadUs: 250,
    medianListTasksMs: 100,
    medianTransactionMs: 300,
    reminderAggregateBytes: 1_000,
    reminderLeaseBytes: 200,
    reminderHistoryRewriteCount: 0,
    renewalJournalEntries: 4,
    renewalJournalPayloadBytes: 200,
    medianRenewalMs: 300,
    ...overrides,
  };
}

function validBaseline(): MarkdownTransactionBudgetResult[] {
  return [
    validResult(100),
    validResult(5_000),
    validResult(15_000, {
      medianTransactionMs: 300 * (MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO - 0.001),
    }),
  ];
}

describe("Markdown transaction budgets", () => {
  it("accepts a valid baseline at the inclusive absolute threshold and below the ratio threshold", () => {
    const results = validBaseline();
    results[0] = validResult(100, {
      medianTransactionMs: MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS,
      medianRenewalMs: MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS,
    });

    expect(() => assertMarkdownTransactionBudgets(results)).not.toThrow();
  });

  it("rejects task latency above 1,500 ms", () => {
    const results = validBaseline();
    results[0] = validResult(100, {
      medianTransactionMs: MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS + 0.1,
    });

    expect(() => assertMarkdownTransactionBudgets(results)).toThrow(
      "single-task transaction latency exceeds 1,500 ms",
    );
  });

  it("rejects renewal latency above 1,500 ms", () => {
    const results = validBaseline();
    results[0] = validResult(100, {
      medianRenewalMs: MARKDOWN_TRANSACTION_MEDIAN_LIMIT_MS + 0.1,
    });

    expect(() => assertMarkdownTransactionBudgets(results)).toThrow(
      "30-second lease renewal exceeds 1,500 ms",
    );
  });

  it("rejects the exact 15,000/5,000 ratio at the exclusive 4.0 boundary", () => {
    const results = validBaseline();
    results[1] = validResult(5_000, { medianTransactionMs: 300 });
    results[2] = validResult(15_000, {
      medianTransactionMs: 300 * MARKDOWN_TRANSACTION_MAX_GROWTH_RATIO,
    });

    expect(() => assertMarkdownTransactionBudgets(results)).toThrow(
      "growth from 5,000 to 15,000 tasks is 4.0x (must be below 4.0x)",
    );
  });

  it("does not substitute the smallest and largest supplied rows for the canonical ratio", () => {
    expect(() =>
      assertMarkdownTransactionBudgets([
        validResult(100, { medianTransactionMs: 1 }),
        validResult(5_000, { medianTransactionMs: 300 }),
        validResult(15_000, { medianTransactionMs: 1_199 }),
        validResult(20_000, { medianTransactionMs: 1_500 }),
      ]),
    ).not.toThrow();
  });

  it.each([
    {
      name: "missing 5,000 row",
      results: [validResult(100), validResult(15_000)],
      counts: "5,000=0, 15,000=1",
    },
    {
      name: "missing 15,000 row",
      results: [validResult(100), validResult(5_000)],
      counts: "5,000=1, 15,000=0",
    },
    {
      name: "duplicate 5,000 row",
      results: [validResult(5_000), validResult(5_000), validResult(15_000)],
      counts: "5,000=2, 15,000=1",
    },
    {
      name: "duplicate 15,000 row",
      results: [validResult(5_000), validResult(15_000), validResult(15_000)],
      counts: "5,000=1, 15,000=2",
    },
  ])("rejects $name before evaluating the growth ratio", ({ results, counts }) => {
    expect(() => assertMarkdownTransactionBudgets(results)).toThrow(
      `canonical Markdown transaction growth rows must include exactly one 5,000-task row and exactly one 15,000-task row; found ${counts}`,
    );
  });

  it("retains the changed-file parse/hash structural gate", () => {
    const results = validBaseline();
    results[2] = validResult(15_000, { maxRefreshParsedFiles: 2 });

    expect(() => assertMarkdownTransactionBudgets(results)).toThrow(
      "changed-file cache regression at 15000 tasks: parsed=2 hashed=1",
    );
  });
});
