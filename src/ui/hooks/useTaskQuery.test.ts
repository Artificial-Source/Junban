import { describe, expect, it } from "vitest";
import type { TaskDto } from "../api/client";
import { applyTaskEventToList, nextStateFromListSnapshot, removeTasksByIds } from "./useTaskQuery";

function makeTask(overrides: Partial<TaskDto> & Pick<TaskDto, "id" | "title">): TaskDto {
  return {
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
    status: "pending",
    revision: 1,
    due_date: null,
    completed_at: null,
    description: "",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    ...overrides,
  };
}

describe("pagination snapshot helpers", () => {
  it("rejects stale pages and keeps next_cursor metadata", () => {
    const accepted = nextStateFromListSnapshot(2, {
      revision: 4,
      as_of_date: "2026-07-29",
      tasks: [makeTask({ id: "a", title: "A", revision: 4 })],
      next_cursor: "cursor-2",
    });
    expect(accepted).toEqual({
      revision: 4,
      as_of_date: "2026-07-29",
      tasks: [makeTask({ id: "a", title: "A", revision: 4 })],
      next_cursor: "cursor-2",
    });
    expect(
      nextStateFromListSnapshot(4, {
        revision: 3,
        as_of_date: "2026-07-29",
        tasks: [],
        next_cursor: null,
      }),
    ).toBeNull();
  });
});

describe("applyTaskEventToList", () => {
  it("removes deleted ids without a full refresh when resync.tasks is false", () => {
    const tasks = [makeTask({ id: "a", title: "A" }), makeTask({ id: "b", title: "B" })];
    const result = applyTaskEventToList(tasks, 1, {
      revision: 2,
      operation_id: "op",
      event_type: "task.deleted",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: { task_ids: ["a"] },
      resync: { tasks: false, catalog: false },
      snapshot: null,
      primary: { resource_type: "task", id: "a" },
    });
    expect(result.tasks.map((task) => task.id)).toEqual(["b"]);
    expect(result.needsRefresh).toBe(false);
    expect(removeTasksByIds(tasks, ["a", "missing"]).map((task) => task.id)).toEqual(["b"]);
  });

  it("requires refresh for cascade resync scopes", () => {
    const tasks = [makeTask({ id: "a", title: "A" })];
    const result = applyTaskEventToList(tasks, 1, {
      revision: 5,
      operation_id: "op",
      event_type: "task.completed",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: { task_ids: ["a", "child"] },
      resync: { tasks: true, catalog: false },
      snapshot: null,
      primary: { resource_type: "task", id: "a" },
    });
    expect(result.needsRefresh).toBe(true);
  });
});
