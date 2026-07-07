import { describe, it, expect, vi } from "vitest";

const lookupMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
  lookup: lookupMock,
}));

import {
  resolveOutboundNetworkUrl,
  validateOutboundNetworkUrl,
} from "../../src/plugins/network-policy.js";

describe("validateOutboundNetworkUrl", () => {
  it("allows public HTTPS URLs", () => {
    const url = validateOutboundNetworkUrl("https://example.com/plugin.tgz", {
      context: "test",
      requireHttps: true,
    });
    expect(url.hostname).toBe("example.com");
  });

  it("blocks private IPv4 ranges", () => {
    expect(() =>
      validateOutboundNetworkUrl("http://192.168.1.20/secret", {
        context: "test",
      }),
    ).toThrow(/private\/special-use IPv4 ranges are not allowed/);
  });

  it("blocks special-use IPv4 ranges", () => {
    for (const url of [
      "http://198.18.0.1/benchmark",
      "http://224.0.0.1/multicast",
      "http://203.0.113.10/docs",
    ]) {
      expect(() =>
        validateOutboundNetworkUrl(url, {
          context: "test",
        }),
      ).toThrow(/private\/special-use IPv4 ranges are not allowed/);
    }
  });

  it("blocks internal hostname suffixes", () => {
    expect(() =>
      validateOutboundNetworkUrl("https://service.internal/api", {
        context: "test",
      }),
    ).toThrow(/internal hostnames are not allowed/);
  });

  it("blocks file scheme", () => {
    expect(() =>
      validateOutboundNetworkUrl("file:///etc/passwd", {
        context: "test",
      }),
    ).toThrow(/http\/https only/);
  });

  it("blocks IPv4-mapped IPv6 dotted loopback", () => {
    expect(() =>
      validateOutboundNetworkUrl("http://[::ffff:127.0.0.1]/", {
        context: "test",
      }),
    ).toThrow(/local\/private IPv6 ranges are not allowed/);
  });

  it("blocks IPv4-mapped IPv6 hex-colon loopback", () => {
    expect(() =>
      validateOutboundNetworkUrl("http://[::ffff:7f00:1]/", {
        context: "test",
      }),
    ).toThrow(/local\/private IPv6 ranges are not allowed/);
  });

  it("blocks IPv4-mapped IPv6 hex-colon private ranges", () => {
    expect(() =>
      validateOutboundNetworkUrl("http://[::ffff:c0a8:0102]/", {
        context: "test",
      }),
    ).toThrow(/local\/private IPv6 ranges are not allowed/);
  });

  it("blocks special-use IPv6 ranges", () => {
    for (const url of ["http://[2001:db8::1]/", "http://[2001:2::1]/", "http://[ff02::1]/"]) {
      expect(() =>
        validateOutboundNetworkUrl(url, {
          context: "test",
        }),
      ).toThrow(/local\/private IPv6 ranges are not allowed/);
    }
  });

  it("enforces HTTPS for install flows", () => {
    expect(() =>
      validateOutboundNetworkUrl("http://example.com/plugin.tgz", {
        context: "plugin install download",
        requireHttps: true,
      }),
    ).toThrow(/HTTPS is required/);
  });

  it("blocks public hostnames that resolve to private addresses", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);

    await expect(
      resolveOutboundNetworkUrl("https://public.example/resource", { context: "test" }),
    ).rejects.toThrow(/resolved address "127\.0\.0\.1" is not allowed/);
  });

  it("blocks public hostnames that resolve to special-use addresses", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "198.18.0.10", family: 4 }]);

    await expect(
      resolveOutboundNetworkUrl("https://public.example/resource", { context: "test" }),
    ).rejects.toThrow(/resolved address "198\.18\.0\.10" is not allowed/);
  });

  it("returns validated public DNS addresses for fetch pinning", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);

    const result = await resolveOutboundNetworkUrl("https://example.com/resource", {
      context: "test",
    });

    expect(result.url.hostname).toBe("example.com");
    expect(result.addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });
});
