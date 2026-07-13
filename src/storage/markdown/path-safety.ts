import path from "node:path";
import { StorageError } from "../../core/errors.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../../utils/safe-id.js";
import { metadataFilename } from "../markdown-utils.js";

export function assertSafeMarkdownId(value: string, label: string): void {
  if (!isSafeIdSegment(value)) {
    throw new StorageError(getSafeIdSegmentDescription(label));
  }
}

function containedMetadataPath(
  directory: string,
  filename: string,
  id: string,
  label: string,
): string {
  const root = path.resolve(directory);
  const candidate = path.resolve(root, filename);
  if (candidate !== root && candidate.startsWith(`${root}${path.sep}`)) {
    return candidate;
  }
  throw new StorageError(`Path escaped markdown metadata directory for ${label}: ${id}`);
}

/** Return the canonical full-ID-encoded metadata path. */
export function safeMetadataPath(
  directory: string,
  id: string,
  extension: ".yaml" | ".json",
  label: string,
): string {
  assertSafeMarkdownId(id, label);
  return containedMetadataPath(directory, metadataFilename(id, extension), id, label);
}

/** Return the pre-full-ID metadata path for compatibility and exact migration checks. */
export function legacyMetadataPath(
  directory: string,
  id: string,
  extension: ".yaml" | ".json",
  label: string,
): string {
  assertSafeMarkdownId(id, label);
  return containedMetadataPath(directory, `${id}${extension}`, id, label);
}
