const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/gi;
const RELATIVE_URL_BASE = "https://junban.invalid";

/**
 * Return a useful URL for logs/support output without credentials or signed values.
 * Userinfo, query parameters, and fragments are always removed.
 */
export function sanitizeUrlForLogging(value: string | URL | null | undefined): string {
  if (value === null || value === undefined) return "[unknown URL]";
  const raw = value instanceof URL ? value.toString() : value.trim();
  if (!raw) return "[empty URL]";

  try {
    const absolute = value instanceof URL || URL_SCHEME.test(raw) || raw.startsWith("//");
    const parsed =
      value instanceof URL ? new URL(value.toString()) : new URL(raw, RELATIVE_URL_BASE);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";

    if (!absolute && parsed.origin === RELATIVE_URL_BASE) {
      return parsed.pathname || "/";
    }
    return parsed.toString();
  } catch {
    return "[invalid URL]";
  }
}

/** Remove credentials and parameter values from absolute HTTP(S) URLs embedded in text. */
export function sanitizeUrlsInTextForLogging(value: string): string {
  return value.replace(URL_IN_TEXT, (url) => sanitizeUrlForLogging(url));
}
