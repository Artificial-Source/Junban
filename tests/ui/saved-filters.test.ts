import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adoptSavedFiltersSnapshot,
  coordinateSavedFiltersMutation,
  getSavedFiltersCoordinatorState,
  resetSavedFiltersCoordinatorForTests,
  retrySavedFiltersMutation,
} from "../../src/ui/saved-filters.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

describe("saved-filter app-lifetime failure recovery", () => {
  beforeEach(() => {
    resetSavedFiltersCoordinatorForTests();
  });

  it("serializes a retained retry behind current writes and re-evaluates without duplicates", async () => {
    expect(adoptSavedFiltersSnapshot([], 0)).toBe(true);
    const failed = await coordinateSavedFiltersMutation(
      { kind: "add", filter: { id: "draft", name: "Draft", query: "p1" } },
      async () => {
        throw new Error("first save failed");
      },
    );
    expect(failed.state).toBe("failed");
    if (failed.state !== "failed") throw new Error("expected retained failure");

    const currentWrite = deferred<void>();
    const newer = coordinateSavedFiltersMutation(
      { kind: "add", filter: { id: "newer", name: "Newer", query: "p2" } },
      () => currentWrite.promise,
    );
    const retryPersist = vi.fn().mockResolvedValue(undefined);
    const retry = retrySavedFiltersMutation(failed.failure.generation, retryPersist);

    expect(retryPersist).not.toHaveBeenCalled();
    currentWrite.resolve();
    await expect(newer).resolves.toMatchObject({ state: "persisted" });
    await expect(retry).resolves.toMatchObject({ state: "persisted" });

    expect(retryPersist).toHaveBeenCalledTimes(1);
    const retriedSnapshot = JSON.parse(retryPersist.mock.calls[0]?.[0] as string);
    expect(retriedSnapshot).toEqual([
      { id: "newer", name: "Newer", query: "p2" },
      { id: "draft", name: "Draft", query: "p1" },
    ]);
    expect(retriedSnapshot.filter((filter: { id: string }) => filter.id === "draft")).toHaveLength(
      1,
    );
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      snapshot: retriedSnapshot,
      retainedFailures: [],
    });
  });

  it("marks a retained update as conflicted when a newer mutation changes the same field", async () => {
    expect(adoptSavedFiltersSnapshot([{ id: "same", name: "Filter", query: "p1" }], 0)).toBe(true);
    const failed = await coordinateSavedFiltersMutation(
      { kind: "update", filterId: "same", changes: { query: "p2" } },
      async () => {
        throw new Error("update failed");
      },
    );
    expect(failed.state).toBe("failed");
    if (failed.state !== "failed") throw new Error("expected retained failure");

    await expect(
      coordinateSavedFiltersMutation(
        { kind: "update", filterId: "same", changes: { query: "p3" } },
        async () => undefined,
      ),
    ).resolves.toMatchObject({ state: "persisted" });

    const retained = getSavedFiltersCoordinatorState().retainedFailures;
    expect(retained).toHaveLength(1);
    expect(retained[0]).toMatchObject({
      generation: failed.failure.generation,
      status: "conflict",
    });
    expect(retained[0]?.conflict).toContain("newer change");

    const unsafePersist = vi.fn().mockResolvedValue(undefined);
    await expect(
      retrySavedFiltersMutation(failed.failure.generation, unsafePersist),
    ).resolves.toMatchObject({ state: "failed" });
    expect(unsafePersist).not.toHaveBeenCalled();
    expect(getSavedFiltersCoordinatorState().snapshot).toEqual([
      { id: "same", name: "Filter", query: "p3" },
    ]);
  });

  it("reconciles a retained descriptor when a newer applied mutation already satisfies it", async () => {
    expect(adoptSavedFiltersSnapshot([], 0)).toBe(true);
    const mutation = { kind: "add" as const, filter: { id: "same", name: "Same", query: "p1" } };
    const failed = await coordinateSavedFiltersMutation(mutation, async () => {
      throw new Error("first save failed");
    });
    expect(failed.state).toBe("failed");
    expect(getSavedFiltersCoordinatorState().retainedFailures).toHaveLength(1);

    await expect(
      coordinateSavedFiltersMutation(mutation, async () => undefined),
    ).resolves.toMatchObject({ state: "persisted" });

    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      snapshot: [{ id: "same", name: "Same", query: "p1" }],
      retainedFailures: [],
    });
  });
});
