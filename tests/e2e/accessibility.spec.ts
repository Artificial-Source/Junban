import { expect, test } from "@playwright/test";
import { DEFAULT_PROJECT_COLORS } from "../../src/config/defaults.js";
import { ACCENT_COLORS } from "../../src/ui/components/onboarding/constants.js";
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

const SELECT_CLASS =
  "px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface";

const SETTINGS_MILESTONE_5_FINDINGS: KnownAccessibilityFinding[] = [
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
];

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

    await taskControls[0].focus();
    await taskControls[0].press("Space");
    await expect(page.getByRole("dialog", { name: "Task details" })).toHaveCount(0);

    await taskOpen.focus();
    await taskOpen.press("Enter");
    const taskDetails = page.getByRole("dialog", { name: "Task details" });
    await expect(taskDetails).toBeVisible();
    await taskDetails.getByRole("button", { name: "Close" }).click();
    await expect(taskDetails).not.toBeVisible();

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

  test("runtime theme and selectable accent matrix meets contrast thresholds", async ({ page }) => {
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

        const colorForToken = (token: string): [number, number, number] => {
          probe.style.color = `var(${token})`;
          const resolved = getComputedStyle(probe).color;
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = resolved;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
          return [red, green, blue];
        };

        const rows: Array<{
          theme: string;
          accent: string;
          decorative: [number, number, number];
          action: [number, number, number];
          foreground: [number, number, number];
          onAction: [number, number, number];
          surfaces: Array<[number, number, number]>;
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
              surfaces: [
                colorForToken("--color-surface"),
                colorForToken("--color-surface-secondary"),
                colorForToken("--color-surface-tertiary"),
              ],
            });
          }
        }

        probe.remove();
        return rows;
      },
      { accents: SELECTABLE_ACCENTS },
    );

    expect(matrix).toHaveLength(3 * SELECTABLE_ACCENTS.length);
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
      }
      expect(
        contrastRatio(row.onAction, row.action),
        `${row.theme}/${row.accent}: on-action text contrast`,
      ).toBeGreaterThanOrEqual(4.5);
    }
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

  test("Settings path gates new axe regressions while A11Y-001 remains explicit", async ({
    page,
  }, testInfo) => {
    testInfo.annotations.push({
      type: "known-accessibility-finding",
      description:
        "A11Y-001: Settings dialog/focus semantics and five select labels remain explicit follow-up work.",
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
