import type { CreateTaskRequest, MutationResponse, ProjectDto, QuickEntryDto } from "../api/types";
import { formatCatalogResolveError, resolveCatalogEntity } from "../lib/catalogResolve";

export const QUICK_ENTRY_TAG_COLOR = "#8a2be2";

export function tagFromReceipt(result: MutationResponse | null) {
  const snapshot = result?.event?.snapshot;
  return snapshot?.resource_type === "tag" ? snapshot.tag : null;
}

/** Keep every capture surface on the Rust owner's civil clock, not the browser's. */
export async function prepareQuickEntry(
  parsed: QuickEntryDto,
  projects: readonly ProjectDto[],
  resolveTag: (name: string) => Promise<string>,
  defaults?: Partial<CreateTaskRequest>,
): Promise<CreateTaskRequest> {
  let projectId = defaults?.project_id;
  if (parsed.project_name) {
    const resolved = resolveCatalogEntity(projects, parsed.project_name);
    if (resolved.kind !== "found") {
      throw new Error(formatCatalogResolveError("project", parsed.project_name, resolved));
    }
    projectId = resolved.id;
  }

  const tagIds = new Set<string>();
  for (const name of parsed.tag_names) tagIds.add(await resolveTag(name));

  return {
    title: parsed.title,
    priority: parsed.priority ?? null,
    due_date: parsed.due_date ?? null,
    due_time: parsed.due_time ?? null,
    deadline: parsed.deadline ?? null,
    someday: parsed.someday,
    estimated_minutes: parsed.estimated_minutes ?? null,
    dread: parsed.dread ?? null,
    recurrence_rule: parsed.recurrence_rule ?? null,
    ...defaults,
    tag_ids: [...tagIds],
    ...(projectId !== undefined ? { project_id: projectId } : {}),
  };
}
