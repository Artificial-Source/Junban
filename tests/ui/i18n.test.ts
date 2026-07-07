import { afterEach, describe, expect, it } from "vitest";
import {
  availableLocales,
  formatDate,
  formatPlural,
  getLocale,
  setLocale,
  t,
} from "../../src/ui/i18n/index.js";

describe("ui i18n foundation", () => {
  afterEach(() => {
    setLocale("en");
    localStorage.clear();
  });

  it("looks up English catalog messages", () => {
    expect(t("nav.inbox")).toBe("Inbox");
  });

  it("supports pseudo-locale expansion and a persisted locale switch path", () => {
    expect(availableLocales()).toEqual(["en", "en-XA"]);

    setLocale("en-XA");

    expect(getLocale()).toBe("en-XA");
    expect(localStorage.getItem("junban:locale")).toBe("en-XA");
    expect(t("nav.today")).toBe("[!! Tôdáy !!]");
  });

  it("covers the migrated command/search dialog slice", () => {
    expect(t("command.placeholder")).toBe("Type a command...");
    expect(t("search.noTasks")).toBe("No tasks found");
  });

  it("uses Intl date formatting", () => {
    expect(formatDate("2026-04-05T12:00:00.000Z", { month: "short", day: "numeric" }, "en")).toBe(
      "Apr 5",
    );
  });

  it("uses Intl plural rules", () => {
    expect(formatPlural(1, { one: "task", other: "tasks" }, "en")).toBe("task");
    expect(formatPlural(2, { one: "task", other: "tasks" }, "en")).toBe("tasks");
  });
});
