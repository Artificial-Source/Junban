import { expect, test } from "@playwright/test";
import {
  expectNoUnexpectedAxeViolations,
  type KnownAccessibilityFinding,
} from "./accessibility.js";
import { createTaskViaApi, navigateTo, openSettings, setupPage } from "./helpers.js";

const INBOX_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
  {
    findingId: "A11Y-001",
    ruleId: "aria-required-children",
    htmlIncludes: '<div role="list" aria-label="Tasks" class="space-y-0">',
    expectedNodes: 1,
    rationale:
      "The existing task list contains task rows whose button role conflicts with list semantics; task-card remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "nested-interactive",
    htmlIncludes: '<div role="button" tabindex="0" aria-label="Task:',
    expectedNodes: 1,
    rationale:
      "The existing task row wraps focusable controls in a button-like container; task-card remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "target-size",
    htmlIncludes: '<button aria-label="Complete task" class="relative w-5 h-5',
    expectedNodes: 1,
    rationale:
      "The existing task completion control is below the WCAG 2.2 target size; task-card remediation belongs to Milestone 5.",
  },
];

const SETTINGS_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
  {
    findingId: "A11Y-001",
    ruleId: "button-name",
    htmlIncludes: 'class="relative inline-flex h-5 w-9 items-center',
    expectedNodes: 1,
    rationale:
      "The existing Essentials toggle has no programmatic name/state; Settings control remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    htmlIncludes:
      'class="px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface"',
    expectedNodes: 5,
    rationale:
      "Existing Settings selects are not programmatically associated with their visible row labels; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    htmlIncludes:
      'class="w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors bg-accent/10 text-accent font-medium"',
    expectedNodes: 1,
    rationale:
      "The existing selected Settings tab uses the registered Settings control styling that Milestone 5 will remediate.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    htmlIncludes:
      'class="px-3 py-1.5 text-sm rounded-md transition-colors bg-accent text-white shadow-sm"',
    expectedNodes: 2,
    rationale:
      "Existing selected segmented controls use the registered Settings control styling that Milestone 5 will remediate.",
  },
];

test.describe("critical workflow accessibility", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("app shell and Inbox expose stable navigation semantics and pass axe", async ({
    page,
  }, testInfo) => {
    testInfo.annotations.push({
      type: "known-accessibility-finding",
      description:
        "A11Y-001: task-list/task-card semantics and nested controls remain assigned to Milestone 5.",
    });

    await createTaskViaApi(page, "Accessibility gate task");
    await page.reload();
    await expect(page.getByRole("button", { name: "Task: Accessibility gate task" })).toBeVisible();

    const main = page.getByRole("main");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });

    await expect(main).toHaveCount(1);
    await expect(main).toHaveAttribute("id", "main-content");
    await expect(skipLink).toHaveAttribute("href", "#main-content");

    await skipLink.focus();
    await expect(skipLink).toBeFocused();
    await skipLink.press("Enter");
    await expect(main).toBeFocused();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "inbox-main",
      include: "#main-content",
      knownFindings: INBOX_MILESTONE_5_FINDINGS,
    });

    await navigateTo(page, "Today");
    await expect(main).toBeFocused();
  });

  test("Settings path gates new axe regressions while A11Y-001 remains explicit", async ({
    page,
  }, testInfo) => {
    testInfo.annotations.push({
      type: "known-accessibility-finding",
      description:
        "A11Y-001: Settings dialog/focus semantics and named/stateful controls remain assigned to Milestone 5.",
    });

    await openSettings(page);
    await expect(page.getByText("Date & Time")).toBeVisible();

    const settingsSurface = page.getByTestId("settings-surface");
    await expect(settingsSurface).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Settings tabs" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Close settings" })).toBeVisible();

    // Axe cannot infer that this modal-looking surface should be a dialog. Keep
    // that registered gap visible until Milestone 5 rather than silently passing it.
    await expect(
      settingsSurface,
      "A11Y-001 characterization: remove when Settings gains complete dialog semantics",
    ).not.toHaveAttribute("role", "dialog");

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "settings-essentials",
      include: '[data-testid="settings-surface"]',
      knownFindings: SETTINGS_MILESTONE_5_FINDINGS,
    });
  });
});
