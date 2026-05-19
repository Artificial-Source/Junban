import type { AppServices } from "../../bootstrap.js";
import { NotFoundError, ValidationError } from "../../core/errors.js";
import type { Project, UpdateProjectInput } from "../../core/types.js";
import { parseProjectViewOption } from "../options.js";

interface ProjectListOptions {
  all?: boolean;
  json?: boolean;
}

interface ProjectCreateOptions {
  color?: string;
  parent?: string;
  favorite?: boolean;
  view?: string;
  json?: boolean;
}

interface ProjectEditOptions {
  name?: string;
  color?: string;
  icon?: string;
  parent?: string;
  clearParent?: boolean;
  favorite?: boolean;
  view?: string;
  json?: boolean;
}

interface JsonOptions {
  json?: boolean;
}

export async function listProjects(
  services: AppServices,
  options: ProjectListOptions = {},
): Promise<void> {
  const projects = await services.projectService.list();
  const visible = options.all ? projects : projects.filter((project) => !project.archived);

  if (options.json) {
    console.log(JSON.stringify(visible, null, 2));
    return;
  }

  if (visible.length === 0) {
    console.log(options.all ? "No projects found." : "No active projects found.");
    return;
  }

  for (const project of visible) {
    console.log(formatProjectRow(project));
  }
}

export async function createProject(
  name: string,
  services: AppServices,
  options: ProjectCreateOptions = {},
): Promise<void> {
  const projectName = parseNonEmpty(name, "Project name");
  const parent = options.parent
    ? await resolveProject(services, options.parent, "Parent project")
    : null;

  const project = await services.projectService.create(projectName, {
    color: options.color,
    parentId: parent?.id ?? null,
    isFavorite: options.favorite ?? false,
    viewStyle: options.view ? parseProjectViewOption(options.view) : undefined,
  });

  if (options.json) {
    console.log(JSON.stringify(project, null, 2));
    return;
  }

  console.log(`Created project: ${project.name} [${project.id.slice(0, 8)}]`);
}

export async function editProject(
  idOrName: string,
  services: AppServices,
  options: ProjectEditOptions,
): Promise<void> {
  if (options.parent !== undefined && options.clearParent) {
    throw new ValidationError("Use either --parent or --clear-parent, not both.");
  }

  const project = await resolveProject(services, idOrName);
  const updates: UpdateProjectInput = {};

  if (options.name !== undefined) updates.name = parseNonEmpty(options.name, "Project name");
  if (options.color !== undefined) updates.color = parseNonEmpty(options.color, "Project color");
  if (options.icon !== undefined) updates.icon = parseNonEmpty(options.icon, "Project icon");
  if (options.parent !== undefined) {
    const parent = await resolveProject(services, options.parent, "Parent project");
    if (parent.id === project.id) {
      throw new ValidationError("A project cannot be its own parent.");
    }
    await assertParentDoesNotCreateCycle(services, project.id, parent);
    updates.parentId = parent.id;
  }
  if (options.clearParent) updates.parentId = null;
  if (options.favorite !== undefined) updates.isFavorite = options.favorite;
  if (options.view !== undefined) updates.viewStyle = parseProjectViewOption(options.view);

  if (Object.keys(updates).length === 0) {
    throw new ValidationError(
      "No updates provided. Use --name, --color, --icon, --parent, --clear-parent, --favorite, --no-favorite, or --view.",
    );
  }

  const updated = await services.projectService.update(project.id, updates);
  if (!updated) throw new NotFoundError("Project", idOrName);

  if (options.json) {
    console.log(JSON.stringify(updated, null, 2));
    return;
  }

  console.log(`Updated project: ${updated.name} [${updated.id.slice(0, 8)}]`);
}

export async function archiveProject(
  idOrName: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const project = await resolveProject(services, idOrName);
  const archived = await services.projectService.archive(project.id);
  if (!archived) throw new NotFoundError("Project", idOrName);

  if (options.json) {
    console.log(JSON.stringify({ archived: true, id: project.id, name: project.name }, null, 2));
    return;
  }

  console.log(`Archived project: ${project.name} [${project.id.slice(0, 8)}]`);
}

export async function deleteProject(
  idOrName: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const project = await resolveProject(services, idOrName);
  const deleted = await services.projectService.delete(project.id);
  if (!deleted) throw new NotFoundError("Project", idOrName);

  if (options.json) {
    console.log(JSON.stringify({ deleted: true, id: project.id, name: project.name }, null, 2));
    return;
  }

  console.log(`Deleted project: ${project.name} [${project.id.slice(0, 8)}]`);
}

async function resolveProject(
  services: AppServices,
  idOrName: string,
  entityName = "Project",
): Promise<Project> {
  const byId = await services.projectService.get(idOrName);
  if (byId) return byId;

  const byName = await services.projectService.getByName(idOrName);
  if (byName) return byName;

  throw new NotFoundError(entityName, idOrName);
}

async function assertParentDoesNotCreateCycle(
  services: AppServices,
  projectId: string,
  parent: Project,
): Promise<void> {
  const seen = new Set<string>();
  let parentId = parent.parentId;

  while (parentId) {
    if (parentId === projectId) {
      throw new ValidationError("A project cannot be parented under one of its descendants.");
    }
    if (seen.has(parentId)) {
      throw new ValidationError("Project parent hierarchy already contains a cycle.");
    }
    seen.add(parentId);

    const ancestor = await services.projectService.get(parentId);
    if (!ancestor) return;
    parentId = ancestor.parentId;
  }
}

function parseNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ValidationError(`${label} must not be empty.`);
  return trimmed;
}

function formatProjectRow(project: Project): string {
  return [
    project.id.slice(0, 8),
    project.name,
    `archived:${project.archived ? "yes" : "no"}`,
    `favorite:${project.isFavorite ? "yes" : "no"}`,
    `view:${project.viewStyle}`,
  ].join("  ");
}
