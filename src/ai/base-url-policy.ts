const ALLOWED_CLOUD_AI_BASE_URL_HOSTS = [
  "openai.com",
  "anthropic.com",
  "openrouter.ai",
  "groq.com",
  "dashscope.aliyuncs.com",
  "api.deepseek.com",
  "generativelanguage.googleapis.com",
  "api.moonshot.cn",
  "api.mistral.ai",
  "open.bigmodel.cn",
] as const;

/**
 * Validate user-supplied AI provider base URLs.
 *
 * Used by API/Vite route layers to reduce SSRF risk:
 * - allow localhost URLs for local providers (ollama/lmstudio)
 * - allow known cloud provider domains (exact or subdomain)
 */
export function isAllowedAIBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl.trim());
    if (!parsed.protocol || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      return false;
    }

    if (parsed.username || parsed.password) {
      return false;
    }

    const host = parsed.hostname.toLowerCase();

    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
      return true;
    }

    if (isPrivateOrLocalAddress(host)) {
      return false;
    }

    if (parsed.protocol !== "https:") {
      return false;
    }

    return ALLOWED_CLOUD_AI_BASE_URL_HOSTS.some((allowedHost) =>
      matchesHostOrSubdomain(host, allowedHost),
    );
  } catch {
    return false;
  }
}

function matchesHostOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function isPrivateOrLocalAddress(host: string): boolean {
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((octet) => octet > 255)) return true;
    const [a, b] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  return (
    host === "0.0.0.0" ||
    host === "::" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}
