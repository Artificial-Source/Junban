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

  it("recognizes loopback hosts and remote addresses", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("localhost:4822")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackAddress("127.99.1.2")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.10")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });

  it("allows a loopback bind but does not treat it as authentication", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
      }),
    ).not.toThrow();
  });

  it("allows non-loopback binds only with an explicit token", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "0.0.0.0",
        API_TOKEN: "secret",
      }),
    ).not.toThrow();

    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
      }),
    ).toThrow(/without API_TOKEN/);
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
