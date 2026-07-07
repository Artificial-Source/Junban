import { createTaskComment, updateTaskCommentContent } from "../../core/task-comments.js";
import { CommentContentInput, type TaskComment, type TaskActivity } from "../../core/types.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { getServices } from "./direct-services.js";

export async function listTaskComments(taskId: string): Promise<TaskComment[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.storage.listTaskComments(taskId);
  }
  const res = await apiFetch(`${BASE}/tasks/${taskId}/comments`);
  return handleResponse<TaskComment[]>(res);
}

export async function addTaskComment(taskId: string, content: string): Promise<TaskComment> {
  if (useDirectServices()) {
    const parsed = CommentContentInput.safeParse({ content });
    if (!parsed.success) throw new Error("Validation failed");
    const svc = await getServices();
    const comment = await createTaskComment(svc, taskId, parsed.data.content);
    svc.save();
    return comment;
  }
  const res = await apiFetch(`${BASE}/tasks/${taskId}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  return handleResponse<TaskComment>(res);
}

export async function updateTaskComment(commentId: string, content: string): Promise<void> {
  if (useDirectServices()) {
    const parsed = CommentContentInput.safeParse({ content });
    if (!parsed.success) throw new Error("Validation failed");
    const svc = await getServices();
    updateTaskCommentContent(svc, commentId, parsed.data.content);
    svc.save();
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/comments/${commentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  );
}

export async function deleteTaskComment(commentId: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    svc.storage.deleteTaskComment(commentId);
    svc.save();
    return;
  }
  await handleVoidResponse(await apiFetch(`${BASE}/comments/${commentId}`, { method: "DELETE" }));
}

export async function listTaskActivity(taskId: string): Promise<TaskActivity[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.storage.listTaskActivity(taskId);
  }
  const res = await apiFetch(`${BASE}/tasks/${taskId}/activity`);
  return handleResponse<TaskActivity[]>(res);
}
