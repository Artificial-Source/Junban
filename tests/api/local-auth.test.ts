import { describe, expect, it } from "vitest";
import {
  createLocalApiSessionCookie,
  createRuntimeApiToken,
  getBearerToken,
  getLocalApiSessionCookie,
  getPublicAuthMode,
  hasValidApiToken,
} from "../../src/api/local-auth.js";

describe("local API auth helpers", () => {
  it("uses configured API_TOKEN when provided", () => {
    expect(createRuntimeApiToken("configured")).toBe("configured");
    expect(getPublicAuthMode("configured")).toBe("configured");
  });

  it("generates a per-run token only when runtime sessions are enabled", () => {
    const token = createRuntimeApiToken(undefined);
    expect(token).toHaveLength(43);
    expect(getPublicAuthMode(undefined)).toBe("runtime");

    expect(createRuntimeApiToken(undefined, false)).toBeUndefined();
    expect(getPublicAuthMode(undefined, false)).toBe("unavailable");
  });

  it("accepts bearer, x-junban-token, and HttpOnly session-cookie credentials", () => {
    expect(getBearerToken("Bearer secret")).toBe("secret");
    const cookie = createLocalApiSessionCookie("secret");
    expect(getLocalApiSessionCookie(cookie)).toBe("secret");
    expect(hasValidApiToken({ authorization: "Bearer secret" }, "secret")).toBe(true);
    expect(hasValidApiToken({ "x-junban-token": "secret" }, "secret")).toBe(true);
    expect(hasValidApiToken({ cookie }, "secret")).toBe(true);
    expect(hasValidApiToken({ authorization: "Bearer wrong" }, "secret")).toBe(false);
  });
});
