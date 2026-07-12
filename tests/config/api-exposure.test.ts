import { describe, expect, it } from "vitest";
import {
  getAllowedApiHosts,
  isAllowedHostHeader,
  isLocalDevSessionRequest,
  isLoopbackAddress,
  isLoopbackHost,
  normalizeHostName,
  validateApiExposure,
} from "../../src/config/api-exposure.js";

const baseEnv = {
  JUNBAN_PROFILE: "daily" as const,
  API_LOCAL_DEV_SESSION: false,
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

  it("allows loopback standalone binds without enabling credential bootstrap", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();
  });

  it("allows explicit local development sessions only with the dev profile and loopback bind", () => {
    expect(() =>
      validateApiExposure({
        ...baseEnv,
        JUNBAN_PROFILE: "dev",
        API_LOCAL_DEV_SESSION: true,
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).not.toThrow();

    expect(() =>
      validateApiExposure({
        ...baseEnv,
        API_LOCAL_DEV_SESSION: true,
        API_HOST: "127.0.0.1",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).toThrow(/dev storage profile/);

    expect(() =>
      validateApiExposure({
        ...baseEnv,
        JUNBAN_PROFILE: "dev",
        API_LOCAL_DEV_SESSION: true,
        API_HOST: "0.0.0.0",
        API_TOKEN: undefined,
        API_ALLOW_UNAUTHENTICATED_LAN: false,
      }),
    ).toThrow(/loopback API_HOST/);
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

  it("accepts local dev session bootstrap only on direct loopback requests", () => {
    const directRequest = {
      remoteAddress: "127.0.0.1",
      host: "localhost:4822",
      origin: "http://localhost:5173",
      headers: new Headers(),
    };

    expect(isLocalDevSessionRequest(directRequest)).toBe(true);
    expect(isLocalDevSessionRequest({ ...directRequest, remoteAddress: "192.168.1.10" })).toBe(
      false,
    );
  });

  it("rejects reverse-proxy-equivalent local session requests even when external values are allowlisted", () => {
    const proxyEnv = {
      API_HOST: "127.0.0.1",
      API_ALLOWED_HOSTS: "junban.example.com",
      API_ALLOWED_ORIGINS: "https://app.example.com",
    };
    expect(isAllowedHostHeader("junban.example.com", proxyEnv)).toBe(true);
    expect(getAllowedApiHosts(proxyEnv)).toContain("app.example.com");

    const directRequest = {
      remoteAddress: "127.0.0.1",
      host: "localhost:4822",
      origin: "http://localhost:5173",
      headers: new Headers(),
    };

    // API_ALLOWED_HOSTS may allow this Host for token-authenticated requests,
    // but it must never qualify for local credential bootstrap.
    expect(isLocalDevSessionRequest({ ...directRequest, host: "junban.example.com" })).toBe(false);
    // API_ALLOWED_ORIGINS may allow this browser origin for CORS, but not bootstrap.
    expect(isLocalDevSessionRequest({ ...directRequest, origin: "https://app.example.com" })).toBe(
      false,
    );
    expect(
      isLocalDevSessionRequest({
        ...directRequest,
        headers: new Headers({ Forwarded: "for=203.0.113.10;proto=https" }),
      }),
    ).toBe(false);
    expect(
      isLocalDevSessionRequest({
        ...directRequest,
        headers: new Headers({ "X-Forwarded-For": "203.0.113.10" }),
      }),
    ).toBe(false);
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
