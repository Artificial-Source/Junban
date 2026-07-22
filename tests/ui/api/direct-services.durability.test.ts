import { describe, expect, it, vi } from "vitest";
import { PostCommitDurabilityError } from "../../../src/core/errors.js";
import { generateOperationIdentity } from "../../../src/utils/ids.js";
import {
  createDirectApplicationOperations,
  executeDirectMutation,
  executeDirectOperationMutation,
  type DirectDurabilityFailureDetail,
} from "../../../src/ui/api/direct-services.js";

function receiptStorage() {
  const receipts = new Map<string, any>();
  let authority = {
    scope: "task-mutations" as const,
    prunedThroughIssuedAt: 0,
    updatedAt: new Date(0).toISOString(),
  };
  const key = (operation: string, identity: string) => `${operation}\0${identity}`;
  return {
    runInTransaction: <T>(execute: () => T) => execute(),
    listOperationReceipts: () => [...receipts.values()],
    getOperationReceipt: (operation: string, identity: string) =>
      receipts.get(key(operation, identity)),
    insertOperationReceipt: (receipt: any) => {
      receipts.set(key(receipt.operation, receipt.identity), receipt);
      return { changes: 1 };
    },
    updateOperationReceipt: (operation: string, identity: string, changes: any) => {
      receipts.set(key(operation, identity), {
        ...receipts.get(key(operation, identity)),
        ...changes,
      });
      return { changes: 1 };
    },
    deleteOperationReceipt: (operation: string, identity: string) => {
      const changed = receipts.delete(key(operation, identity));
      return { changes: changed ? 1 : 0 };
    },
    getOperationReceiptAuthority: () => authority,
    setOperationReceiptAuthority: (next: typeof authority) => {
      authority = next;
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("direct application mutation fingerprints", () => {
  it("conflicts an invalid create body before it can join the retained request", async () => {
    const created = { id: "task-1", title: "Original" };
    const createGate = deferred<typeof created>();
    const create = vi.fn(() => createGate.promise);
    const flush = vi.fn().mockResolvedValue(undefined);
    const operations = createDirectApplicationOperations({
      taskService: { create },
      storage: receiptStorage(),
      flush,
    } as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };

    const first = operations.tasks.create({ title: "Original" }, mutation);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    await expect(operations.tasks.create({ title: "" }, mutation)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Application mutation identity was reused with a different payload",
    });

    createGate.resolve(created);
    await expect(first).resolves.toBe(created);
    expect(create).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
  });

  it("conflicts an update body mismatch before replay", async () => {
    const updated = { id: "task-1", title: "First update" };
    const update = vi.fn().mockResolvedValue(updated);
    const flush = vi.fn().mockResolvedValue(undefined);
    const operations = createDirectApplicationOperations({
      taskService: {
        update,
        list: vi.fn().mockResolvedValue([{ id: "task-1", title: "Original" }]),
      },
      storage: receiptStorage(),
      flush,
    } as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };

    await expect(
      operations.tasks.update("task-1", { title: "First update" }, mutation),
    ).resolves.toBe(updated);
    await expect(
      operations.tasks.update("task-1", { title: "Different update" }, mutation),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(update).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
  });

  it("conflicts a delete target mismatch before replay", async () => {
    const receipt = {
      tasks: [],
      deleteDelta: {
        taskRows: [],
        tags: [],
        taskTags: [],
        comments: [],
        activity: [],
        relations: [],
        reminderOccurrences: [],
      },
    };
    const remove = vi.fn().mockResolvedValue(receipt);
    const flush = vi.fn().mockResolvedValue(undefined);
    const operations = createDirectApplicationOperations({
      taskService: {
        delete: remove,
        previewDelete: vi.fn().mockResolvedValue(receipt),
        list: vi.fn().mockResolvedValue([
          { id: "task-1", title: "One" },
          { id: "task-2", title: "Two" },
        ]),
        listAllRelations: vi.fn().mockResolvedValue([]),
      },
      storage: receiptStorage(),
      flush,
    } as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };

    await expect(operations.tasks.delete("task-1", mutation)).resolves.toBe(receipt);
    await expect(operations.tasks.delete("task-2", mutation)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(remove).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
  });
});

describe("direct mutation durability feedback", () => {
  it("preserves the exact update reminder delta while persistence is pending", async () => {
    const receipt = {
      id: "task-1",
      title: "Updated",
      updateDelta: {
        changedTasks: [{ id: "task-1", before: { id: "task-1" }, after: { id: "task-1" } }],
        reminderOccurrences: [
          {
            before: { id: "task-1@2099-01-01T08:00:00.000Z", status: "claimed", attempts: 4 },
            after: { id: "task-1@2099-01-01T08:00:00.000Z", status: "cancelled", attempts: 4 },
          },
        ],
      },
    };
    const update = vi.fn().mockResolvedValue(receipt);
    const flush = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const operations = createDirectApplicationOperations({
      taskService: {
        list: vi.fn().mockResolvedValue([{ id: "task-1", title: "Before" }]),
        update,
      },
      storage: receiptStorage(),
      flush,
    } as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };

    await expect(
      operations.tasks.update("task-1", { title: "Updated" }, mutation),
    ).rejects.toMatchObject({
      committed: true,
      retryable: true,
      committedValue: receipt,
    });
    await expect(
      operations.tasks.update("task-1", { title: "Updated" }, mutation),
    ).resolves.toEqual(receipt);
    expect(update).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("generates and retains one identity for a public direct mutation retry", async () => {
    const bootstrapModule = await import("../../../src/bootstrap-web.js");
    const bootstrapSpy = vi.spyOn(bootstrapModule, "bootstrapWeb").mockResolvedValue({
      flush: vi.fn().mockResolvedValue(undefined),
      completeBackupRuntime: { assertRequestAvailable: vi.fn() },
    } as never);
    const operation = vi
      .fn()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full")))
      .mockResolvedValueOnce("retained");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectOperationMutation(operation)).rejects.toBeInstanceOf(
        PostCommitDurabilityError,
      );
      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(operation).toHaveBeenCalledTimes(2);
      const firstMutation = operation.mock.calls[0][1];
      const retriedMutation = operation.mock.calls[1][1];
      expect(firstMutation.idempotencyKey).toEqual(expect.any(String));
      expect(retriedMutation).toBe(firstMutation);
    } finally {
      bootstrapSpy.mockRestore();
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("retains a public operation identity through lifecycle retry without duplicate work", async () => {
    const flush = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const create = vi.fn(async () => ({ id: "task-1", title: "Retained" }));
    const services = {
      taskService: { create },
      storage: receiptStorage(),
      flush,
    };
    const operations = createDirectApplicationOperations(services as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };
    const operation = () => operations.tasks.create({ title: "Retained" }, mutation);
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toMatchObject({
        committed: true,
        retryable: true,
      });
      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(create).toHaveBeenCalledOnce();
      expect(flush).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("rejects false success and gives the lifecycle UI a safe retry action", async () => {
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full")))
      .mockResolvedValueOnce("committed");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toMatchObject({
        committed: true,
        retryable: true,
      });
      expect(detail?.message).toContain("could not save it to disk");
      expect(detail?.message).toContain("retrying will not duplicate");

      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(operation).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("uses the service-owned retry and re-enters to acknowledge its retained result", async () => {
    const retryDurability = vi.fn().mockResolvedValue(undefined);
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full"), retryDurability))
      .mockResolvedValueOnce("retained result");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toBeInstanceOf(
        PostCommitDurabilityError,
      );
      await detail?.retry();
      expect(retryDurability).toHaveBeenCalledTimes(1);
      expect(operation).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });
});
