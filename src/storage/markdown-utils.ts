import YAML from "yaml";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";

const CANONICAL_SLUG_LENGTH = 32;
const BASE32_ALPHABET = "0123456789abcdefghijklmnopqrstuv";

/** Parse YAML frontmatter + body from a markdown string. */
export function parseFrontmatter(content: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: content };
  }
  const frontmatter = YAML.parse(match[1]) ?? {};
  return { frontmatter, body: match[2] };
}

/** Serialize frontmatter + body back to a markdown string. Keys are sorted alphabetically. */
export function serializeFrontmatter(frontmatter: Record<string, unknown>, body: string): string {
  // Sort keys alphabetically for minimal git diffs
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(frontmatter).sort()) {
    sorted[key] = frontmatter[key];
  }
  const yaml = YAML.stringify(sorted, { lineWidth: 0 }).trimEnd();
  const trailing = body.endsWith("\n") ? "" : "\n";
  return `---\n${yaml}\n---\n${body}${trailing}`;
}

/** Slugify a string for filesystem use. */
export function slugify(str: string): string {
  return str
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics
    .replace(/[^a-z0-9]+/g, "-") // non-alphanumeric → dash
    .replace(/^-+|-+$/g, "") // trim leading/trailing dashes
    .replace(/-{2,}/g, "-"); // collapse consecutive dashes
}

/**
 * Encode the complete record ID into a lowercase, case-insensitive-filesystem-safe
 * token. The encoding is injective for every supported Junban ID, unlike the
 * legacy final-six-character suffix.
 */
export function idPathToken(id: string): string {
  if (!isSafeIdSegment(id)) {
    throw new Error(getSafeIdSegmentDescription("Markdown record ID"));
  }

  const bytes = Buffer.from(id, "utf-8");
  let accumulator = 0;
  let bits = 0;
  let encoded = "";
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += BASE32_ALPHABET[(accumulator >>> bits) & 31];
      accumulator &= (1 << bits) - 1;
    }
  }
  if (bits > 0) encoded += BASE32_ALPHABET[(accumulator << (5 - bits)) & 31];
  return `id-${encoded}`;
}

/** Decode a canonical full-ID token, rejecting malformed and non-canonical aliases. */
export function idFromPathToken(token: string): string | undefined {
  if (!token.startsWith("id-") || token.length === 3) return undefined;

  let accumulator = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const character of token.slice(3)) {
    const value = BASE32_ALPHABET.indexOf(character);
    if (value < 0) return undefined;
    accumulator = (accumulator << 5) | value;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 0xff);
      accumulator &= (1 << bits) - 1;
    }
  }
  if (accumulator !== 0) return undefined;

  const id = Buffer.from(bytes).toString("utf-8");
  if (!isSafeIdSegment(id) || idPathToken(id) !== token) return undefined;
  return id;
}

/** Generate an injective, case-insensitive-filesystem-safe metadata filename. */
export function metadataFilename(id: string, extension: ".yaml" | ".json" = ".yaml"): string {
  return `${idPathToken(id)}${extension}`;
}

function canonicalSlug(value: string, fallback: string): string {
  return (slugify(value) || fallback).slice(0, CANONICAL_SLUG_LENGTH);
}

/** Generate a collision-proof task filename from its readable title and complete ID. */
export function taskFilename(title: string, id: string): string {
  return `${canonicalSlug(title, "untitled")}--${idPathToken(id)}.md`;
}

/** Generate a collision-proof project directory name from its readable name and complete ID. */
export function projectDirectoryName(name: string, id: string): string {
  return `${canonicalSlug(name, "project")}--${idPathToken(id)}`;
}

/** Path format written before the full-ID migration. Loading remains filename-agnostic. */
export function legacyTaskFilename(title: string, id: string): string {
  const slug = slugify(title) || "untitled";
  return `${slug}-${id.slice(-6)}.md`;
}

/**
 * Parse a .md file into a TaskRow-compatible object + extract tag names.
 * The first `# heading` is the title; body after heading is description.
 * `projectId` is passed in (implicit from directory location).
 */
export function parseTaskFile(
  content: string,
  projectId: string | null,
): {
  task: {
    id: string;
    title: string;
    description: string | null;
    status: "pending" | "completed" | "cancelled";
    priority: number | null;
    dueDate: string | null;
    dueTime: boolean;
    completedAt: string | null;
    projectId: string | null;
    recurrence: string | null;
    recurrenceSourceId: string | null;
    creationIdentity: string | null;
    creationFingerprint: string | null;
    parentId: string | null;
    remindAt: string | null;
    estimatedMinutes: number | null;
    actualMinutes: number | null;
    deadline: string | null;
    isSomeday: boolean;
    sectionId: string | null;
    dreadLevel: number | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  };
  tagNames: string[];
} {
  const { frontmatter, body } = parseFrontmatter(content);

  // Extract title from first # heading
  const headingMatch = body.match(/^#\s+(.+)$/m);
  const title = headingMatch ? headingMatch[1].trim() : "Untitled";

  // Description is everything after the heading line
  let description: string | null = null;
  if (headingMatch) {
    const afterHeading = body.slice(body.indexOf(headingMatch[0]) + headingMatch[0].length).trim();
    description = afterHeading || null;
  }

  const tagNames: string[] = Array.isArray(frontmatter.tags) ? (frontmatter.tags as string[]) : [];

  return {
    task: {
      id: String(frontmatter.id ?? ""),
      title,
      description,
      status: (frontmatter.status as "pending" | "completed" | "cancelled") ?? "pending",
      priority: frontmatter.priority != null ? Number(frontmatter.priority) : null,
      dueDate: frontmatter.dueDate != null ? String(frontmatter.dueDate) : null,
      dueTime: Boolean(frontmatter.dueTime ?? false),
      completedAt: frontmatter.completedAt != null ? String(frontmatter.completedAt) : null,
      projectId,
      recurrence: frontmatter.recurrence != null ? String(frontmatter.recurrence) : null,
      recurrenceSourceId:
        frontmatter.recurrenceSourceId != null ? String(frontmatter.recurrenceSourceId) : null,
      creationIdentity:
        frontmatter.creationIdentity != null ? String(frontmatter.creationIdentity) : null,
      creationFingerprint:
        frontmatter.creationFingerprint != null ? String(frontmatter.creationFingerprint) : null,
      parentId: frontmatter.parentId != null ? String(frontmatter.parentId) : null,
      remindAt: frontmatter.remindAt != null ? String(frontmatter.remindAt) : null,
      estimatedMinutes:
        frontmatter.estimatedMinutes != null ? Number(frontmatter.estimatedMinutes) : null,
      actualMinutes: frontmatter.actualMinutes != null ? Number(frontmatter.actualMinutes) : null,
      deadline: frontmatter.deadline != null ? String(frontmatter.deadline) : null,
      isSomeday: Boolean(frontmatter.isSomeday ?? false),
      sectionId: frontmatter.sectionId != null ? String(frontmatter.sectionId) : null,
      dreadLevel: frontmatter.dreadLevel != null ? Number(frontmatter.dreadLevel) : null,
      sortOrder: Number(frontmatter.sortOrder ?? 0),
      createdAt: String(frontmatter.createdAt ?? new Date().toISOString()),
      updatedAt: String(frontmatter.updatedAt ?? new Date().toISOString()),
    },
    tagNames,
  };
}

/**
 * Serialize a TaskRow + description + tag names into a .md file content string.
 * Tags are stored as names in frontmatter (not IDs) for readability.
 */
export function serializeTaskFile(
  task: {
    id: string;
    status: "pending" | "completed" | "cancelled";
    priority: number | null;
    dueDate: string | null;
    dueTime: boolean;
    completedAt: string | null;
    recurrence: string | null;
    recurrenceSourceId?: string | null;
    creationIdentity?: string | null;
    creationFingerprint?: string | null;
    parentId?: string | null;
    remindAt?: string | null;
    estimatedMinutes?: number | null;
    actualMinutes?: number | null;
    deadline?: string | null;
    isSomeday?: boolean;
    sectionId?: string | null;
    dreadLevel?: number | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  },
  title: string,
  description: string | null,
  tagNames: string[],
): string {
  const frontmatter: Record<string, unknown> = {
    id: task.id,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate,
    dueTime: task.dueTime,
    completedAt: task.completedAt,
    recurrence: task.recurrence,
    recurrenceSourceId: task.recurrenceSourceId ?? null,
    creationIdentity: task.creationIdentity ?? null,
    creationFingerprint: task.creationFingerprint ?? null,
    parentId: task.parentId ?? null,
    remindAt: task.remindAt ?? null,
    estimatedMinutes: task.estimatedMinutes ?? null,
    actualMinutes: task.actualMinutes ?? null,
    deadline: task.deadline ?? null,
    isSomeday: task.isSomeday ?? false,
    sectionId: task.sectionId ?? null,
    dreadLevel: task.dreadLevel ?? null,
    sortOrder: task.sortOrder,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };

  if (tagNames.length > 0) {
    frontmatter.tags = tagNames;
  }

  // Remove null values — cleaner YAML
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === null) {
      frontmatter[key] = null;
    }
  }

  const bodyParts = [`# ${title}`];
  if (description) {
    bodyParts.push("", description);
  }
  const body = bodyParts.join("\n") + "\n";

  return serializeFrontmatter(frontmatter, body);
}
