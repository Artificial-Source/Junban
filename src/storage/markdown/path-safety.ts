import path from "node:path";
import { StorageError } from "../../core/errors.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../../utils/safe-id.js";

export function assertSafeMarkdownId(value: string, label: string): void {
  if (!isSafeIdSegment(value)) {
    throw new StorageError(getSafeIdSegmentDescription(label));
  }
}

export function safeMetadataPath(
  directory: string,
  id: string,
  extension: ".yaml" | ".json",
  label: string,
): string {
  assertSafeMarkdownId(id, label);
  const root = path.resolve(directory);
  const candidate = path.resolve(root, `${id}${extension}`);
  if (candidate !== root && candidate.startsWith(`${root}${path.sep}`)) {
    return candidate;
  }
  throw new StorageError(`Path escaped markdown metadata directory for ${label}: ${id}`);
}
