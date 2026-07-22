import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostCommitDurabilityError } from "../../../src/core/errors.js";

const mocks = vi.hoisted(() => ({
  getPrivilegedServices: vi.fn(),
  executeDirectMutation: vi.fn(async <T>(operation: () => Promise<T>) => operation()),
}));

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  apiFetch: vi.fn(),
  handleResponse: vi.fn(),
}));
vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getPrivilegedServices: mocks.getPrivilegedServices,
  executeDirectMutation: mocks.executeDirectMutation,
}));

import {
  getDirectCompleteBackupRestoreOperationState,
  restoreCompleteBackup,
} from "../../../src/ui/api/complete-backup.js";

const identity = `junban-1.${Date.now().toString(36)}.${"D".repeat(21)}`;
const result = {
  status: "applied" as const,
  restartRequired: true,
  result: {
    format: "junban-complete-backup-restore-result" as const,
    version: 1 as const,
    operation: "complete-backup-restore" as const,
    identity,
    artifactChecksum: "a".repeat(64),
    inventory: {
      tasks: 0,
      projects: 0,
      tags: 0,
      taskTags: 0,
      pluginSettings: 0,
      appSettings: 0,
      chatSessions: 0,
      chatMessages: 0,
      templates: 0,
      sections: 0,
      taskComments: 0,
      taskActivity: 0,
      taskRelations: 0,
      dailyStats: 0,
      aiMemories: 0,
      reminderOccurrences: 0,
      operationReceipts: 0,
      operationReceiptAuthorities: 1 as const,
    },
    committedAt: "2026-07-22T12:00:00.000Z",
  },
};

describe("direct complete backup adapter", () => {
  beforeEach(() => {
    mocks.getPrivilegedServices.mockReset();
    mocks.executeDirectMutation.mockClear();
  });

  it("forces renderer reload only after the immediate persistence flush succeeds", async () => {
    const order: string[] = [];
    const reload = vi.fn(() => order.push("reload"));
    const originalWindow = globalThis.window;
    vi.stubGlobal("window", {
      dispatchEvent: vi.fn(),
      location: { reload },
    });
    const services = {
      completeBackupService: {
        restoreArtifact: vi.fn(async () => {
          order.push("restore");
          return result;
        }),
      },
      completeBackupRuntime: { restartRequired: true },
      flush: vi.fn(async () => {
        order.push("flush");
      }),
    };
    mocks.getPrivilegedServices.mockResolvedValue(services);

    await expect(restoreCompleteBackup("{}", identity)).resolves.toEqual(result);
    expect(order).toEqual(["restore", "flush", "reload"]);
    expect(getDirectCompleteBackupRestoreOperationState()).toMatchObject({
      phase: "reload-required",
      identity,
      result,
    });
    vi.stubGlobal("window", originalWindow);
  });

  it("retains process-lifetime persistence-pending state and never reloads after a failed flush", async () => {
    const reload = vi.fn();
    const originalWindow = globalThis.window;
    vi.stubGlobal("window", {
      dispatchEvent: vi.fn(),
      location: { reload },
    });
    const services = {
      completeBackupService: { restoreArtifact: vi.fn(async () => result) },
      completeBackupRuntime: { restartRequired: true },
      flush: vi.fn(async () => {
        throw new Error("injected durable flush failure");
      }),
    };
    mocks.getPrivilegedServices.mockResolvedValue(services);

    await expect(restoreCompleteBackup("{}", identity)).rejects.toBeInstanceOf(
      PostCommitDurabilityError,
    );
    expect(reload).not.toHaveBeenCalled();
    expect(getDirectCompleteBackupRestoreOperationState()).toMatchObject({
      phase: "persistence-pending",
      identity,
      result,
    });
    vi.stubGlobal("window", originalWindow);
  });
});
