import { describe, expect, it } from "vitest";
import { collectTaskHierarchyClosure } from "../../src/utils/task-hierarchy.js";

interface Row {
  id: string;
  parentId: string | null;
}

const SIZE = 15_000;
const COMPARISON_BUDGET = 100_000_000;

function deepRows(): Row[] {
  return Array.from({ length: SIZE }, (_, index) => ({
    id: `deep-${index}`,
    parentId: index === 0 ? null : `deep-${index - 1}`,
  }));
}

function wideRows(): Row[] {
  return Array.from({ length: SIZE }, (_, index) => ({
    id: `wide-${index}`,
    parentId: index === 0 ? null : "wide-0",
  }));
}

describe("iterative task hierarchy closure", () => {
  it.each([
    ["deep", deepRows],
    ["wide", wideRows],
  ] as const)(
    "orders a 15k %s closure without recursion or excessive comparisons",
    (_shape, rows) => {
      const allRows = rows();
      const closure = collectTaskHierarchyClosure(allRows, [allRows.at(-1)!.id, allRows[0].id]);

      expect(closure.rows).toHaveLength(SIZE);
      expect(closure.rows[0].id).toBe(allRows[0].id);
      expect(closure.metrics.comparisonWorkUnits).toBeLessThan(COMPARISON_BUDGET);
      const position = new Map(closure.rows.map((row, index) => [row.id, index]));
      for (const row of closure.rows) {
        if (row.parentId) expect(position.get(row.parentId)).toBeLessThan(position.get(row.id)!);
      }
    },
  );

  it("preserves stable depth order for overlapping child-first roots", () => {
    const rows: Row[] = [
      { id: "parent", parentId: null },
      { id: "child", parentId: "parent" },
      { id: "grandchild", parentId: "child" },
      { id: "other", parentId: null },
    ];

    expect(
      collectTaskHierarchyClosure(rows, ["child", "other", "parent"]).rows.map((row) => row.id),
    ).toEqual(["other", "parent", "child", "grandchild"]);
  });
});
