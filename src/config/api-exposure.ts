import type { Env } from "./env.js";

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

export function validateApiExposure(
  env: Pick<Env, "API_HOST" | "API_TOKEN" | "API_ALLOW_UNAUTHENTICATED_LAN">,
): void {
  if (env.API_TOKEN || env.API_ALLOW_UNAUTHENTICATED_LAN || isLoopbackHost(env.API_HOST)) {
    return;
  }

  throw new Error(
    "Refusing to bind the API to a non-loopback host without API_TOKEN. Set API_TOKEN or API_ALLOW_UNAUTHENTICATED_LAN=true to acknowledge the risk.",
  );
}
