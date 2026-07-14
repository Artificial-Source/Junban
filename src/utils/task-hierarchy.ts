export interface TaskHierarchyNode {
  id: string;
  parentId: string | null;
}

export interface TaskHierarchyMetrics {
  indexedRows: number;
  rootLookups: number;
  closureNodeVisits: number;
  closureEdgeVisits: number;
  depthParentVisits: number;
  orderedRows: number;
  /** Counted map/edge work used by the 15k regression benchmark. */
  comparisonWorkUnits: number;
}

export interface TaskHierarchyClosure<T extends TaskHierarchyNode> {
  rows: T[];
  depthById: ReadonlyMap<string, number>;
  metrics: TaskHierarchyMetrics;
}

/**
 * Collect a hierarchy closure without recursion and retain the historical stable
 * depth order: parents precede children, while rows at the same depth preserve
 * first-discovery order from the requested roots.
 */
export function collectTaskHierarchyClosure<T extends TaskHierarchyNode>(
  allRows: readonly T[],
  rootIds: readonly string[],
): TaskHierarchyClosure<T> {
  const rowById = new Map<string, T>();
  const childrenByParent = new Map<string, T[]>();
  for (const row of allRows) {
    rowById.set(row.id, row);
    if (row.parentId) {
      const children = childrenByParent.get(row.parentId);
      if (children) children.push(row);
      else childrenByParent.set(row.parentId, [row]);
    }
  }

  const uniqueRootIds = [...new Set(rootIds)];
  const stack = [...uniqueRootIds].reverse();
  const selectedIds = new Set<string>();
  const discoveredRows: T[] = [];
  let closureEdgeVisits = 0;
  let rootLookups = 0;
  while (stack.length > 0) {
    const id = stack.pop()!;
    rootLookups += 1;
    if (selectedIds.has(id)) continue;
    const row = rowById.get(id);
    if (!row) continue;
    selectedIds.add(id);
    discoveredRows.push(row);
    const children = childrenByParent.get(id) ?? [];
    closureEdgeVisits += children.length;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index].id);
    }
  }

  const depthById = new Map<string, number>();
  let depthParentVisits = 0;
  let maximumDepth = 0;
  for (const startingRow of discoveredRows) {
    if (depthById.has(startingRow.id)) continue;
    const chain: T[] = [];
    const positionById = new Map<string, number>();
    let current: T | undefined = startingRow;
    let baseDepth = -1;

    while (current && selectedIds.has(current.id) && !depthById.has(current.id)) {
      const cycleStart = positionById.get(current.id);
      if (cycleStart !== undefined) {
        // Invalid cyclic hierarchies cannot have a strict parent-before-child
        // order. Keep every cycle member stable at depth zero and order any
        // acyclic descendants after it without risking an infinite walk.
        for (let index = cycleStart; index < chain.length; index += 1) {
          depthById.set(chain[index].id, 0);
        }
        maximumDepth = Math.max(maximumDepth, 0);
        chain.length = cycleStart;
        baseDepth = 0;
        break;
      }
      positionById.set(current.id, chain.length);
      chain.push(current);
      depthParentVisits += 1;
      if (!current.parentId || !selectedIds.has(current.parentId)) {
        baseDepth = -1;
        break;
      }
      const retainedParentDepth = depthById.get(current.parentId);
      if (retainedParentDepth !== undefined) {
        baseDepth = retainedParentDepth;
        break;
      }
      current = rowById.get(current.parentId);
    }

    for (let index = chain.length - 1; index >= 0; index -= 1) {
      baseDepth += 1;
      depthById.set(chain[index].id, baseDepth);
      maximumDepth = Math.max(maximumDepth, baseDepth);
    }
  }

  const rowsByDepth: T[][] = Array.from({ length: maximumDepth + 1 }, () => []);
  for (const row of discoveredRows) {
    rowsByDepth[depthById.get(row.id) ?? 0].push(row);
  }
  const orderedRows = rowsByDepth.flat();
  const comparisonWorkUnits =
    allRows.length +
    rootLookups +
    discoveredRows.length +
    closureEdgeVisits +
    depthParentVisits +
    orderedRows.length;

  return {
    rows: orderedRows,
    depthById,
    metrics: {
      indexedRows: allRows.length,
      rootLookups,
      closureNodeVisits: discoveredRows.length,
      closureEdgeVisits,
      depthParentVisits,
      orderedRows: orderedRows.length,
      comparisonWorkUnits,
    },
  };
}
