import { expect, test } from "@playwright/test";
import {
  expectNoUnexpectedAxeViolations,
  type KnownAccessibilityFinding,
} from "./accessibility.js";
import {
  createTaskViaApi,
  navigateTo,
  openSettings,
  openTaskDetail,
  setupPage,
} from "./helpers.js";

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

const SELECT_CLASS =
  "px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface";

const SETTINGS_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
  {
    findingId: "A11Y-001",
    ruleId: "button-name",
    fingerprint: {
      target: [".w-9"],
      html: '<button class="relative inline-flex h-5 w-9 items-center rounded-full transition-colors bg-accent "><span class="inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform translate-x-4.5"></span></button>',
    },
    rationale:
      "The existing Essentials toggle has no programmatic name/state; Settings control remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    fingerprint: {
      target: [
        "section:nth-child(2) > .space-y-4.max-w-md > .gap-4.justify-between.items-center:nth-child(1) > .flex-shrink-0 > select",
      ],
      html: `<select class="${SELECT_CLASS}"><option value="sunday">Sunday</option><option value="monday">Monday</option><option value="saturday">Saturday</option></select>`,
    },
    rationale:
      "The Week Starts On select is not associated programmatically with its visible label; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    fingerprint: {
      target: [".gap-4.justify-between.items-center:nth-child(2) > .flex-shrink-0 > select"],
      html: `<select class="${SELECT_CLASS}"><option value="relative">Relative</option><option value="short">Short</option><option value="long">Long</option><option value="iso">ISO</option></select>`,
    },
    rationale:
      "The Date Format select is not associated programmatically with its visible label; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    fingerprint: {
      target: [
        "section:nth-child(3) > .space-y-4.max-w-md > .gap-4.justify-between.items-center:nth-child(1) > .flex-shrink-0 > select",
      ],
      html: `<select class="${SELECT_CLASS}"><option value="none">None</option><option value="p1">P1 — Urgent</option><option value="p2">P2 — High</option><option value="p3">P3 — Medium</option><option value="p4">P4 — Low</option></select>`,
    },
    rationale:
      "The Default Priority select is not associated programmatically with its visible label; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    fingerprint: {
      target: [".gap-4.justify-between.items-center:nth-child(3) > .flex-shrink-0 > select"],
      html: `<select class="${SELECT_CLASS}"><option value="inbox">Inbox</option><option value="today">Today</option><option value="upcoming">Upcoming</option></select>`,
    },
    rationale:
      "The Default View select is not associated programmatically with its visible label; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "select-name",
    fingerprint: {
      target: [".gap-4.justify-between.items-center:nth-child(4) > .flex-shrink-0 > select"],
      html: `<select class="${SELECT_CLASS}"><option value="240">4 hours</option><option value="360">6 hours</option><option value="480">8 hours</option><option value="600">10 hours</option></select>`,
    },
    rationale:
      "The Daily Capacity select is not associated programmatically with its visible label; remediation belongs to Milestone 5.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    fingerprint: {
      target: ["li:nth-child(1) > .bg-accent\\/10.text-accent.font-medium"],
      html: '<button class="w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors bg-accent/10 text-accent font-medium">',
    },
    rationale:
      "The selected Essentials tab uses the registered Settings styling that Milestone 5 will remediate.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    fingerprint: {
      target: [
        ".gap-4.justify-between.items-center:nth-child(3) > .flex-shrink-0 > .inline-flex.p-0\\.5.bg-surface-secondary > .shadow-sm.text-white.bg-accent",
      ],
      html: '<button class="px-3 py-1.5 text-sm rounded-md transition-colors bg-accent text-white shadow-sm">12-hour</button>',
    },
    rationale:
      "The selected 12-hour segmented control uses the registered Settings styling that Milestone 5 will remediate.",
  },
  {
    findingId: "A11Y-001",
    ruleId: "color-contrast",
    fingerprint: {
      target: [
        ".gap-4.justify-between.items-center:nth-child(4) > .flex-shrink-0 > .inline-flex.p-0\\.5.bg-surface-secondary > .shadow-sm.text-white.bg-accent",
      ],
      html: '<button class="px-3 py-1.5 text-sm rounded-md transition-colors bg-accent text-white shadow-sm">Week</button>',
    },
    rationale:
      "The selected Week segmented control uses the registered Settings styling that Milestone 5 will remediate.",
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
    const picker = page.getByRole("dialog", { name: "Choose date and time" });
    await expect(picker).toBeVisible();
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
