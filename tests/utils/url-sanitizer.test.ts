import { describe, expect, it } from "vitest";
import {
  sanitizeUrlForLogging,
  sanitizeUrlsInTextForLogging,
} from "../../src/utils/url-sanitizer.js";

describe("sanitizeUrlForLogging", () => {
  it("removes userinfo, query values, and fragments while retaining origin and path", () => {
    expect(
      sanitizeUrlForLogging(
        "https://alice:password@plugins.example.com/releases/plugin.tar.gz?X-Amz-Signature=secret&api_key=key#download",
      ),
    ).toBe("https://plugins.example.com/releases/plugin.tar.gz");
  });

  it("sanitizes relative API URLs", () => {
    expect(sanitizeUrlForLogging("/api/plugins/install?api_key=secret#response")).toBe(
      "/api/plugins/install",
    );
  });

  it("redacts URLs embedded in network error messages", () => {
    expect(
      sanitizeUrlsInTextForLogging(
        "request to https://user:password@example.com/plugin.tgz?api_key=secret#token failed",
      ),
    ).toBe("request to https://example.com/plugin.tgz failed");
  });

  it("does not echo malformed URL input", () => {
    expect(sanitizeUrlForLogging("http://[invalid]?api_key=secret")).toBe("[invalid URL]");
  });
});
