import type { Project } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { executeDirectOperationMutation, getOperations } from "./direct-services.js";

export async function listTags(): Promise<{ id: string; name: string; color: string }[]> {
  if (useDirectServices()) return (await getOperations()).tags.list();
  const res = await apiFetch(`${BASE}/tags`);
  return handleResponse<{ id: string; name: string; color: string }[]>(res);
}

export async function listProjects(): Promise<Project[]> {
  if (useDirectServices()) return (await getOperations()).projects.list();
  const res = await apiFetch(`${BASE}/projects`);
  return handleResponse<Project[]>(res);
}

export async function createProject(
  name: string,
  color?: string,
  icon?: string,
  parentId?: string | null,
  isFavorite?: boolean,
  viewStyle?: "list" | "board" | "calendar",
  mutation?: ApplicationMutationOptions,
): Promise<Project> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) =>
        operations.projects.create(
          {
            name,
            color,
            icon,
            parentId,
            isFavorite,
            viewStyle,
          },
          retained,
        ),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color, icon, parentId, isFavorite, viewStyle }),
  });
  return handleResponse<Project>(res);
}

export async function updateProject(
  id: string,
  data: Partial<
    Pick<Project, "name" | "color" | "icon" | "archived" | "parentId" | "isFavorite" | "viewStyle">
  >,
  mutation?: ApplicationMutationOptions,
): Promise<Project> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.projects.update(id, data, retained),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return handleResponse<Project>(res);
}

export async function deleteProject(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.projects.delete(id, retained),
      mutation,
    );
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  );
}
