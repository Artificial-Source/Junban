import { describe, expect, it } from "vitest";
import {
  LOCAL_PLUGIN_CONFIRMATION,
  validateApprovalPermissions,
  validateLocalPluginConfirmation,
} from "../../src/plugins/route-policy.js";

describe("plugin route policy", () => {
  it("requires explicit local confirmation for community plugin actions", () => {
    expect(validateLocalPluginConfirmation(undefined)).toEqual({
      ok: false,
      error:
        "Plugin install and permission approval require local confirmation that the plugin is trusted local code.",
    });
    expect(validateLocalPluginConfirmation(LOCAL_PLUGIN_CONFIRMATION)).toEqual({ ok: true });
  });

  it("validates approval permissions", () => {
    expect(validateApprovalPermissions(["task:read", "commands"])).toEqual({
      ok: true,
      permissions: ["task:read", "commands"],
    });
    expect(validateApprovalPermissions(["task:fly"])).toEqual({
      ok: false,
      error: "Invalid permissions: task:fly",
    });
  });
});
