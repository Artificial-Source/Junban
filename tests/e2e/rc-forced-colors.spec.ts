import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { appUrlWithToken, startServer } from "./fixtures";

test("Today nudge and Add task labels remain readable in forced colors", async ({
  page,
  request,
}, info) => {
  const server = await startServer({ seed: false });
  try {
    await expect(
      await request.post(`${server.baseUrl}/api/v1/tasks`, {
        headers: {
          Authorization: `Bearer ${server.token}`,
          Origin: server.baseUrl,
          "Idempotency-Key": randomUUID(),
        },
        data: { title: "Return the library book", due_date: "2001-01-01" },
      }),
    ).toBeOK();
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    const toast = page.getByRole("alert").filter({ hasText: "You have 1 overdue task" });
    const message = toast.getByText("You have 1 overdue task", { exact: true });
    const dismiss = toast.getByRole("button", { name: "Dismiss", exact: true });
    const add = page.getByRole("main").getByRole("button", { name: "Add task", exact: true });
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
      await expect(add).toBeDisabled();
      await toast.getByRole("button", { name: "Dismiss notification" }).focus();
      // Chromium paints a Canvas backplate behind text, even on an inverted fill.
      const canvas = await page
        .locator("html")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      await page.screenshot({ path: info.outputPath(`today-${width}.png`) });
      for (const label of [message, dismiss, add]) {
        await expect(label).toBeVisible();
        const foreground = await label.evaluate((el) => getComputedStyle(el).color);
        expect.soft(foreground, `${label} against the Canvas backplate`).not.toBe(canvas);
      }
    }
    await dismiss.click();
    await expect(toast).toBeHidden();
  } finally {
    await server.cleanup();
  }
});

test("selected rows, checked segments and switches stay distinguishable in forced colors", async ({
  page,
  request,
}) => {
  const server = await startServer({ seed: false });
  try {
    for (const title of ["Sweep the porch", "Oil the gate hinge"]) {
      await expect(
        await request.post(`${server.baseUrl}/api/v1/tasks`, {
          headers: {
            Authorization: `Bearer ${server.token}`,
            Origin: server.baseUrl,
            "Idempotency-Key": randomUUID(),
          },
          data: { title },
        }),
      ).toBeOK();
    }
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
    const row = (title: string) => page.locator("[data-density-row]", { hasText: title }).first();
    const outline = (title: string) =>
      row(title).evaluate((el) => getComputedStyle(el).outlineStyle);
    await row("Sweep the porch").locator("[data-task-focus-control]").focus();
    await page.keyboard.press("Space");
    // Forced colors drop box-shadows and tints, so selection must survive as an outline.
    await expect.poll(() => outline("Sweep the porch")).toBe("solid");
    expect(await outline("Oil the gate hinge")).toBe("none");

    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/appearance"));
    const scheme = page.getByRole("group", { name: "Color scheme" }).getByRole("radio");
    await expect(scheme).toHaveCount(4);
    const segments = await scheme.evaluateAll((inputs) =>
      inputs.map((input) => ({
        checked: (input as HTMLInputElement).checked,
        outline: getComputedStyle(input.nextElementSibling!).outlineStyle,
      })),
    );
    for (const { checked, outline } of segments) expect(outline).toBe(checked ? "solid" : "none");

    const motion = page.getByRole("checkbox", { name: "Reduce animations" });
    const switchParts = () =>
      motion.evaluate((input) => {
        const track = getComputedStyle(input.parentElement!);
        return {
          border: track.borderTopStyle,
          track: track.backgroundColor,
          knob: getComputedStyle(input.nextElementSibling!).backgroundColor,
          canvas: getComputedStyle(document.documentElement).backgroundColor,
        };
      });
    const wasOn = await motion.isChecked();
    const before = await switchParts();
    await page.locator("label", { has: motion }).click();
    await expect(motion).toBeChecked({ checked: !wasOn });
    // The switch is controlled: it repaints once the saved setting comes back.
    await expect.poll(async () => (await switchParts()).track).not.toBe(before.track);
    const after = await switchParts();
    const [off, on] = wasOn ? [after, before] : [before, after];
    expect(off.border).toBe("solid");
    expect(off.knob).not.toBe(off.track);
    expect(on.track).not.toBe(on.canvas);
    expect(on.knob).not.toBe(on.track);
  } finally {
    await server.cleanup();
  }
});
