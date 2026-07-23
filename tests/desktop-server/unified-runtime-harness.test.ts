import { describe, expect, it } from "vitest";
import {
  isPrivateTempPath,
  preparedArtifactPath,
} from "../../scripts/test-unified-desktop-runtime.mjs";

describe("unified desktop runtime harness helpers", () => {
  it("uses the prepared Tauri artifact by default and permits an explicit CI override", () => {
    expect(preparedArtifactPath({})).toContain("src-tauri/resources/desktop-server/artifact");
    expect(preparedArtifactPath({ JUNBAN_UNIFIED_DESKTOP_ARTIFACT: "fixture-artifact" })).toContain(
      "fixture-artifact",
    );
  });

  it("rejects /tmp disposable roots while accepting private home-cache locations", () => {
    expect(isPrivateTempPath("/tmp/junban-runtime")).toBe(false);
    expect(isPrivateTempPath("/tmp")).toBe(false);
    expect(isPrivateTempPath("/home/test/.cache/junban-runtime")).toBe(true);
  });
});
