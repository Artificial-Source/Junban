import { describe, expect, it } from "vitest";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
} from "../../src/core/errors.js";
import { toMcpError } from "../../src/mcp/errors.js";

describe("MCP error mapping", () => {
  it("preserves actionable Markdown capacity failures", () => {
    const mapped = toMcpError(new MarkdownVaultCapacityError(15_000, 15_000, 15_001));

    expect(mapped).toEqual({
      content: [
        {
          type: "text",
          text: expect.stringMatching(
            new RegExp(
              `${MARKDOWN_VAULT_CAPACITY_ERROR_CODE}.*junban storage migrate.*SQLite`,
              "i",
            ),
          ),
        },
      ],
      isError: true,
    });
  });
});
