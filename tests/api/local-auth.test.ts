import { describe, expect, it } from "vitest";
import { getBearerToken, hasValidApiToken } from "../../src/api/local-auth.js";

describe("local API auth helpers", () => {
  it("accepts an explicitly configured bearer or x-junban-token credential", () => {
    expect(getBearerToken("Bearer secret")).toBe("secret");
    expect(hasValidApiToken({ authorization: "Bearer secret" }, "secret")).toBe(true);
    expect(hasValidApiToken({ "x-junban-token": "secret" }, "secret")).toBe(true);
    expect(hasValidApiToken({ authorization: "Bearer wrong" }, "secret")).toBe(false);
  });

  it("does not authenticate without an explicitly configured token", () => {
    expect(hasValidApiToken({ authorization: "Bearer anything" }, undefined)).toBe(false);
  });

  it("does not accept the removed runtime session cookie", () => {
    expect(
      hasValidApiToken(
        { authorization: undefined, cookie: "junban_api_session=discoverable" } as {
          authorization?: string;
          cookie?: string;
        },
        "discoverable",
      ),
    ).toBe(false);
  });
});
