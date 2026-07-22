import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  handleResponse: vi.fn(),
}));

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => false,
  BASE: "/api",
  apiFetch: mocks.apiFetch,
  handleResponse: mocks.handleResponse,
}));
vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getPrivilegedServices: vi.fn(),
  executeDirectMutation: vi.fn(),
}));

import { restoreCompleteBackup } from "../../../src/ui/api/complete-backup.js";

const result = {
  status: "replayed" as const,
  restartRequired: true,
  result: {
    format: "junban-complete-backup-restore-result" as const,
    version: 1 as const,
    operation: "complete-backup-restore" as const,
    identity: "junban-1.mrvls4pu.AAAAAAAAAAAAAAAAAAAAA",
    artifactChecksum: "a".repeat(64),
    inventory: {},
    committedAt: "2026-07-22T12:00:00.000Z",
  },
};

describe("fetch complete backup adapter", () => {
  it("posts the unwrapped artifact and leaves body-before-identity validation to the service", async () => {
    const response = new Response(JSON.stringify(result), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    mocks.apiFetch.mockResolvedValue(response);
    mocks.handleResponse.mockResolvedValue(result);

    await expect(restoreCompleteBackup("{", "invalid-identity")).resolves.toEqual(result);
    expect(mocks.apiFetch).toHaveBeenCalledWith("/api/backup/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Idempotency-Key": "invalid-identity",
      },
      body: "{",
    });
    expect(mocks.handleResponse).toHaveBeenCalledWith(response);
  });
});
