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
