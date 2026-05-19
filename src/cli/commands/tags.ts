import type { AppServices } from "../../bootstrap.js";
import { NotFoundError, ValidationError } from "../../core/errors.js";
import type { Tag } from "../../core/types.js";

interface TagListOptions {
  json?: boolean;
}

interface TagCreateOptions {
  color?: string;
  json?: boolean;
}

interface JsonOptions {
  json?: boolean;
}

export async function listTags(services: AppServices, options: TagListOptions = {}): Promise<void> {
  const tags = await services.tagService.list();

  if (options.json) {
    console.log(JSON.stringify(tags, null, 2));
    return;
  }

  if (tags.length === 0) {
    console.log("No tags found.");
    return;
  }

  for (const tag of tags) {
    console.log(formatTagRow(tag));
  }
}

export async function createTag(
  name: string,
  services: AppServices,
  options: TagCreateOptions = {},
): Promise<void> {
  const tagName = name.trim();
  if (!tagName) throw new ValidationError("Tag name must not be empty.");

  const tag = await services.tagService.create(tagName, options.color);

  if (options.json) {
    console.log(JSON.stringify(tag, null, 2));
    return;
  }

  console.log(`Created tag: #${tag.name} [${tag.id.slice(0, 8)}]`);
}

export async function deleteTag(
  idOrName: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const tag = await resolveTag(services, idOrName);
  const deleted = await services.tagService.delete(tag.id);
  if (!deleted) throw new NotFoundError("Tag", idOrName);

  if (options.json) {
    console.log(JSON.stringify({ deleted: true, id: tag.id, name: tag.name }, null, 2));
    return;
  }

  console.log(`Deleted tag: #${tag.name} [${tag.id.slice(0, 8)}]`);
}

async function resolveTag(services: AppServices, idOrName: string): Promise<Tag> {
  const tags = await services.tagService.list();
  const byId = tags.find((tag) => tag.id === idOrName);
  if (byId) return byId;

  const byName = await services.tagService.getByName(idOrName);
  if (byName) return byName;

  throw new NotFoundError("Tag", idOrName);
}

function formatTagRow(tag: Tag): string {
  return [tag.id.slice(0, 8), `#${tag.name}`, tag.color].join("  ");
}
