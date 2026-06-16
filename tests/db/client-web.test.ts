import { describe, expect, it } from "vitest";
import { locateSqlJsFile } from "../../src/db/client-web.js";

describe("locateSqlJsFile", () => {
  it("uses the bundled Vite asset URL for sql.js wasm", () => {
    const url = locateSqlJsFile("sql-wasm.wasm");

    expect(url).toContain("sql-wasm");
    expect(url).toContain(".wasm");
    expect(url).not.toMatch(/^\/sql-wasm\//);
  });

  it("leaves non-wasm sql.js files unchanged", () => {
    expect(locateSqlJsFile("sql-wasm.js")).toBe("sql-wasm.js");
  });
});
