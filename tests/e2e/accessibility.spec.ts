import { expect, test, type Locator, type Page } from "@playwright/test";
import { DEFAULT_PROJECT_COLORS } from "../../src/config/defaults.js";
import { ACCENT_COLORS } from "../../src/ui/components/onboarding/constants.js";
import { expectNoUnexpectedAxeViolations } from "./accessibility.js";
import {
  activateBuiltinPlugin,
  createProjectViaApi,
  createTaskViaApi,
  localDateKey,
  navigateTo,
  openTaskDetail,
  setAppSettingViaApi,
  setupPage,
  updateTaskViaApi,
} from "./helpers.js";

type Rgb = [number, number, number];

function relativeLuminance([red, green, blue]: Rgb): number {
  const channels = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as Rgb;
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

const SELECTABLE_ACCENTS = Array.from(new Set([...DEFAULT_PROJECT_COLORS, ...ACCENT_COLORS]));
const ARBITRARY_VALID_ACCENTS = ["#ffffff", "#000000", "#123456"];
const ACCENT_MATRIX_COLORS = Array.from(
  new Set([...SELECTABLE_ACCENTS, ...ARBITRARY_VALID_ACCENTS]),
);

async function expectVisibleFocusOutline(control: Locator, indicator: Locator): Promise<void> {
  await control.focus();
  await expect(control).toBeFocused();
  await control.press("Shift");
  await expect(indicator).toBeVisible();
  const outline = await indicator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
  });
  expect(outline.style).not.toBe("none");
  expect(outline.width).toBeGreaterThan(0);
  const box = await indicator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(1);
  expect(box!.height).toBeGreaterThan(1);
}

async function waitForOpaqueTaskAncestors(page: Page, title: string): Promise<void> {
  await page.waitForFunction((taskTitle) => {
    const taskControl = Array.from(document.querySelectorAll<HTMLElement>("[aria-label]")).find(
      (element) => element.getAttribute("aria-label") === `Task: ${taskTitle}`,
    );
    let current: HTMLElement | null = taskControl ?? null;
    while (current) {
      if (Number.parseFloat(getComputedStyle(current).opacity) < 1) return false;
      if (current.id === "main-content") return true;
      current = current.parentElement;
    }
    return false;
  }, title);
}

test.describe("critical workflow accessibility", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("app shell and Inbox expose stable navigation semantics and pass axe", async ({
    page,
  }, testInfo) => {
    await createTaskViaApi(page, "Accessibility gate task");
    await page.reload();
    const taskOpen = page.getByRole("button", {
      name: "Task: Accessibility gate task",
      exact: true,
    });
    await expect(taskOpen).toBeVisible();
    await waitForOpaqueTaskAncestors(page, "Accessibility gate task");

    const taskList = page.getByRole("list", { name: "Tasks" });
    await expect(taskList).toHaveCount(1);
    expect(await taskList.evaluate((list) => list.tagName)).toBe("UL");
    expect(
      await taskList.evaluate((list) =>
        Array.from(list.children).every((child) => child.tagName === "LI"),
      ),
    ).toBe(true);

    const editTask = page.getByRole("button", { name: "Edit task: Accessibility gate task" });
    const taskControls = [
      page.getByRole("button", { name: "Complete task: Accessibility gate task" }),
      editTask,
      page.getByRole("button", { name: "Set due date for Accessibility gate task" }),
      page.getByRole("button", { name: "Reorder task Accessibility gate task" }),
    ];
    for (const control of taskControls) {
      await expect(control).toBeAttached({ timeout: 10000 });
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }

    await editTask.focus();
    await expect(editTask).toBeFocused();
    await expect(editTask.locator("..")).toHaveCSS("opacity", "1");

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "inbox-main",
      include: "#main-content",
      knownFindings: [],
    });

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "app-shell",
      include: "body",
      exclude: "#main-content",
      knownFindings: [],
    });

    await taskOpen.focus();
    await taskOpen.press("Enter");
    const taskDetails = page.getByRole("dialog", { name: "Task details" });
    await expect(taskDetails).toBeVisible();
    await taskDetails.getByRole("button", { name: "Close" }).click();
    await expect(taskDetails).not.toBeVisible();

    await taskControls[0].focus();
    await taskControls[0].press("Space");
    await expect(page.getByRole("dialog", { name: "Task details" })).toHaveCount(0);

    const main = page.getByRole("main");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });

    await expect(main).toHaveCount(1);
    await expect(main).toHaveAttribute("id", "main-content");
    await expect(skipLink).toHaveAttribute("href", "#main-content");

    await skipLink.focus();
    await expect(skipLink).toBeFocused();
    await skipLink.press("Enter");
    await expect(main).toBeFocused();

    await expect(page.locator("[data-nav-id][tabindex], [data-section-id][tabindex]")).toHaveCount(
      0,
    );
    const sidebarTargets = [
      page.getByRole("button", { name: "Reorder Inbox" }),
      page.getByRole("button", { name: "Reorder My Projects section" }),
      page.getByRole("button", { name: "New project" }),
    ];
    for (const control of sidebarTargets) {
      await expect(control).toBeAttached({ timeout: 10000 });
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }

    await navigateTo(page, "Today");
    await expect(main).toBeFocused();
  });

  test("seeded Board, Matrix, and sub-task controls are semantic, keyboard operable, and pass axe", async ({
    page,
  }, testInfo) => {
    const project = await createProjectViaApi(page, "Accessible Board", { viewStyle: "board" });
    const sectionResponse = await page.request.post("/api/sections", {
      data: { projectId: project.id, name: "Doing" },
    });
    const section = await sectionResponse.json();
    const tagResponse = await page.request.post("/api/tags", {
      data: { name: "bright-tag", color: "#ffff00" },
    });
    expect(tagResponse.ok()).toBe(true);
    await createTaskViaApi(page, "Board keyboard task", {
      projectId: project.id,
      priority: 2,
      tags: ["bright-tag"],
    });
    await createTaskViaApi(page, "Matrix keyboard task", {
      priority: 2,
      tags: ["bright-tag"],
    });
    const parent = await createTaskViaApi(page, "Sub-task parent", {
      priority: 2,
      tags: ["bright-tag"],
    });
    const child = await createTaskViaApi(page, "Keyboard child", {
      priority: 2,
      tags: ["bright-tag"],
    });
    const sibling = await createTaskViaApi(page, "Keyboard sibling", {
      priority: 2,
      tags: ["bright-tag"],
    });
    await updateTaskViaApi(page, child.id, { parentId: parent.id });
    await updateTaskViaApi(page, sibling.id, { parentId: parent.id });
    await activateBuiltinPlugin(page, "matrix");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    const expectCompactControl = async (control: ReturnType<typeof page.getByRole>) => {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
      await control.focus();
      await expect(control).toBeFocused();
    };

    await navigateTo(page, "Accessible Board");
    const boardMove = page.getByRole("button", { name: "Move task Board keyboard task" });
    const boardComplete = page.getByRole("button", {
      name: /Complete task: Board keyboard task/,
    });
    const boardOpen = page.getByRole("button", { name: "Open task: Board keyboard task" });
    await expectCompactControl(boardMove);
    await expectCompactControl(boardComplete);
    await expect(boardOpen).toBeVisible();
    await boardMove.focus();
    await expect(boardMove).toHaveCSS("opacity", "1");
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "seeded-board",
      include: "#main-content",
      knownFindings: [],
    });
    await boardMove.press("Space");
    await expect(boardMove).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(50);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("status").filter({ hasText: section.id })).toContainText(
      "was moved over droppable area",
    );
    await boardMove.press("Space");
    await expect(boardMove).not.toHaveAttribute("aria-pressed");
    await expect(
      page.getByRole("region", { name: "Doing" }).getByRole("button", {
        name: "Open task: Board keyboard task",
      }),
    ).toBeVisible();

    await navigateTo(page, "Matrix");
    const matrixMove = page.getByRole("button", { name: "Move task Matrix keyboard task" });
    const matrixComplete = page.getByRole("button", {
      name: "Complete task: Matrix keyboard task",
    });
    const matrixOpen = page.getByRole("button", { name: "Open task: Matrix keyboard task" });
    await expectCompactControl(matrixMove);
    await expectCompactControl(matrixComplete);
    await expect(matrixOpen).toBeVisible();
    await matrixMove.focus();
    await expect(matrixMove).toHaveCSS("opacity", "1");
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "seeded-matrix",
      include: "#main-content",
      knownFindings: [],
    });
    await matrixMove.press("Space");
    await expect(matrixMove).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(50);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("status").filter({ hasText: "q1" })).toContainText(
      "was moved over droppable area",
    );
    await matrixMove.press("Space");
    await expect(matrixMove).not.toHaveAttribute("aria-pressed");
    await expect(
      page.getByRole("region", { name: /Do First/ }).getByRole("button", {
        name: "Open task: Matrix keyboard task",
      }),
    ).toBeVisible();

    await navigateTo(page, "Inbox");
    await waitForOpaqueTaskAncestors(page, "Sub-task parent");
    const expandSubtasks = page.getByRole("button", {
      name: "Expand 2 sub-tasks for Sub-task parent",
    });
    await expandSubtasks.focus();
    await expect(expandSubtasks).toBeFocused();
    await expandSubtasks.press("Enter");
    const inlineAdd = page.getByRole("button", {
      name: "Add sub-task under Sub-task parent",
    });
    await inlineAdd.focus();
    await inlineAdd.press("Enter");
    const inlineTitle = page.getByRole("textbox", {
      name: "New sub-task title under Sub-task parent",
    });
    await expect(inlineTitle).toBeFocused();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "seeded-inline-sub-task-editor",
      include: "#main-content",
      knownFindings: [],
    });

    await openTaskDetail(page, "Sub-task parent");
    const details = page.getByRole("dialog", { name: "Task details" });
    await details.evaluate(async (dialog) => {
      const surface = dialog.firstElementChild;
      const animations = [
        ...dialog.getAnimations(),
        ...(surface instanceof HTMLElement ? surface.getAnimations() : []),
      ];
      await Promise.all(animations.map((animation) => animation.finished));
    });
    const detailAdd = details.getByRole("button", {
      name: "Add sub-task in task details for Sub-task parent",
    });
    await detailAdd.focus();
    await detailAdd.press("Enter");
    const detailTitle = details.getByRole("textbox", {
      name: "New sub-task title in task details for Sub-task parent",
    });
    await expect(detailTitle).toBeFocused();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "seeded-detail-sub-task-editor",
      include: '[role="dialog"][aria-label="Task details"]',
      knownFindings: [],
    });

    const subtaskMove = details.getByRole("button", { name: "Reorder sub-task Keyboard child" });
    const subtaskComplete = details.getByRole("button", {
      name: "Complete sub-task: Keyboard child",
    });
    const subtaskOpen = details.getByRole("button", { name: "Open sub-task: Keyboard child" });
    await expectCompactControl(subtaskMove);
    await expectCompactControl(subtaskComplete);
    await expectCompactControl(subtaskOpen);
    await subtaskMove.focus();
    await expect(subtaskMove).toHaveCSS("opacity", "1");
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "seeded-sub-task-controls",
      include: '[role="dialog"][aria-label="Task details"]',
      knownFindings: [],
    });
    await subtaskMove.press("Space");
    await expect(subtaskMove).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(50);
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("status").filter({ hasText: sibling.id })).toContainText(
      "was moved over droppable area",
    );
    await subtaskMove.press("Space");
    await expect(subtaskMove).not.toHaveAttribute("aria-pressed");
    await expect
      .poll(async () =>
        details
          .getByRole("button", { name: /^Open sub-task:/ })
          .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
      )
      .toEqual(["Open sub-task: Keyboard sibling", "Open sub-task: Keyboard child"]);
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

  test("Onboarding is a contained, isolated focus scope at 320x240 and 200% zoom", async ({
    page,
  }, testInfo) => {
    await setAppSettingViaApi(page, "onboarding_completed", "false");
    await page.reload();

    const dialog = page.getByRole("dialog", { name: "Set up Junban" });
    const getStarted = dialog.getByRole("button", { name: "Get Started" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(getStarted).toBeFocused();
    expect(
      await dialog.evaluate((surface) => {
        const backdrop = surface.parentElement;
        const parent = backdrop?.parentElement;
        if (!backdrop || !parent) return false;
        return Array.from(parent.children)
          .filter((element) => element !== backdrop)
          .every(
            (element) =>
              element instanceof HTMLElement &&
              element.inert &&
              element.getAttribute("aria-hidden") === "true",
          );
      }),
    ).toBe(true);

    const assertContained = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      expect(
        await dialog.evaluate(
          (surface) =>
            surface.scrollWidth <= surface.clientWidth &&
            surface.scrollHeight >= surface.clientHeight,
        ),
      ).toBe(true);

      await getStarted.scrollIntoViewIfNeeded();
      await expect(getStarted).toBeVisible();
      const actionBox = await getStarted.boundingBox();
      expect(actionBox).not.toBeNull();
      expect(actionBox!.x).toBeGreaterThanOrEqual(0);
      expect(actionBox!.y).toBeGreaterThanOrEqual(0);
      expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(width);
      expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(height);
    };

    await assertContained(320, 240);
    await assertContained(160, 120);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "onboarding-zoom-reflow",
      include: '[role="dialog"][aria-labelledby="onboarding-dialog-title"]',
      knownFindings: [],
    });

    await getStarted.click();
    await expect(dialog.getByRole("heading", { name: "Pick your look" })).toBeFocused();
  });

  test("Task Details owns the dynamic viewport and keeps Close reachable at 200% zoom", async ({
    page,
  }, testInfo) => {
    await createTaskViaApi(
      page,
      "Task detail reflow title that remains readable while secondary header actions collapse",
    );
    await page.reload();
    await openTaskDetail(
      page,
      "Task detail reflow title that remains readable while secondary header actions collapse",
    );

    const dialog = page.getByRole("dialog", { name: "Task details" });
    const surface = dialog.getByTestId("task-detail-surface");
    const scrollRegion = dialog.getByTestId("task-detail-scroll-region");
    const close = dialog.getByRole("button", { name: "Close task details" });
    await dialog.evaluate(async (modal) => {
      const surface = modal.querySelector('[data-testid="task-detail-surface"]');
      await Promise.all(
        [...modal.getAnimations(), ...(surface?.getAnimations() ?? [])].map(
          (animation) => animation.finished,
        ),
      );
    });

    const assertContained = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const box = await surface.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      expect(Math.round(box!.width)).toBe(width);
      expect(Math.round(box!.height)).toBe(height);
      const scrollMetrics = await scrollRegion.evaluate((region) => ({
        horizontalContained: region.scrollWidth <= region.clientWidth,
        verticallyScrollable: region.scrollHeight > region.clientHeight,
      }));
      expect(scrollMetrics.horizontalContained).toBe(true);
      expect(scrollMetrics.verticallyScrollable).toBe(true);

      await close.scrollIntoViewIfNeeded();
      await expect(close).toBeVisible();
      const closeBox = await close.boundingBox();
      expect(closeBox).not.toBeNull();
      expect(closeBox!.x).toBeGreaterThanOrEqual(0);
      expect(closeBox!.y).toBeGreaterThanOrEqual(0);
      expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(width);
      expect(closeBox!.y + closeBox!.height).toBeLessThanOrEqual(height);
    };

    await assertContained(320, 240);
    await assertContained(160, 120);
    await expect(dialog.getByRole("button", { name: "Previous task" })).not.toBeVisible();
    await expect(dialog.getByRole("button", { name: "Next task" })).not.toBeVisible();
    await expect(dialog.getByRole("button", { name: "Open full page" })).not.toBeVisible();
    const moreOptions = dialog.getByRole("button", { name: "More options" });
    await moreOptions.focus();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "task-detail-zoom-reflow",
      include: '[role="dialog"][aria-label="Task details"]',
      knownFindings: [],
    });

    await close.click();
    await expect(dialog).not.toBeVisible();
  });

  test("bulk controls stack without horizontal overflow at 320px and 200% zoom", async ({
    page,
  }, testInfo) => {
    await createTaskViaApi(page, "Bulk reflow first");
    await createTaskViaApi(page, "Bulk reflow second");
    await page.reload();
    await page
      .getByRole("button", { name: "Task: Bulk reflow first", exact: true })
      .click({ modifiers: ["Control"] });
    await page
      .getByRole("button", { name: "Task: Bulk reflow second", exact: true })
      .click({ modifiers: ["Control"] });

    const bulk = page.getByRole("region", { name: "Bulk task actions" });
    await expect(bulk).toContainText("2 selected");
    const controls = [
      bulk.getByRole("button", { name: "Complete" }),
      bulk.getByRole("button", { name: "Delete" }),
      bulk.getByRole("button", { name: "Move" }),
      bulk.getByRole("button", { name: "Tag" }),
      bulk.getByRole("button", { name: "Clear selection" }),
    ];

    const assertContained = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
            document.body.scrollWidth <= document.body.clientWidth,
        ),
      ).toBe(true);
      expect(await bulk.evaluate((region) => region.scrollWidth <= region.clientWidth)).toBe(true);

      for (const control of controls) {
        await control.scrollIntoViewIfNeeded();
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      }
    };

    await assertContained(320, 240);
    await assertContained(160, 120);
    const clearBox = await controls[4].boundingBox();
    expect(clearBox).not.toBeNull();
    expect(clearBox!.width).toBeGreaterThanOrEqual(24);
    expect(clearBox!.height).toBeGreaterThanOrEqual(24);

    await controls[2].click();
    const inboxDestination = bulk.getByRole("button", { name: "No Project (Inbox)" });
    await inboxDestination.scrollIntoViewIfNeeded();
    await expect(inboxDestination).toBeVisible();
    expect(await bulk.evaluate((region) => region.scrollWidth <= region.clientWidth)).toBe(true);
    await controls[2].click();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "bulk-actions-zoom-reflow",
      include: '[role="region"][aria-label="Bulk task actions"]',
      knownFindings: [],
    });
  });

  test("Daily planning and review own nested Escape, both Tab directions, and zoom reflow", async ({
    page,
  }, testInfo) => {
    await createTaskViaApi(
      page,
      "A deliberately long overdue planning title that must wrap without hiding workflow actions",
      { dueDate: localDateKey(new Date("2025-06-17T10:30:00")) },
    );
    await createTaskViaApi(
      page,
      "A deliberately long review title that must wrap without creating horizontal overflow",
      { dueDate: localDateKey() },
    );
    await page.reload();
    await navigateTo(page, "Today");

    const assertDialogReflow = async (
      dialog: Locator,
      action: Locator,
      width: number,
      height: number,
    ) => {
      await page.setViewportSize({ width, height });
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      expect(
        await dialog.evaluate(
          (surface) =>
            surface.scrollWidth <= surface.clientWidth &&
            surface.scrollHeight >= surface.clientHeight,
        ),
      ).toBe(true);
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeVisible();
      const actionBox = await action.boundingBox();
      expect(actionBox).not.toBeNull();
      expect(actionBox!.x).toBeGreaterThanOrEqual(0);
      expect(actionBox!.y).toBeGreaterThanOrEqual(0);
      expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(width);
      expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(height);
    };

    await page.getByRole("button", { name: "Plan My Day" }).click();
    const planning = page.getByRole("dialog", { name: "Review Overdue" });
    const planningNext = planning.getByRole("button", { name: "Next" });
    const planningSkip = planning.getByRole("button", { name: "Skip" }).last();
    await expect(planningNext).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(planningSkip).toBeFocused();
    const firstPlanningAction = planning.getByRole("button", { name: "Reschedule to today" });
    await firstPlanningAction.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(planningNext).toBeFocused();

    await page.keyboard.press("q");
    await expect(page.getByRole("dialog", { name: "Quick Add" })).toHaveCount(0);
    await page
      .getByRole("complementary", { name: "Main navigation" })
      .getByRole("button", { name: "Settings", exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    const nestedSettings = page.getByRole("dialog", { name: "Settings" });
    await expect(nestedSettings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nestedSettings).not.toBeVisible();
    await expect(planning).toBeVisible();

    await assertDialogReflow(planning, planningNext, 320, 240);
    await assertDialogReflow(planning, planningNext, 160, 120);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "daily-planning-zoom-reflow",
      include: '[data-testid="daily-planning-backdrop"]',
      knownFindings: [],
    });

    const planningBackdrop = page.getByTestId("daily-planning-backdrop");
    const planningBackdropBox = await planningBackdrop.boundingBox();
    expect(planningBackdropBox).not.toBeNull();
    await planningBackdrop.click({
      position: { x: planningBackdropBox!.width - 2, y: 2 },
    });
    await expect(planning).not.toBeVisible();

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: "End of Day" }).click();
    const review = page.getByRole("dialog", { name: "Today's Wins" });
    const reviewNext = review.getByRole("button", { name: "Next" });
    const reviewSkip = review.getByRole("button", { name: "Skip" }).last();
    await expect(reviewNext).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(reviewSkip).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(reviewNext).toBeFocused();

    await assertDialogReflow(review, reviewNext, 320, 240);
    await assertDialogReflow(review, reviewNext, 160, 120);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "daily-review-zoom-reflow",
      include: '[data-testid="daily-review-backdrop"]',
      knownFindings: [],
    });
  });

  test("pending daily mutations block dismissal, route unmount, and late rejection loss", async ({
    page,
  }) => {
    const overdue = await createTaskViaApi(page, "Pending planning route guard", {
      dueDate: localDateKey(new Date("2025-06-17T10:30:00")),
    });
    const reviewTask = await createTaskViaApi(page, "Pending review route guard", {
      dueDate: localDateKey(),
    });
    await page.reload();
    await navigateTo(page, "Today");

    let releasePlanning!: () => void;
    const planningGate = new Promise<void>((resolve) => {
      releasePlanning = resolve;
    });
    let planningRequests = 0;
    await page.route(`**/api/tasks/${overdue.id}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      planningRequests += 1;
      await planningGate;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Late planning rejection", retryable: true }),
      });
    });

    await page.getByRole("button", { name: "Plan My Day" }).click();
    const planning = page.getByRole("dialog", { name: "Review Overdue" });
    const reschedule = planning.getByRole("button", { name: "Reschedule to today" });
    await reschedule.click();
    await expect(planning).toHaveAttribute("aria-busy", "true");

    await page.keyboard.press("Escape");
    await expect(planning.getByRole("alert")).toContainText("Save in progress");
    const planningBackdrop = page.getByTestId("daily-planning-backdrop");
    const backdropBox = await planningBackdrop.boundingBox();
    expect(backdropBox).not.toBeNull();
    await planningBackdrop.click({ position: { x: backdropBox!.width - 2, y: 2 } });
    await expect(planning).toBeVisible();

    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: /^Inbox(?:\s|$)/ })
      .first()
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(planning).toBeVisible();
    await expect(page).toHaveURL(/#\/today/);
    await page.evaluate(() => {
      window.location.hash = "#/inbox";
    });
    await expect(page).toHaveURL(/#\/today/);
    await expect(planning).toBeVisible();

    releasePlanning();
    await expect(planning.getByRole("alert")).toContainText("Late planning rejection");
    await expect(reschedule).toBeFocused();
    await expect(reschedule).toBeEnabled();
    await reschedule.click();
    await expect.poll(() => planningRequests).toBe(2);
    await expect(planning.getByRole("alert")).toContainText("Late planning rejection");
    await page.unroute(`**/api/tasks/${overdue.id}`);
    await page.keyboard.press("Escape");
    await expect(planning).not.toBeVisible();

    let releaseReview!: () => void;
    const reviewGate = new Promise<void>((resolve) => {
      releaseReview = resolve;
    });
    let reviewRequests = 0;
    await page.route(`**/api/tasks/${reviewTask.id}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      reviewRequests += 1;
      await reviewGate;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Late review rejection", retryable: true }),
      });
    });

    await page.getByRole("button", { name: "End of Day" }).click();
    const review = page.getByTestId("daily-review-backdrop").getByRole("dialog");
    await review.getByRole("button", { name: "Next" }).click();
    const move = review.getByRole("button", { name: "Move to Tomorrow" });
    await move.click();
    await expect(review).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(review.getByRole("alert")).toContainText("Save in progress");
    await page.evaluate(() => {
      window.location.hash = "#/inbox";
    });
    await expect(page).toHaveURL(/#\/today/);
    await expect(review).toBeVisible();

    releaseReview();
    await expect(review.getByRole("alert")).toContainText("Late review rejection");
    await expect(move).toBeFocused();
    await expect(move).toBeEnabled();
    await move.click();
    await expect.poll(() => reviewRequests).toBe(2);
    await expect(review.getByRole("alert")).toContainText("Late review rejection");
  });

  test("Calendar Day and Week use deterministic native semantics and retry rejected completion", async ({
    page,
  }, testInfo) => {
    const unsafeSource = await createTaskViaApi(page, "Calendar unsafe identity task", {
      dueDate: localDateKey(),
    });
    await createTaskViaApi(page, "Calendar semantic companion", { dueDate: localDateKey() });
    await activateBuiltinPlugin(page, "calendar");

    const unsafeId = "legacy id with spaces/and punctuation";
    let completionRequests = 0;
    await page.route("**/api/tasks**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "GET" && url.pathname === "/api/tasks") {
        const response = await route.fetch();
        const tasks = (await response.json()) as Array<Record<string, unknown>>;
        await route.fulfill({
          response,
          json: tasks.map((task) =>
            task.id === unsafeSource.id ? { ...task, id: unsafeId } : task,
          ),
        });
        return;
      }
      if (request.method() === "POST" && url.pathname.endsWith("/complete")) {
        completionRequests += 1;
        await new Promise((resolve) => setTimeout(resolve, 200));
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Calendar completion rejected", retryable: true }),
        });
        return;
      }
      await route.continue();
    });

    await page.reload();
    await navigateTo(page, "Calendar");
    const calendarView = page.getByRole("group", { name: "Calendar view" });
    await calendarView.getByText("Week", { exact: true }).click();

    const weekHeader = page.getByRole("button", { name: "View Wednesday, June 18, 2025" });
    const weekRegion = page.getByRole("region", { name: "Wednesday, June 18, 2025" });
    await expect(weekHeader).toBeVisible();
    await expect(weekRegion).toContainText("Calendar unsafe identity task");
    const weekOpen = weekRegion.getByRole("button", {
      name: "Open task: Calendar unsafe identity task",
    });
    expect(await weekOpen.locator("div").count()).toBe(0);
    const weekComplete = weekRegion.getByRole("button", {
      name: "Complete task: Calendar unsafe identity task",
    });
    const targetBox = await weekComplete.boundingBox();
    expect(targetBox).not.toBeNull();
    expect(targetBox!.width).toBeGreaterThanOrEqual(24);
    expect(targetBox!.height).toBeGreaterThanOrEqual(24);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "calendar-week-semantics",
      include: "#main-content",
      knownFindings: [],
    });

    await weekComplete.click();
    await expect(weekComplete).toHaveAttribute("aria-busy", "true");
    const weekAlert = weekRegion.getByRole("alert");
    await expect(weekAlert).toContainText("Calendar completion rejected");
    await expect(weekComplete).toBeFocused();
    await expect(weekComplete).toHaveAttribute(
      "aria-describedby",
      await weekAlert.getAttribute("id"),
    );
    expect(await weekAlert.getAttribute("id")).not.toContain(unsafeId);
    await weekComplete.click();
    await expect.poll(() => completionRequests).toBe(2);
    await expect(weekAlert).toContainText("Calendar completion rejected");

    await calendarView.getByText("Day", { exact: true }).click();
    await page.locator("#main-content").evaluate(async (main) => {
      await Promise.all(
        main.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
    });
    const dayOpen = page.getByRole("button", { name: "Open task: Calendar unsafe identity task" });
    await expect(dayOpen).toBeVisible();
    expect(await dayOpen.locator("div").count()).toBe(0);
    const dayComplete = page.getByRole("button", {
      name: "Complete task: Calendar unsafe identity task",
    });
    const dayTargetBox = await dayComplete.boundingBox();
    expect(dayTargetBox).not.toBeNull();
    expect(dayTargetBox!.width).toBeGreaterThanOrEqual(24);
    expect(dayTargetBox!.height).toBeGreaterThanOrEqual(24);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "calendar-day-semantics",
      include: "#main-content",
      knownFindings: [],
    });
  });

  test("mobile drawer keeps Settings reachable at 320x240 and 200% zoom", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 240 });
    await page.getByRole("button", { name: "Menu" }).click();

    const drawer = page.getByRole("dialog", { name: "Navigation drawer" });
    await expect(drawer).toBeVisible();
    // A 160x120 CSS viewport is the layout viewport exposed by a 320x240
    // display at 200% browser zoom.
    await page.setViewportSize({ width: 160, height: 120 });

    const settings = drawer.getByRole("button", { name: "Settings" });
    await settings.scrollIntoViewIfNeeded();
    await expect(settings).toBeVisible();
    const settingsBox = await settings.boundingBox();
    expect(settingsBox).not.toBeNull();
    expect(settingsBox!.x).toBeGreaterThanOrEqual(0);
    expect(settingsBox!.y).toBeGreaterThanOrEqual(0);
    expect(settingsBox!.x + settingsBox!.width).toBeLessThanOrEqual(160);
    expect(settingsBox!.y + settingsBox!.height).toBeLessThanOrEqual(120);

    const nav = drawer.getByRole("navigation", { name: "Views" });
    expect(await nav.evaluate((element) => element.scrollHeight >= element.clientHeight)).toBe(
      true,
    );
  });

  test("Focus Mode reflows and keeps every action reachable at 320x240 and 200% zoom", async ({
    page,
  }, testInfo) => {
    const parent = await createTaskViaApi(
      page,
      "Responsive focus task with a deliberately long title that must wrap without clipping controls",
    );
    await updateTaskViaApi(page, parent.id, {
      description:
        "A long Focus Mode description verifies that the viewport owns vertical scrolling instead of allowing content or actions to escape the visible surface.",
    });
    await createTaskViaApi(page, "Responsive focus second task");
    await createTaskViaApi(page, "Responsive focus third task");
    await page.reload();
    await page.evaluate(() => {
      window.location.hash = "#/inbox?focus=1";
    });

    const focusMode = page.getByRole("dialog", { name: "Focus mode" });
    await expect(focusMode).toBeVisible();
    await expect(
      focusMode.getByText(
        "Responsive focus task with a deliberately long title that must wrap without clipping controls",
        { exact: true },
      ),
    ).toBeVisible();
    // Move to the middle task so Previous and Skip are both keyboard enabled.
    await focusMode.getByRole("button", { name: "Skip to next task" }).click();
    await expect(
      focusMode.getByText("Responsive focus second task", { exact: true }),
    ).toBeVisible();

    const assertContainedActions = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const dialogBox = await focusMode.boundingBox();
      expect(dialogBox).not.toBeNull();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width);
      expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(height);
      expect(
        await focusMode.evaluate(
          (dialog) => dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight > 0,
        ),
      ).toBe(true);

      for (const action of [
        focusMode.getByRole("button", { name: "Exit focus mode" }),
        focusMode.getByRole("button", { name: "Previous task" }),
        focusMode.getByRole("button", { name: "Complete" }),
        focusMode.getByRole("button", { name: "Skip to next task" }),
      ]) {
        await action.scrollIntoViewIfNeeded();
        await expect(action).toBeVisible();
        const box = await action.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      }
    };

    await assertContainedActions(320, 240);
    await assertContainedActions(160, 120);

    const exit = focusMode.getByRole("button", { name: "Exit focus mode" });
    await exit.focus();
    for (const expectedName of [
      "Previous task",
      "Complete",
      "Skip to next task",
      "Exit focus mode",
    ]) {
      await page.keyboard.press("Tab");
      await expect(focusMode.getByRole("button", { name: expectedName })).toBeFocused();
    }

    // Real click activation at the effective zoom viewport protects touch reachability.
    const previous = focusMode.getByRole("button", { name: "Previous task" });
    await previous.scrollIntoViewIfNeeded();
    await previous.click();
    await expect(
      focusMode.getByText(
        "Responsive focus task with a deliberately long title that must wrap without clipping controls",
        { exact: true },
      ),
    ).toBeVisible();
    const skip = focusMode.getByRole("button", { name: "Skip to next task" });
    await skip.scrollIntoViewIfNeeded();
    await skip.click();
    await expect(
      focusMode.getByText("Responsive focus second task", { exact: true }),
    ).toBeVisible();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "focus-mode-zoom-reflow",
      include: '[role="dialog"][aria-label="Focus mode"]',
      knownFindings: [],
    });
  });

  test("TaskInput previews, Focus Mode, and actionable toasts pass axe and the theme matrix", async ({
    page,
  }, testInfo) => {
    const tagResponse = await page.request.post("/api/tags", {
      data: { name: "focus-contrast", color: "#ffff00" },
    });
    expect(tagResponse.ok()).toBe(true);
    const focusTask = await createTaskViaApi(page, "Focus contrast task", {
      priority: 2,
      tags: ["focus-contrast"],
      dueDate: localDateKey(),
    });
    await updateTaskViaApi(page, focusTask.id, {
      description: "A visible focus-mode description",
    });
    await page.reload();

    const taskInput = page.getByPlaceholder(/Add a task/i);
    await taskInput.fill(
      "Preview every state tomorrow at 3pm daily p2 #accessibility +work ~1h30m",
    );
    const previewTokens = page.locator('[data-testid^="task-input-preview-"]');
    await expect(previewTokens).toHaveCount(6);
    expect(
      await previewTokens
        .locator("svg")
        .evaluateAll((icons) => icons.every((icon) => icon.getAttribute("aria-hidden") === "true")),
    ).toBe(true);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "task-input-all-preview-states",
      include: "#main-content form",
      knownFindings: [],
    });

    const completeTask = page.getByRole("button", {
      name: /Complete task: Focus contrast task/,
    });
    await completeTask.click();
    await expect(completeTask).not.toBeVisible();
    await page.locator("#main-content").focus();
    await page.keyboard.press("Control+z");

    const toast = page.getByRole("alert").filter({ hasText: /^Undone:/ });
    await expect(toast).toBeVisible();
    await expect(toast).toHaveCSS("opacity", "1");
    await expect(toast.getByRole("button", { name: "Redo" })).toBeVisible();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "actionable-toast",
      include: "[data-toast-id]",
      knownFindings: [],
    });

    await page.evaluate(() => {
      window.location.hash = "#/inbox?focus=1";
    });
    const focusMode = page.getByRole("dialog", { name: "Focus mode" });
    await expect(focusMode).toBeVisible();
    await expect(focusMode.getByTestId("focus-priority")).toHaveText("P2");
    await expect(focusMode.getByRole("button", { name: "Complete" })).toBeVisible();
    await expect(focusMode.locator("[data-recovery-notice-host]")).toContainText("Undone:");
    await expect(page.getByRole("alert").filter({ hasText: /^Undone:/ })).toHaveCount(1);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "focus-mode-with-actionable-toast",
      include: '[role="dialog"][aria-label="Focus mode"]',
      knownFindings: [],
    });

    const matrix = await page.evaluate(
      ({ accents }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas 2D context unavailable");

        const probe = document.createElement("span");
        probe.style.position = "fixed";
        probe.style.pointerEvents = "none";
        document.body.appendChild(probe);

        const resolveColor = (resolved: string): [number, number, number] => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = resolved;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
          return [red, green, blue];
        };
        const colorForToken = (token: string): [number, number, number] => {
          probe.style.color = `var(${token})`;
          return resolveColor(getComputedStyle(probe).color);
        };
        const colorsFor = (element: HTMLElement) => {
          const styles = getComputedStyle(element);
          return {
            foreground: resolveColor(styles.color),
            background: resolveColor(styles.backgroundColor),
            boundary: resolveColor(styles.borderTopColor),
          };
        };

        const stateIndicator = document.createElement("span");
        stateIndicator.className = "typing-shimmer";
        stateIndicator.setAttribute("aria-hidden", "true");
        stateIndicator.style.position = "fixed";
        stateIndicator.style.width = "5rem";
        stateIndicator.style.height = "0.25rem";
        document.body.append(stateIndicator);

        const previews = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid^="task-input-preview-"]'),
        );
        const priority = document.querySelector<HTMLElement>('[data-testid="focus-priority"]');
        const complete = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (button) => button.textContent?.trim() === "Complete",
        );
        const toastElement = document.querySelector<HTMLElement>("[data-toast-id]");
        const toastAction = toastElement?.querySelector<HTMLElement>("[data-toast-action]");
        if (previews.length !== 6 || !priority || !complete || !toastElement || !toastAction) {
          throw new Error("Affected contrast probes were not rendered");
        }
        // Measure each settled theme endpoint rather than a transition frame left
        // over from the previous matrix row.
        complete.style.transition = "none";
        toastAction.style.transition = "none";

        const rows = [];
        const root = document.documentElement;
        for (const theme of ["light", "dark", "nord"]) {
          root.classList.remove("dark", "nord");
          if (theme === "dark") root.classList.add("dark");
          if (theme === "nord") root.classList.add("dark", "nord");

          for (const accent of accents) {
            root.style.setProperty("--color-accent", accent);
            rows.push({
              theme,
              accent,
              previews: previews.map(colorsFor),
              priority: colorsFor(priority),
              complete: colorsFor(complete),
              action: colorForToken("--color-accent-action"),
              actionHover: colorForToken("--color-accent-action-hover"),
              foregroundHover: colorForToken("--color-accent-foreground-hover"),
              focus: colorForToken("--color-focus"),
              surface: colorForToken("--color-surface"),
              stateIndicator: colorsFor(stateIndicator),
              toastBackground: colorsFor(toastElement).background,
              toastAction: colorsFor(toastAction),
            });
          }
        }

        probe.remove();
        stateIndicator.remove();
        return rows;
      },
      { accents: ACCENT_MATRIX_COLORS },
    );

    expect(matrix).toHaveLength(3 * ACCENT_MATRIX_COLORS.length);
    for (const row of matrix) {
      for (const token of [...row.previews, row.priority]) {
        expect(
          contrastRatio(token.foreground, token.background),
          `${row.theme}/${row.accent}: preview text contrast`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(token.boundary, token.background),
          `${row.theme}/${row.accent}: preview boundary contrast`,
        ).toBeGreaterThanOrEqual(3);
      }
      expect(
        row.complete.background,
        `${row.theme}/${row.accent}: Focus complete uses semantic action token`,
      ).toEqual(row.action);
      expect(
        contrastRatio(row.complete.foreground, row.complete.background),
        `${row.theme}/${row.accent}: Focus complete text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.complete.foreground, row.actionHover),
        `${row.theme}/${row.accent}: filled-button hover text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.foregroundHover, row.surface),
        `${row.theme}/${row.accent}: link hover text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.complete.background, row.surface),
        `${row.theme}/${row.accent}: Focus complete boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(row.actionHover, row.surface),
        `${row.theme}/${row.accent}: filled-button hover boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(row.focus, row.surface),
        `${row.theme}/${row.accent}: focus indicator contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        row.stateIndicator.background,
        `${row.theme}/${row.accent}: typing state uses the semantic action token`,
      ).toEqual(row.action);
      expect(
        contrastRatio(row.stateIndicator.background, row.surface),
        `${row.theme}/${row.accent}: typing state indicator contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(row.toastAction.foreground, row.toastBackground),
        `${row.theme}/${row.accent}: toast action text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.toastAction.boundary, row.toastBackground),
        `${row.theme}/${row.accent}: toast action boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
    }

    const dismissToast = toast.getByRole("button", { name: "Dismiss notification" });
    await dismissToast.focus();
    await dismissToast.press("Space");
    await expect(toast).not.toBeVisible();
    await expect(focusMode.getByText("Focus contrast task", { exact: true })).toBeVisible();

    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-lifecycle-retried");
      window.dispatchEvent(
        new CustomEvent("junban:lifecycle-error", {
          detail: {
            message: "Focus Mode lifecycle retry fixture",
            retry: async () => {
              document.documentElement.dataset.lifecycleRetried = "true";
            },
          },
        }),
      );
    });
    const lifecycleAlert = focusMode
      .getByRole("alert")
      .filter({ hasText: "Focus Mode lifecycle retry fixture" });
    const retrySave = lifecycleAlert.getByRole("button", { name: "Retry save" });
    await expect(retrySave).toBeVisible();
    await retrySave.focus();
    await retrySave.press("Space");
    await expect
      .poll(() => page.locator("html").getAttribute("data-lifecycle-retried"))
      .toBe("true");
    await expect(lifecycleAlert).not.toBeVisible();
    await expect(focusMode.getByText("Focus contrast task", { exact: true })).toBeVisible();
  });

  test("runtime theme and selectable accent matrix meets contrast thresholds", async ({ page }) => {
    const tagResponse = await page.request.post("/api/tags", {
      data: { name: "contrast-matrix-tag", color: "#ffff00" },
    });
    expect(tagResponse.ok()).toBe(true);
    await createTaskViaApi(page, "Contrast matrix task", {
      priority: 2,
      tags: ["contrast-matrix-tag"],
    });
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Task: Contrast matrix task", exact: true }),
    ).toBeVisible();

    const matrix = await page.evaluate(
      ({ accents }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas 2D context unavailable");

        const probe = document.createElement("span");
        probe.style.position = "fixed";
        probe.style.pointerEvents = "none";
        document.body.appendChild(probe);

        const resolveColor = (resolved: string): [number, number, number] => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = resolved;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
          return [red, green, blue];
        };
        const colorForToken = (token: string): [number, number, number] => {
          probe.style.color = `var(${token})`;
          const resolved = getComputedStyle(probe).color;
          return resolveColor(resolved);
        };
        const colorsFor = (element: HTMLElement, base?: string) => {
          const styles = getComputedStyle(element);
          let background: [number, number, number];
          if (base) {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = base;
            context.fillRect(0, 0, 1, 1);
            context.fillStyle = styles.backgroundColor;
            context.fillRect(0, 0, 1, 1);
            const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
            background = [red, green, blue];
          } else {
            background = resolveColor(styles.backgroundColor);
          }
          return {
            foreground: resolveColor(styles.color),
            background,
          };
        };
        const resolvedToken = (token: string): string => {
          probe.style.color = `var(${token})`;
          return getComputedStyle(probe).color;
        };

        const taskOpen = document.querySelector<HTMLElement>(
          '[aria-label="Task: Contrast matrix task"]',
        );
        const completion = document.querySelector<HTMLElement>(
          '[aria-label^="Complete task: Contrast matrix task"]',
        );
        const tag = Array.from(taskOpen?.querySelectorAll<HTMLElement>("span") ?? []).find(
          (element) => element.textContent?.trim() === "contrast-matrix-tag",
        );
        const tagDecoration = tag?.querySelector<HTMLElement>('span[aria-hidden="true"]');
        const priorityDecoration = completion?.querySelector<HTMLElement>(
          'span[aria-hidden="true"]',
        );
        const fixture = document.createElement("div");
        fixture.style.cssText = "position:fixed;left:-10000px;top:0";
        const activeSelection = document.createElement("button");
        activeSelection.type = "button";
        activeSelection.setAttribute("aria-pressed", "true");
        activeSelection.className =
          "bg-accent-action/10 text-accent-foreground border border-accent-action";
        activeSelection.textContent = "Selected accent fixture";
        const accentLink = document.createElement("a");
        accentLink.href = "#main-content";
        accentLink.className =
          "text-accent-foreground hover:text-accent-foreground-hover focus-visible:ring-2 focus-visible:ring-focus";
        accentLink.textContent = "Accent link fixture";
        fixture.append(activeSelection, accentLink);
        document.body.append(fixture);
        const addTask = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (button) => button.textContent?.trim() === "Add task",
        );
        if (!taskOpen || !completion || !tag || !tagDecoration || !priorityDecoration || !addTask) {
          throw new Error("Seeded task and representative accent probes were not rendered");
        }

        const rows: Array<{
          theme: string;
          accent: string;
          decorative: [number, number, number];
          action: [number, number, number];
          foreground: [number, number, number];
          onAction: [number, number, number];
          focus: [number, number, number];
          surfaces: Array<[number, number, number]>;
          tagDecoration: [number, number, number];
          tagForeground: [number, number, number];
          tagBackground: [number, number, number];
          tagBoundary: [number, number, number];
          completionBoundary: [number, number, number];
          priorityDecoration: [number, number, number];
          selection: { foreground: [number, number, number]; background: [number, number, number] };
          link: { foreground: [number, number, number]; background: [number, number, number] };
          addTask: { foreground: [number, number, number]; background: [number, number, number] };
        }> = [];
        const root = document.documentElement;

        for (const theme of ["light", "dark", "nord"]) {
          root.classList.remove("dark", "nord");
          if (theme === "dark") root.classList.add("dark");
          if (theme === "nord") root.classList.add("dark", "nord");

          for (const accent of accents) {
            root.style.setProperty("--color-accent", accent);
            rows.push({
              theme,
              accent,
              decorative: colorForToken("--color-accent"),
              action: colorForToken("--color-accent-action"),
              foreground: colorForToken("--color-accent-foreground"),
              onAction: colorForToken("--color-on-accent-action"),
              focus: colorForToken("--color-focus"),
              surfaces: [
                colorForToken("--color-surface"),
                colorForToken("--color-surface-secondary"),
                colorForToken("--color-surface-tertiary"),
              ],
              tagDecoration: resolveColor(getComputedStyle(tagDecoration).backgroundColor),
              tagForeground: resolveColor(getComputedStyle(tag).color),
              tagBackground: resolveColor(getComputedStyle(tag).backgroundColor),
              tagBoundary: resolveColor(getComputedStyle(tag).borderTopColor),
              completionBoundary: resolveColor(getComputedStyle(completion).borderTopColor),
              priorityDecoration: resolveColor(
                getComputedStyle(priorityDecoration).backgroundColor,
              ),
              selection: colorsFor(activeSelection, resolvedToken("--color-surface")),
              link: colorsFor(accentLink),
              addTask: colorsFor(addTask),
            });
          }
        }

        probe.remove();
        fixture.remove();
        return rows;
      },
      { accents: ACCENT_MATRIX_COLORS },
    );

    expect(matrix).toHaveLength(3 * ACCENT_MATRIX_COLORS.length);
    for (const row of matrix) {
      expect(row.decorative, `${row.theme}/${row.accent}: selected accent remains intact`).toEqual(
        hexToRgb(row.accent),
      );
      for (const surface of row.surfaces) {
        expect(
          contrastRatio(row.foreground, surface),
          `${row.theme}/${row.accent}: accent foreground contrast`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(row.action, surface),
          `${row.theme}/${row.accent}: action boundary contrast`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          contrastRatio(row.focus, surface),
          `${row.theme}/${row.accent}: focus indicator contrast`,
        ).toBeGreaterThanOrEqual(3);
      }
      expect(
        contrastRatio(row.onAction, row.action),
        `${row.theme}/${row.accent}: on-action text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.selection.foreground, row.selection.background),
        `${row.theme}/${row.accent}: active selection text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.link.foreground, row.surfaces[0]),
        `${row.theme}/${row.accent}: representative link text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.addTask.foreground, row.addTask.background),
        `${row.theme}/${row.accent}: representative action text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.addTask.background, row.surfaces[0]),
        `${row.theme}/${row.accent}: representative action boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(row.tagForeground, row.tagBackground),
        `${row.theme}/${row.accent}: tag text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(row.tagBoundary, row.tagBackground),
        `${row.theme}/${row.accent}: tag boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(row.completionBoundary, row.surfaces[0]),
        `${row.theme}/${row.accent}: P2 completion boundary contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(row.tagDecoration).toEqual(hexToRgb("#ffff00"));
      expect(row.priorityDecoration).not.toEqual(row.completionBoundary);
    }
  });

  test("arbitrary persisted accent keeps semantic actions independent from the raw color", async ({
    page,
  }) => {
    const customAccent = "#123456";
    await setAppSettingViaApi(page, "accent_color", customAccent);
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--color-accent").trim().toLowerCase(),
        ),
      )
      .toBe(customAccent);

    const colors = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context unavailable");
      const probe = document.createElement("span");
      document.body.append(probe);
      const resolve = (value: string): Rgb => {
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
        return [red, green, blue];
      };
      const token = (name: string) => {
        probe.style.color = `var(${name})`;
        return resolve(getComputedStyle(probe).color);
      };
      const result = {
        persisted: document.documentElement.style.getPropertyValue("--color-accent").trim(),
        raw: token("--color-accent"),
        action: token("--color-accent-action"),
        onAction: token("--color-on-accent-action"),
        foreground: token("--color-accent-foreground"),
        focus: token("--color-focus"),
        surface: token("--color-surface"),
      };
      probe.remove();
      return result;
    });

    expect(colors.persisted.toLowerCase()).toBe(customAccent);
    expect(colors.raw).toEqual(hexToRgb(customAccent));
    expect(contrastRatio(colors.onAction, colors.action)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.foreground, colors.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.action, colors.surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colors.focus, colors.surface)).toBeGreaterThanOrEqual(3);
  });

  test("Filters and Labels disclosures expose labeled, keyboard-operable actions", async ({
    page,
  }, testInfo) => {
    await setAppSettingViaApi(page, "feature_filters_labels", "true");
    await setAppSettingViaApi(
      page,
      "saved_filters",
      JSON.stringify([
        { id: "keyboard-filter", name: "Keyboard filter", query: "p1" },
        { id: "delete-filter", name: "Delete with keyboard", query: "overdue" },
      ]),
    );
    const tagResponse = await page.request.post("/api/tags", {
      data: { name: "keyboard-label", color: "#ffff00" },
    });
    expect(tagResponse.ok()).toBe(true);
    await page.reload();
    await navigateTo(page, "Filters & Labels");

    const main = page.getByRole("main");
    const openFilter = main.getByRole("button", {
      name: 'Open filter "Keyboard filter" (p1)',
    });
    const editFilter = main.getByRole("button", { name: 'Edit filter "Keyboard filter"' });
    const deleteFilter = main.getByRole("button", {
      name: 'Delete filter "Delete with keyboard"',
    });
    const openLabel = main.getByRole("button", { name: 'Open label "keyboard-label"' });
    await expect(openFilter).toBeVisible();
    await expect(openLabel).toBeVisible();
    expect(
      await openFilter.evaluate((navigation) => navigation.querySelector("button") === null),
    ).toBe(true);

    await page.setViewportSize({ width: 320, height: 240 });
    for (const action of [editFilter, deleteFilter]) {
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeVisible();
      await expect(action).toHaveCSS("opacity", "1");
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    }
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "filters-labels-mobile-actions",
      include: "#main-content",
      knownFindings: [],
    });
    await page.setViewportSize({ width: 1280, height: 720 });

    await editFilter.focus();
    await expect(editFilter).toBeFocused();
    await expect(editFilter).toHaveCSS("opacity", "1");
    await editFilter.press("Enter");
    await expect(main.getByRole("textbox", { name: "Filter name" })).toHaveValue("Keyboard filter");
    await expect(main.getByRole("textbox", { name: "Filter query" })).toHaveValue("p1");
    await main.getByRole("textbox", { name: "Filter name" }).press("Escape");
    await expect(editFilter).toBeFocused();

    await deleteFilter.focus();
    await expect(deleteFilter).toBeFocused();
    await expect(deleteFilter).toHaveCSS("opacity", "1");

    await main.getByRole("button", { name: "Add filter" }).click();
    await expect(main.getByRole("textbox", { name: "Filter name" })).toBeVisible();
    await expect(main.getByRole("textbox", { name: "Filter query" })).toBeVisible();
    await main.getByRole("button", { name: "Add label" }).click();
    await expect(main.getByRole("textbox", { name: "Label name" })).toBeVisible();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "filters-labels-revealed-content",
      include: "#main-content",
      knownFindings: [],
    });
    await main.getByRole("button", { name: "Cancel" }).first().click();
    await expect(main.getByRole("button", { name: "Add filter" })).toBeFocused();
    await main.getByRole("button", { name: "Add filter" }).click();
    await main.getByRole("textbox", { name: "Filter name" }).press("Escape");
    await expect(main.getByRole("button", { name: "Add filter" })).toBeFocused();
    await main.getByRole("button", { name: "Cancel" }).click();

    await deleteFilter.focus();
    await deleteFilter.press("Space");
    await expect(deleteFilter).toHaveCount(0);
    await expect(openFilter).toBeFocused();
    await expect(main.getByRole("status")).toHaveText('Deleted filter "Delete with keyboard".');
    await expect(page).toHaveURL(/#\/filters-labels$/);

    await openFilter.focus();
    await openFilter.press("Enter");
    await expect(page).toHaveURL(/#\/filter\/p1$/);

    await navigateTo(page, "Filters & Labels");
    const restoredLabel = page
      .getByRole("main")
      .getByRole("button", { name: 'Open label "keyboard-label"' });
    await restoredLabel.focus();
    await restoredLabel.press("Space");
    await expect(page).toHaveURL(/#\/filter\/%23keyboard-label$/);
  });

  test("forced-colors mode preserves semantic actions, selection, and focus", async ({
    page,
  }, testInfo) => {
    await createProjectViaApi(page, "Forced colors project");
    await createTaskViaApi(page, "Forced colors task");
    await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
    await page.reload();

    const focusControls = [
      page.getByRole("button", { name: "Add task" }),
      page.getByRole("button", { name: "My Projects", exact: true }),
      page.getByRole("button", { name: "Complete task: Forced colors task" }),
    ];
    for (const control of focusControls) {
      await expect(control).toBeVisible();
      await control.focus();
      await expect(control).toBeFocused();
      const outline = await control.evaluate((element) => {
        const style = getComputedStyle(element);
        return { style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(outline.style).not.toBe("none");
      expect(Number.parseFloat(outline.width)).toBeGreaterThan(0);
    }

    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();

    const timeFormat = settings.getByRole("group", { name: "Time format" });
    const twelveHour = timeFormat.getByRole("radio", { name: "12-hour" });
    await expectVisibleFocusOutline(
      twelveHour,
      twelveHour.locator("xpath=following-sibling::label"),
    );
    const confirmDelete = settings.getByRole("checkbox", { name: "Confirm before deleting" });
    await expectVisibleFocusOutline(confirmDelete, confirmDelete.locator(".."));

    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(settings.getByRole("heading", { name: "Theme" })).toBeVisible();
    const colorScheme = settings.getByRole("group", { name: "Color scheme" });
    const systemScheme = colorScheme.getByRole("radio", { name: "System" });
    await expectVisibleFocusOutline(
      systemScheme,
      systemScheme.locator("xpath=following-sibling::label"),
    );
    const accentSwatch = settings.getByRole("radio", { name: /^Accent color / }).first();
    await expectVisibleFocusOutline(
      accentSwatch,
      accentSwatch.locator("xpath=following-sibling::label"),
    );
    const reduceAnimations = settings.getByRole("checkbox", { name: "Reduce animations" });
    await expectVisibleFocusOutline(reduceAnimations, reduceAnimations.locator(".."));

    await settings.getByRole("button", { name: "Extensions", exact: true }).click();
    const builtinExtensions = settings
      .getByRole("heading", { name: "Built-in Extensions" })
      .locator("..");
    await expect(builtinExtensions).toBeVisible();
    const pluginToggle = builtinExtensions.getByRole("checkbox").first();
    await expectVisibleFocusOutline(pluginToggle, pluginToggle.locator(".."));

    await settings.getByRole("button", { name: "Close settings" }).click();
    await expect(settings).not.toBeVisible();

    await page.evaluate(() => {
      const indicator = document.createElement("div");
      indicator.id = "forced-colors-typing-indicator";
      indicator.className = "typing-shimmer";
      indicator.setAttribute("aria-hidden", "true");
      indicator.style.width = "5rem";
      indicator.style.height = "0.25rem";
      document.body.append(indicator);
    });
    const typingIndicator = page.locator("#forced-colors-typing-indicator");
    await expect(typingIndicator).toHaveCSS("background-image", "none");
    await expect(typingIndicator).toHaveCSS("border-top-style", "solid");

    const metrics = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context unavailable");
      const probe = document.createElement("span");
      probe.style.forcedColorAdjust = "none";
      document.body.append(probe);
      const resolve = (value: string): Rgb => {
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
        return [red, green, blue];
      };
      const token = (name: string) => {
        probe.style.color = `var(${name})`;
        return resolve(getComputedStyle(probe).color);
      };
      const result = {
        action: token("--color-accent-action"),
        onAction: token("--color-on-accent-action"),
        foreground: token("--color-accent-foreground"),
        focus: token("--color-focus"),
        surface: token("--color-surface"),
      };
      probe.remove();
      return result;
    });

    expect(contrastRatio(metrics.onAction, metrics.action)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(metrics.foreground, metrics.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(metrics.action, metrics.surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(metrics.focus, metrics.surface)).toBeGreaterThanOrEqual(3);
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "forced-colors-shell",
      include: "body",
      knownFindings: [],
    });
  });

  test("OS and app reduced-motion preferences stop infinite motion globally", async ({ page }) => {
    const readMotion = async (appPreference: boolean) => {
      await page.evaluate((enabled) => {
        document.documentElement.classList.toggle("reduce-motion", enabled);
      }, appPreference);
      return page.evaluate(() => {
        const pulse = document.createElement("div");
        pulse.className = "animate-pulse";
        const shimmer = document.createElement("div");
        shimmer.className = "typing-shimmer";
        const transition = document.createElement("div");
        transition.className = "transition-all duration-500";
        document.body.append(pulse, shimmer, transition);

        const result = {
          pulseDelay: getComputedStyle(pulse).animationDelay,
          pulseDuration: getComputedStyle(pulse).animationDuration,
          pulseIterations: getComputedStyle(pulse).animationIterationCount,
          shimmerDelay: getComputedStyle(shimmer).animationDelay,
          shimmerDuration: getComputedStyle(shimmer).animationDuration,
          shimmerIterations: getComputedStyle(shimmer).animationIterationCount,
          transitionDelay: getComputedStyle(transition).transitionDelay,
          transitionDuration: getComputedStyle(transition).transitionDuration,
        };
        pulse.remove();
        shimmer.remove();
        transition.remove();
        return result;
      });
    };

    const durationInMs = (value: string) => {
      const duration = Number.parseFloat(value);
      return value.endsWith("ms") ? duration : duration * 1000;
    };

    await page.emulateMedia({ reducedMotion: "reduce" });
    const osMotion = await readMotion(false);
    expect(osMotion.pulseIterations).toBe("1");
    expect(osMotion.shimmerIterations).toBe("1");
    expect(durationInMs(osMotion.pulseDelay)).toBe(0);
    expect(durationInMs(osMotion.pulseDuration)).toBeLessThanOrEqual(0.01);
    expect(durationInMs(osMotion.shimmerDelay)).toBe(0);
    expect(durationInMs(osMotion.shimmerDuration)).toBeLessThanOrEqual(0.01);
    expect(durationInMs(osMotion.transitionDelay)).toBe(0);
    expect(durationInMs(osMotion.transitionDuration)).toBeLessThanOrEqual(0.01);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    const appMotion = await readMotion(true);
    expect(appMotion.pulseIterations).toBe("1");
    expect(appMotion.shimmerIterations).toBe("1");
    expect(durationInMs(appMotion.pulseDelay)).toBe(0);
    expect(durationInMs(appMotion.pulseDuration)).toBeLessThanOrEqual(0.01);
    expect(durationInMs(appMotion.shimmerDelay)).toBe(0);
    expect(durationInMs(appMotion.shimmerDuration)).toBeLessThanOrEqual(0.01);
    expect(durationInMs(appMotion.transitionDelay)).toBe(0);
    expect(durationInMs(appMotion.transitionDuration)).toBeLessThanOrEqual(0.01);
  });

  test("Task Jar immediately reveals its choice for OS and app reduced motion", async ({
    page,
  }) => {
    await setAppSettingViaApi(page, "eat_the_frog_enabled", "true");
    await createTaskViaApi(page, "Reduced motion jar one", { dueDate: localDateKey() });
    await createTaskViaApi(page, "Reduced motion jar two", { dueDate: localDateKey() });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await navigateTo(page, "Today");

    const openJar = page.getByRole("button", { name: "Pick a random task" });
    await openJar.click();
    let jar = page.getByRole("dialog", { name: "Task Jar" });
    await expect(jar.getByRole("button", { name: "Start This Task" })).toBeEnabled();
    await expect(jar.getByTestId("task-jar-selection")).not.toHaveClass(/animate-pulse/);
    await expect(jar.getByText(/Reduced motion jar (one|two)/, { exact: true })).toBeVisible();
    await jar.getByRole("button", { name: "Close" }).click();

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          document.documentElement.classList.add("reduce-motion");
          requestAnimationFrame(() => resolve());
        }),
    );
    await openJar.click();
    jar = page.getByRole("dialog", { name: "Task Jar" });
    await expect(jar.getByRole("button", { name: "Start This Task" })).toBeEnabled();
    await expect(jar.getByTestId("task-jar-selection")).not.toHaveClass(/animate-pulse/);
    await expect(jar.getByText(/Reduced motion jar (one|two)/, { exact: true })).toBeVisible();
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

    const essentialsOrigin = dialog.getByRole("button", { name: "Essentials", exact: true });
    await essentialsOrigin.click();
    let essentialsDialog = page.getByRole("dialog", { name: "Essentials" });
    const settingsBack = essentialsDialog.getByRole("button", { name: "Back to settings" });
    await expect(settingsBack).toBeFocused();
    await expect(essentialsDialog.getByRole("status")).toHaveText("Essentials settings opened");
    await expect(essentialsDialog.getByText("Date & Time")).toBeVisible();
    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "settings-mobile-essentials-320x240",
      include: '[data-testid="settings-surface"]',
      knownFindings: [],
    });

    await settingsBack.click();
    const restoredOrigin = dialog.getByRole("button", { name: "Essentials", exact: true });
    await expect(restoredOrigin).toBeFocused();
    await restoredOrigin.click();
    essentialsDialog = page.getByRole("dialog", { name: "Essentials" });
    await expect(essentialsDialog.getByRole("button", { name: "Back to settings" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(essentialsDialog).not.toBeVisible();
    await expect(drawer).toBeVisible();
    await expect(trigger).toBeFocused();
  });
});
