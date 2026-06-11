const SAFE_ID_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isSafeIdSegment(value: string): boolean {
  return SAFE_ID_SEGMENT_RE.test(value);
}

export function getSafeIdSegmentDescription(label = "ID"): string {
  return `${label} must be 1-128 URL-safe characters: A-Z, a-z, 0-9, underscore, or dash`;
}
