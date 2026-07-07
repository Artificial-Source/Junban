import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServices = vi.fn();

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  handleResponse: async (res: Response) => res.json(),
  handleVoidResponse: async () => {},
  apiFetch: vi.fn(),
}));

vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: () => mockGetServices(),
}));

import { addTaskComment, updateTaskComment } from "../../../src/ui/api/comments.js";

describe("ui/api/comments direct services", () => {
  const storage = {
    insertTaskComment: vi.fn(),
    updateTaskComment: vi.fn(),
    deleteTaskComment: vi.fn(),
    listTaskComments: vi.fn(),
  };
  const taskService = { get: vi.fn() };
  const save = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    taskService.get.mockResolvedValue({ id: "task-1", title: "Task" });
    mockGetServices.mockResolvedValue({ storage, taskService, save });
  });

  it("validates comment content before writing", async () => {
    await expect(addTaskComment("task-1", "")).rejects.toThrow("Validation failed");

    expect(taskService.get).not.toHaveBeenCalled();
    expect(storage.insertTaskComment).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("checks task existence before creating a direct-service comment", async () => {
    taskService.get.mockResolvedValue(null);

    await expect(addTaskComment("missing-task", "hello")).rejects.toThrow(
      "Task not found: missing-task",
    );

    expect(storage.insertTaskComment).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("uses the shared comment operation for direct-service creates", async () => {
    const comment = await addTaskComment("task-1", "hello");

    expect(comment).toMatchObject({ taskId: "task-1", content: "hello" });
    expect(storage.insertTaskComment).toHaveBeenCalledWith(comment);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("validates comment updates before writing", async () => {
    await expect(updateTaskComment("comment-1", "")).rejects.toThrow("Validation failed");

    expect(storage.updateTaskComment).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
