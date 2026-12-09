import { describe, expect, it } from "vitest";
import { pageTitle } from "./pageTitle";

describe("pageTitle", () => {
  it("names fixed views", () => {
    expect(pageTitle({ name: "today" })).toBe("Today - Junban");
    expect(pageTitle({ name: "dopamine-menu" })).toBe("Quick Wins - Junban");
    expect(pageTitle({ name: "timeblocking" })).toBe("Timeblocking - Junban");
  });

  it("uses the open project, filter or plugin name and falls back when it is unknown", () => {
    const project = { name: "project", projectId: "p1", layout: "list" } as const;
    expect(pageTitle(project, { projectName: "Garden" })).toBe("Garden - Junban");
    expect(pageTitle(project)).toBe("Project - Junban");
    expect(pageTitle({ name: "saved-filter", filterId: "f1" }, { filterName: "Urgent" })).toBe(
      "Urgent - Junban",
    );
    expect(pageTitle({ name: "plugin-view", pluginId: "x", surfaceId: "y" })).toBe(
      "Plugin view - Junban",
    );
  });

  it("prefers Settings while the settings dialog is open", () => {
    expect(pageTitle({ name: "inbox" }, { settingsOpen: true })).toBe("Settings - Junban");
  });
});
