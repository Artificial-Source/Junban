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
  executeDirectMutation: (operation: () => Promise<unknown>) => operation(),
}));

import {
  addTaskComment,
  deleteTaskComment,
  listTaskComments,
  updateTaskComment,
} from "../../../src/ui/api/comments.js";

describe("ui/api/comments direct services", () => {
  const taskCommentService = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    taskCommentService.list.mockReturnValue([]);
    taskCommentService.create.mockResolvedValue({
      id: "comment-1",
      taskId: "task-1",
      content: "hello",
      createdAt: "now",
      updatedAt: "now",
    });
    mockGetServices.mockResolvedValue({ taskCommentService });
  });

  it("uses one application-service contract for direct CRUD", async () => {
    await expect(listTaskComments("task-1")).resolves.toEqual([]);
    await expect(addTaskComment("task-1", "hello")).resolves.toMatchObject({
      id: "comment-1",
      content: "hello",
    });
    await updateTaskComment("comment-1", "edited");
    await deleteTaskComment("comment-1");

    expect(taskCommentService.list).toHaveBeenCalledWith("task-1");
    expect(taskCommentService.create).toHaveBeenCalledWith("task-1", { content: "hello" });
    expect(taskCommentService.update).toHaveBeenCalledWith("comment-1", { content: "edited" });
    expect(taskCommentService.delete).toHaveBeenCalledWith("comment-1");
  });

  it("propagates validation and persistence failures without adapter-side writes", async () => {
    taskCommentService.create.mockRejectedValueOnce(new Error("Validation failed"));
    taskCommentService.update.mockImplementationOnce(() => {
      throw new Error("persistence failed");
    });

    await expect(addTaskComment("task-1", "")).rejects.toThrow("Validation failed");
    await expect(updateTaskComment("comment-1", "edited")).rejects.toThrow("persistence failed");
  });
});
