import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServices = vi.fn();

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  handleResponse: async (res: Response) => res.json(),
  handleVoidResponse: async () => {},
}));

vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: () => mockGetServices(),
  executeDirectMutation: (operation: () => Promise<unknown>) => operation(),
}));

import { getAllSettings, getAppSetting, setAppSetting } from "../../../src/ui/api/settings.js";

describe("ui/api/settings direct-services parity", () => {
  const appSettingsService = {
    listForClient: vi.fn(),
    getForClient: vi.fn(),
    setForClient: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServices.mockResolvedValue({ appSettingsService });
  });

  it("uses the privacy-filtered application service for reads", async () => {
    appSettingsService.listForClient.mockReturnValue({ font_size: "16" });
    appSettingsService.getForClient.mockReturnValue("[REDACTED]");

    await expect(getAllSettings()).resolves.toEqual({ font_size: "16" });
    await expect(getAppSetting("ai_api_key")).resolves.toBe("[REDACTED]");
    expect(appSettingsService.getForClient).toHaveBeenCalledWith("ai_api_key");
  });

  it("delegates validation and persistence to the application service", async () => {
    await setAppSetting("font_size", "14");
    expect(appSettingsService.setForClient).toHaveBeenCalledWith("font_size", "14");
  });

  it("propagates canonical service failures without a fallback storage write", async () => {
    appSettingsService.setForClient.mockImplementation(() => {
      throw new Error('Setting key "ai_api_key" is not allowed');
    });

    await expect(setAppSetting("ai_api_key", "sk-secret")).rejects.toThrow(
      'Setting key "ai_api_key" is not allowed',
    );
  });
});
