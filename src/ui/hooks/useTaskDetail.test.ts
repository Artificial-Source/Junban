import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ApiError,
  listComments,
  listRelations,
  type CommittedEventDto,
  type CommentListResponse,
} from "../api/client";
import { useComments, useRelations } from "./useTaskDetail";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  hasStoredToken: () => true,
  listComments: vi.fn(),
  listRelations: vi.fn(),
}));

const events = new Set<(event: CommittedEventDto, provisional?: boolean) => void | Promise<void>>();
const resyncs = new Set<(reset?: boolean) => void | Promise<void>>();
const workspace = {
  registerTaskEventHandler(handler: Parameters<typeof events.add>[0]) {
    events.add(handler);
    return () => events.delete(handler);
  },
  registerTaskResyncHandler(handler: Parameters<typeof resyncs.add>[0]) {
    resyncs.add(handler);
    return () => resyncs.delete(handler);
  },
};
vi.mock("../context/WorkspaceContext", () => ({ useWorkspace: () => workspace }));

const now = "2026-12-01T12:00:00Z";
const comment = { id: "c", task_id: "a", content: "Remote", created_at: now, updated_at: now };
const edge = { from_task_id: "b", to_task_id: "a", kind: "blocks" };

async function deliver(type: string, affected: CommittedEventDto["affected"], provisional = false) {
  const event: CommittedEventDto = {
    event_type: type,
    occurred_at: now,
    operation_id: "operation",
    revision: 1,
    affected,
    resync: { catalog: false, settings: false, tasks: !affected.comment_ids?.length },
  };
  await act(async () => {
    await Promise.all([...events].map((handle) => handle(event, provisional)));
  });
}

beforeEach(() => {
  vi.mocked(listComments).mockResolvedValue({ comments: [] });
  vi.mocked(listRelations).mockResolvedValue({ relations: [] });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  expect(events.size).toBe(0);
  expect(resyncs.size).toBe(0);
});

it("updates an open discussion and dependency list only for relevant committed changes", async () => {
  const { result } = renderHook(() => ({ discussion: useComments("a"), links: useRelations("a") }));
  const changed = { task_ids: ["a"], comment_ids: ["c"] };
  const linked = { task_ids: ["b", "a"] };
  await deliver("comment.created", { ...changed, task_ids: ["b"] });
  await deliver("relation.added", linked, true);
  await deliver("task.updated", { task_ids: ["a"] });
  expect(listComments).toHaveBeenCalledTimes(1);
  expect(listRelations).toHaveBeenCalledTimes(1);

  vi.mocked(listComments).mockResolvedValueOnce({ comments: [comment] });
  await deliver("comment.created", changed);
  expect(result.current.discussion.comments).toEqual([comment]);
  expect(listRelations).toHaveBeenCalledTimes(1);

  vi.mocked(listRelations).mockResolvedValueOnce({ relations: [edge] });
  await deliver("relation.added", linked);
  expect(result.current.links.blockedBy).toEqual([edge]);
  expect(listComments).toHaveBeenCalledTimes(2);

  await deliver("operation.undone", changed);
  expect(result.current.discussion.comments).toEqual([]);
  expect(result.current.links.blockedBy).toEqual([edge]);
  await deliver("operation.undone", linked);
  expect(result.current.links.blockedBy).toEqual([]);
});

it("refreshes retained detail resources on stream resync", async () => {
  const { result } = renderHook(() => ({ discussion: useComments("a"), links: useRelations("a") }));
  vi.mocked(listComments).mockResolvedValue({ comments: [comment] });
  vi.mocked(listRelations).mockResolvedValue({ relations: [edge] });
  await act(async () => {
    await Promise.all([...resyncs].map((handle) => handle(true)));
  });
  expect(result.current.discussion.comments).toEqual([comment]);
  expect(result.current.links.blockedBy).toEqual([edge]);
});

it("allows interrupted reads to retry without blocking the stream on a deleted task", async () => {
  const { result } = renderHook(() => useComments("a"));
  const affected = { task_ids: ["a"], comment_ids: ["c"] };
  vi.mocked(listComments).mockRejectedValueOnce(new Error("interrupted"));
  await expect(deliver("comment.updated", affected)).rejects.toThrow("interrupted");
  vi.mocked(listComments).mockResolvedValueOnce({ comments: [comment] });
  await deliver("comment.updated", affected);
  expect(result.current.comments).toEqual([comment]);

  vi.mocked(listComments).mockRejectedValueOnce(
    new ApiError("Missing task", {
      status: 404,
      code: "not_found",
      retryable: false,
      requestId: "request",
    }),
  );
  await deliver("comment.deleted", affected);
  expect(result.current.error).toBe("Missing task");
});

it("ignores a slow read and further events once discussion is disabled", async () => {
  let finish!: (page: CommentListResponse) => void;
  vi.mocked(listComments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const { result, rerender } = renderHook((id: string | null) => useComments(id), {
    initialProps: "a" as string | null,
  });
  const reload = result.current.reload;
  rerender(null);
  await act(async () => reload());
  await act(async () => finish({ comments: [comment] }));
  await deliver("comment.updated", { task_ids: ["a"], comment_ids: ["c"] });
  expect(listComments).toHaveBeenCalledTimes(1);
  expect(result.current.loading).toBe("idle");
  expect(result.current.comments).toEqual([]);
});

it.each(["task.deleted", "task.bulk"])(
  "refreshes the surviving endpoint after %s and undo",
  async (type) => {
    const { result } = renderHook(() => useRelations("a"));
    vi.mocked(listRelations).mockResolvedValueOnce({ relations: [edge] });
    await deliver("relation.added", { task_ids: ["a", "b"] });
    expect(result.current.blockedBy).toEqual([edge]);

    // Cascade events identify only the deleted or restored task.
    await deliver(type, { task_ids: ["b"] });
    expect(result.current.blockedBy).toEqual([]);
    vi.mocked(listRelations).mockResolvedValueOnce({ relations: [edge] });
    await deliver("operation.undone", { task_ids: ["b"] });
    expect(result.current.blockedBy).toEqual([edge]);
  },
);
