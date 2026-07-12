import { z } from "zod";

export const SHA256_DIGEST_PATTERN = /^[a-f\d]{64}$/i;
export const Sha256Digest = z
  .string()
  .regex(SHA256_DIGEST_PATTERN, "SHA-256 digest must be exactly 64 hexadecimal characters");

/** Validate and normalize an expected package digest at every install boundary. */
export function normalizeSha256Digest(value: unknown): string {
  const parsed = Sha256Digest.safeParse(value);
  if (!parsed.success) {
    throw new Error("SHA-256 digest must be exactly 64 hexadecimal characters");
  }
  return parsed.data.toLowerCase();
}
