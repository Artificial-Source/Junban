import { expect, test } from "@playwright/test";
import {
  expectNoUnexpectedAxeViolations,
  type KnownAccessibilityFinding,
} from "./accessibility.js";
import { createTaskViaApi, navigateTo, openTaskDetail, setupPage } from "./helpers.js";

const TASK_ROW_HTML =
  '<div role="button" tabindex="0" aria-label="Task: Accessibility gate task" class="group relative flex items-center gap-2 px-3 py-2 border-b border-border/30 cursor-pointer transition-all duration-150  hover:bg-surface-secondary ">';
const COMPLETE_TASK_HTML =
  '<button aria-label="Complete task" class="relative w-5 h-5 rounded-full border-2 flex-shrink-0 flex items-center justify-center transition-transform duration-150 hover:scale-110 active:scale-95 border-on-surface-muted hover:bg-on-surface-muted/15"></button>';
const EDIT_TASK_HTML =
  '<button aria-label="Edit task" class="p-2 md:p-1 rounded hover:bg-surface-tertiary text-on-surface-muted hover:text-on-surface transition-colors">';
const SET_DUE_DATE_HTML =
  '<button aria-label="Set due date" class="p-2 md:p-1 rounded hover:bg-surface-tertiary text-on-surface-muted hover:text-on-surface transition-colors">';

const APP_SHELL_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    fingerprint: {
      target: [".mt-3"],
      html: '<button class="mt-3 w-full flex items-center rounded-lg bg-accent text-white font-medium text-sm transition-colors hover:bg-accent-hover motion-safe:transition-transform motion-safe:hover:scale-[1.02] motion-safe:active:scale-[0.98] gap-2 px-3 py-2">',
    },
    rationale:
      "The existing Add Task sidebar control uses the registered accent contrast that Milestone 5 will remediate.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    fingerprint: {
      target: [".bg-accent\\/10 > span:nth-child(2)"],
      html: '<span class="flex-1">Inbox</span>',
    },
    rationale:
      "The selected Inbox navigation item uses the registered accent contrast that Milestone 5 will remediate.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "target-size",
    fingerprint: {
      target: [".-ml-1"],
      html: '<button aria-label="Drag My Projects section" class="p-0.5 -ml-1 mr-0.5 rounded text-on-surface-muted/0 group-hover/section:text-on-surface-muted hover:!text-on-surface-secondary cursor-grab transition-colors">',
      relatedNodes: [
        {
          target: [".gap-1"],
          html: '<button class="flex items-center gap-1 text-[11px] font-semibold text-on-surface-muted uppercase tracking-wider text-left hover:text-on-surface-secondary transition-colors flex-1">',
        },
      ],
    },
    rationale:
      "The existing My Projects drag control is below the WCAG 2.2 target size; sidebar control remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "target-size",
    fingerprint: {
      target: ['button[title="New project"]'],
      html: '<button title="New project" class="p-0.5 rounded text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-tertiary transition-colors">',
      relatedNodes: [
        {
          target: [".gap-1"],
          html: '<button class="flex items-center gap-1 text-[11px] font-semibold text-on-surface-muted uppercase tracking-wider text-left hover:text-on-surface-secondary transition-colors flex-1">',
        },
      ],
    },
    rationale:
      "The existing New Project control is below the WCAG 2.2 target size; sidebar control remediation belongs to Milestone 5.",
  },
];

const INBOX_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
  {
    findingId: "A11Y-001",
    ruleId: "aria-required-children",
    fingerprint: {
      target: [".space-y-0"],
      html: '<div role="list" aria-label="Tasks" class="space-y-0">',
      relatedNodes: [{ target: [".border-b"], html: TASK_ROW_HTML }],
    },
    rationale:
      "The existing task list contains this exact task row whose button role conflicts with list semantics; task-card remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "nested-interactive",
    fingerprint: {
      target: [".border-b"],
      html: TASK_ROW_HTML,
      relatedNodes: [
        { target: [".w-5"], html: COMPLETE_TASK_HTML },
        { target: ['button[aria-label="Edit task"]'], html: EDIT_TASK_HTML },
        { target: ['button[aria-label="Set due date"]'], html: SET_DUE_DATE_HTML },
      ],
    },
    rationale:
      "The exact seeded task row wraps these three focusable controls in a button-like container; task-card remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "target-size",
    fingerprint: {
      target: [".w-5"],
      html: COMPLETE_TASK_HTML,
    },
    rationale:
      "The completion control for the exact seeded task is below the WCAG 2.2 target size; task-card remediation belongs to Milestone 5.",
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
        "A11Y-001: shell/sidebar controls and task-list/task-card barriers remain assigned to Milestone 5.",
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

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "app-shell",
      include: "body",
      exclude: "#main-content",
      knownFindings: APP_SHELL_MILESTONE_5_FINDINGS,
    });

    await navigateTo(page, "Today");
    await expect(main).toBeFocused();
  });

  test("reminder date/time dialog remains labeled and usable in a 320px viewport", async ({
    page,
  }, testInfo) => {
    await createTaskViaApi(page, "Accessible reminder editor");
    await page.reload();
    await openTaskDetail(page, "Accessible reminder editor");

    const trigger = page.getByRole("button", { name: "Set reminder" });
    await trigger.click();
    const taskDetails = page.getByRole("dialog", { name: "Task details" });
    const picker = page.getByRole("dialog", { name: "Choose date and time" });
    await expect(picker).toBeVisible();
    await expect(picker).toHaveAttribute("aria-modal", "true");
    await expect(taskDetails.locator('[data-testid="date-picker"]')).toBeVisible();
    await expect(picker.getByRole("group", { name: "Date", exact: true })).toBeVisible();
    await expect(picker.getByLabel("Time")).toBeVisible();
    await expect(picker.getByText(/^Time zone:/)).toBeVisible();
    await expect(picker.locator('[data-date][aria-pressed="true"]')).toBeFocused();

    await page.setViewportSize({ width: 320, height: 240 });
    const pickerBox = await picker.boundingBox();
    expect(pickerBox).not.toBeNull();
    expect(pickerBox!.x).toBeGreaterThanOrEqual(0);
    expect(pickerBox!.y).toBeGreaterThanOrEqual(0);
    expect(pickerBox!.x + pickerBox!.width).toBeLessThanOrEqual(320);
    expect(pickerBox!.y + pickerBox!.height).toBeLessThanOrEqual(240);
    await expect(picker.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(picker.getByRole("button", { name: "Apply" })).toBeVisible();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "reminder-date-time-picker",
      include: '[data-testid="date-picker"]',
      knownFindings: [],
    });

    await picker.getByRole("button", { name: "Cancel" }).click();
    await expect(picker).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("Settings exposes one modal contract and every desktop tab passes axe", async ({
    page,
  }, testInfo) => {
    const trigger = page.getByRole("button", { name: "Settings" });
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "Settings" });
    const closeButton = dialog.getByRole("button", { name: "Close settings" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(page.getByRole("navigation", { name: "Settings tabs" })).toBeVisible();
    await expect(closeButton).toBeFocused();
    expect(
      await page.locator("#main-content").evaluate((main) => Boolean(main.closest("[inert]"))),
    ).toBe(true);

    const tabContent: Array<[string, string]> = [
      ["Essentials", "Date & Time"],
      ["Appearance", "Theme"],
      ["Advanced", "Sound Effects"],
      ["Keyboard", "Keyboard Shortcuts"],
      ["Templates", "Task Templates"],
      ["AI", "AI Assistant"],
      ["Voice", "Voice"],
      ["Extensions", "Built-in Extensions"],
      ["Data", "Storage"],
      ["About", "ASF Junban"],
    ];

    for (const [tab, content] of tabContent) {
      const tabButton = page.getByRole("button", { name: tab, exact: true });
      await tabButton.click();
      await expect(tabButton).toHaveAttribute("aria-current", "page");
      await expect(page.getByTestId("settings-content").getByText(content).first()).toBeVisible();
      await expectNoUnexpectedAxeViolations(page, testInfo, {
        name: `settings-${tab.toLowerCase()}`,
        include: '[data-testid="settings-surface"]',
        knownFindings: [],
      });
    }

    await page.getByRole("button", { name: "Essentials", exact: true }).click();
    const timeFormat = dialog.getByRole("group", { name: "Time format" });
    const twelveHour = timeFormat.getByRole("radio", { name: "12-hour" });
    const twentyFourHour = timeFormat.getByRole("radio", { name: "24-hour" });
    await twelveHour.focus();
    await page.keyboard.press("ArrowRight");
    await expect(twentyFourHour).toBeChecked();
    await expect(dialog.getByRole("combobox", { name: "Week starts on" })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: "Confirm before deleting" })).toBeChecked();

    await closeButton.focus();
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();

    await trigger.click();
    const backdrop = page.getByTestId("settings-backdrop");
    await backdrop.click({ position: { x: 4, y: 4 } });
    await expect(page.getByRole("dialog", { name: "Settings" })).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("mobile Settings remains contained at 320x240 and restores its drawer trigger", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 240 });
    await page.getByRole("button", { name: "Menu" }).click();

    const drawer = page.getByRole("dialog", { name: "Navigation drawer" });
    const trigger = drawer.getByRole("button", { name: "Settings" });
    await expect(drawer).toBeVisible();
    await trigger.focus();
    await trigger.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Settings" });
    const closeButton = dialog.getByRole("button", { name: "Close settings" });
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(closeButton).toBeFocused();

    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(box!.y + box!.height).toBeLessThanOrEqual(240);

    await closeButton.press("Shift+Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "settings-mobile-index-320x240",
      include: '[data-testid="settings-surface"]',
      knownFindings: [],
    });

    await dialog.getByRole("button", { name: "Essentials", exact: true }).click();
    const essentialsDialog = page.getByRole("dialog", { name: "Essentials" });
    await expect(essentialsDialog.getByText("Date & Time")).toBeVisible();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "settings-mobile-essentials-320x240",
      include: '[data-testid="settings-surface"]',
      knownFindings: [],
    });

    await page.keyboard.press("Escape");
    await expect(essentialsDialog).not.toBeVisible();
    await expect(drawer).toBeVisible();
    await expect(trigger).toBeFocused();
  });
});
