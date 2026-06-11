import { describe, expect, it } from "vitest";
import { isLoopbackHost, validateApiExposure } from "../../src/config/api-exposure.js";

describe("API exposure validation", () => {
  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.10")).toBe(false);
  });

  it("allows loopback binds without a token", () => {
    expect(() =>
      validateApiExposure({
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();
  });

  it("allows non-loopback binds with a token", () => {
    expect(() =>
      validateApiExposure({
        API_HOST: "0.0.0.0",
        API_TOKEN: "secret",
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();
  });

  it("allows explicit unauthenticated LAN override", () => {
    expect(() =>
      validateApiExposure({
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: true,
      }),
    ).not.toThrow();
  });

  it("rejects non-loopback binds without a token or override", () => {
    expect(() =>
      validateApiExposure({
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).toThrow(/Refusing to bind/);
  });
});
