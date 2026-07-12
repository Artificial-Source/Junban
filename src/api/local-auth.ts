import { timingSafeEqual } from "node:crypto";

export function getBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token] = header.split(" ", 2);
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function safeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function hasValidApiToken(
  headers: {
    authorization?: string | string[];
    "x-junban-token"?: string | string[];
  },
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken) return false;

  const authorization = firstHeader(headers.authorization);
  const junbanToken = firstHeader(headers["x-junban-token"]);
  return (
    safeEqual(getBearerToken(authorization), expectedToken) || safeEqual(junbanToken, expectedToken)
  );
}
