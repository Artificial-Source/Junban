import { describe, expect, it } from "vitest";
import {
  PLUGIN_INSTALL_FAILURE_CODES,
  pluginInstallFailure,
  pluginInstallFailureStatus,
} from "../../src/plugins/install-result.js";

describe("pluginInstallFailureStatus", () => {
  it.each([
    [PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST, 400],
    [PLUGIN_INSTALL_FAILURE_CODES.CONFLICT, 409],
    [PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_TOO_LARGE, 413],
    [PLUGIN_INSTALL_FAILURE_CODES.DIGEST_MISMATCH, 422],
    [PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_INVALID, 422],
    [PLUGIN_INSTALL_FAILURE_CODES.MANIFEST_INVALID, 422],
    [PLUGIN_INSTALL_FAILURE_CODES.INCOMPATIBLE, 422],
    [PLUGIN_INSTALL_FAILURE_CODES.PERMISSION_DENIED, 500],
    [PLUGIN_INSTALL_FAILURE_CODES.FILESYSTEM_FAILED, 500],
    [PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED, 502],
  ] as const)("maps %s to HTTP %i", (code, status) => {
    expect(pluginInstallFailureStatus(pluginInstallFailure(code, "safe failure"))).toBe(status);
  });
});
