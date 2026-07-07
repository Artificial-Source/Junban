import { describe, expect, it } from "vitest";
import {
  getAllowedApiHosts,
  isAllowedHostHeader,
  isLoopbackAddress,
  isLoopbackHost,
  normalizeHostName,
  validateApiExposure,
} from "../../src/config/api-exposure.js";

const baseEnv = {
  API_ALLOWED_HOSTS: "",
  API_ALLOWED_ORIGINS: "",
};

describe("API exposure validation", () => {
  it("normalizes host headers", () => {
    expect(normalizeHostName("localhost:4822")).toBe("localhost");
    expect(normalizeHostName("127.0.0.1:4822")).toBe("127.0.0.1");
    expect(normalizeHostName("[::1]:4822")).toBe("::1");
  });

  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("localhost:4822")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.10")).toBe(false);
  });

  it("recognizes loopback remote addresses for dev API exposure checks", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.99.1.2")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.10")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });

  it("allows loopback binds without a configured token because a per-run token is generated", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();
  });

  it("allows non-loopback binds with an explicit token", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "0.0.0.0",
        API_TOKEN: "secret",
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();
  });

  it("rejects the legacy unauthenticated LAN override", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: true,
      }),
    ).toThrow(/no longer disables authentication/);
  });

  it("rejects non-loopback binds without a token", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).toThrow(/Refusing to bind/);
  });

  it("builds allowed host names from loopback defaults, API host, explicit hosts, and origins", () => {
    const hosts = getAllowedApiHosts({
      API_HOST: "192.168.1.10",
      API_ALLOWED_HOSTS: "junban.local, [fd00::1]:4822",
      API_ALLOWED_ORIGINS: "http://app.local:5173,not-a-url",
    });

    expect(hosts).toEqual(
      new Set([
        "localhost",
        "127.0.0.1",
        "::1",
        "192.168.1.10",
        "junban.local",
        "fd00::1",
        "app.local",
      ]),
    );
  });

  it("validates Host headers against the allowed host set", () => {
    const env = {
      API_HOST: "127.0.0.1",
      API_ALLOWED_HOSTS: "junban.local",
      API_ALLOWED_ORIGINS: "http://app.local:5173",
    };

    expect(isAllowedHostHeader("localhost:4822", env)).toBe(true);
    expect(isAllowedHostHeader("junban.local:4822", env)).toBe(true);
    expect(isAllowedHostHeader("app.local:4822", env)).toBe(true);
    expect(isAllowedHostHeader("evil.test:4822", env)).toBe(false);
    expect(isAllowedHostHeader(undefined, env)).toBe(false);
  });
});
