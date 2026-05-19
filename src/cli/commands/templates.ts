import type { AppServices } from "../../bootstrap.js";
import { NotFoundError, ValidationError } from "../../core/errors.js";
import type { CreateTemplateInput, TaskTemplate, UpdateTemplateInput } from "../../core/types.js";
import { parsePriorityOption, parseRecurrenceOption, parseTagsOption } from "../options.js";

interface TemplateListOptions {
  json?: boolean;
}

interface TemplateCreateOptions {
  title?: string;
  description?: string;
  priority?: string;
  tags?: string | string[];
  project?: string;
  recurrence?: string;
  json?: boolean;
}

interface TemplateEditOptions extends TemplateCreateOptions {
  clearProject?: boolean;
  clearRecurrence?: boolean;
}

interface TemplateRunOptions {
  var?: string | string[];
  json?: boolean;
}

interface JsonOptions {
  json?: boolean;
}

export async function listTemplates(
  services: AppServices,
  options: TemplateListOptions = {},
): Promise<void> {
  const templates = await services.templateService.list();

  if (options.json) {
    console.log(JSON.stringify(templates, null, 2));
    return;
  }

  if (templates.length === 0) {
    console.log("No templates found.");
    return;
  }

  const projectNames = await getProjectNamesById(services);
  for (const template of templates) {
    console.log(formatTemplateRow(template, projectNames));
  }
}

export async function createTemplate(
  name: string,
  services: AppServices,
  options: TemplateCreateOptions,
): Promise<void> {
  const input = await buildCreateInput(name, options, services);
  const template = await services.templateService.create(input);

  if (options.json) {
    console.log(JSON.stringify(template, null, 2));
    return;
  }

  console.log(`Created template: ${template.name} [${template.id.slice(0, 8)}]`);
}

export async function editTemplate(
  id: string,
  services: AppServices,
  options: TemplateEditOptions,
): Promise<void> {
  validateTemplateEditConflicts(options);
  const updates = await buildUpdateInput(options, services);

  if (Object.keys(updates).length === 0) {
    throw new ValidationError(
      "No updates provided. Use --title, --description, --priority, --tags, --project, " +
        "--clear-project, --recurrence, or --clear-recurrence.",
    );
  }

  const template = await services.templateService.update(id, updates);

  if (options.json) {
    console.log(JSON.stringify(template, null, 2));
    return;
  }

  console.log(`Updated template: ${template.name} [${template.id.slice(0, 8)}]`);
}

export async function deleteTemplate(
  id: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const template = await services.templateService.get(id);
  if (!template) throw new NotFoundError("Template", id);

  const deleted = await services.templateService.delete(id);
  if (!deleted) throw new NotFoundError("Template", id);

  if (options.json) {
    console.log(JSON.stringify({ deleted: true, id: template.id, name: template.name }, null, 2));
    return;
  }

  console.log(`Deleted template: ${template.name} [${template.id.slice(0, 8)}]`);
}

export async function runTemplate(
  id: string,
  services: AppServices,
  options: TemplateRunOptions = {},
): Promise<void> {
  const variables = parseTemplateVariables(options.var);
  const task = await services.templateService.instantiate(id, variables);

  if (options.json) {
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  console.log(`Created from template: ${task.title} [${task.id.slice(0, 8)}]`);
}

async function buildCreateInput(
  name: string,
  options: TemplateCreateOptions,
  services: AppServices,
): Promise<CreateTemplateInput> {
  if (options.title === undefined) {
    throw new ValidationError("Template title is required. Use --title <title>.");
  }

  const input: CreateTemplateInput = {
    name: parseNonEmpty(name, "Template name"),
    title: parseNonEmpty(options.title, "Template title"),
    tags: [],
  };

  await applyTemplateOptions(input, options, services);
  return input;
}

async function buildUpdateInput(
  options: TemplateEditOptions,
  services: AppServices,
): Promise<UpdateTemplateInput> {
  const updates: UpdateTemplateInput = {};
  await applyTemplateOptions(updates, options, services);

  if (options.clearProject) updates.projectId = null;
  if (options.clearRecurrence) updates.recurrence = null;

  return updates;
}

async function applyTemplateOptions(
  input: UpdateTemplateInput,
  options: TemplateCreateOptions,
  services: AppServices,
): Promise<void> {
  if (options.title !== undefined) input.title = parseNonEmpty(options.title, "Template title");
  if (options.description !== undefined) input.description = options.description;
  if (options.priority !== undefined) input.priority = parsePriorityOption(options.priority);
  if (options.tags !== undefined) input.tags = parseTagsOption(options.tags);
  if (options.project !== undefined) {
    const projectName = parseNonEmpty(options.project, "Project name");
    const project = await services.projectService.getByName(projectName);
    if (!project) throw new NotFoundError("Project", projectName);
    input.projectId = project.id;
  }
  if (options.recurrence !== undefined)
    input.recurrence = parseRecurrenceOption(options.recurrence);
}

function validateTemplateEditConflicts(options: TemplateEditOptions): void {
  if (options.project !== undefined && options.clearProject) {
    throw new ValidationError("Use either --project or --clear-project, not both.");
  }
  if (options.recurrence !== undefined && options.clearRecurrence) {
    throw new ValidationError("Use either --recurrence or --clear-recurrence, not both.");
  }
}

function parseTemplateVariables(
  raw: string | string[] | undefined,
): Record<string, string> | undefined {
  const entries = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  if (entries.length === 0) return undefined;

  const variables: Record<string, string> = {};
  for (const entry of entries) {
    const separator = entry.indexOf("=");
    if (separator <= 0) {
      throw new ValidationError("Template variables must use key=value format.");
    }

    const key = entry.slice(0, separator).trim();
    if (!key) throw new ValidationError("Template variable keys must not be empty.");
    variables[key] = entry.slice(separator + 1);
  }

  return variables;
}

async function getProjectNamesById(services: AppServices): Promise<Map<string, string>> {
  const projects = await services.projectService.list();
  return new Map(projects.map((project) => [project.id, project.name]));
}

function parseNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ValidationError(`${label} must not be empty.`);
  return trimmed;
}

function formatTemplateRow(template: TaskTemplate, projectNames: Map<string, string>): string {
  const parts = [template.id.slice(0, 8), template.name, `title:${template.title}`];
  if (template.priority) parts.push(`P${template.priority}`);
  if (template.tags.length > 0) parts.push(template.tags.map((tag) => `#${tag}`).join(" "));
  if (template.projectId) {
    parts.push(`+${projectNames.get(template.projectId) ?? template.projectId}`);
  }
  if (template.recurrence) parts.push(template.recurrence);
  return parts.join("  ");
}
