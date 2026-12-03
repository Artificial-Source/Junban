import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { AppSettingsResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer } from "./fixtures";

for (const [view, path, width] of [
  ["Quick Wins", "/dopamine-menu", 390],
  ["Today", "/today", 1280],
] as const) {
  test(`${view} draws eligible tasks, redraws without repeating and opens the keyboard selection`, async ({
    page,
    request,
  }, testInfo) => {
    const server = await startServer({ seed: false });
    try {
      const api = `${server.baseUrl}/api/v1`;
      const headers = { Authorization: `Bearer ${server.token}`, Origin: server.baseUrl };
      const settingsResponse = await request.get(`${api}/settings`, { headers });
      await expect(settingsResponse).toBeOK();
      const settings: AppSettingsResponse = await settingsResponse.json();
      await expect(
        await request.patch(`${api}/settings`, {
          headers: { ...headers, "Idempotency-Key": randomUUID() },
          data: {
            features: { ...settings.features, task_jar_enabled: true, nudges_enabled: false },
          },
        }),
      ).toBeOK();
      const eligible = ["Return the library book", "Post the meter reading"];
      for (const [title, due_date] of [
        [eligible[0], "2001-01-01"],
        [eligible[1], "2001-01-02"],
        ["Order a replacement", "2099-09-01"],
      ]) {
        await expect(
          await request.post(`${api}/tasks`, {
            headers: { ...headers, "Idempotency-Key": randomUUID() },
            data: { title, due_date },
          }),
        ).toBeOK();
      }
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(appUrlWithToken(server.baseUrl, server.token, path));
      const opener = page.getByRole("button", { name: "Pick a random task" });
      await opener.focus();
      await page.keyboard.press("Enter");
      const jar = page.getByRole("dialog", { name: "Task Jar" });
      await expect(jar.getByRole("button", { name: "Close Task Jar" })).toBeFocused();
      const pick = jar.getByTestId("task-jar-selection");
      const first = await pick.innerText();
      expect(eligible).toContain(first);
      await page.keyboard.press("Tab");
      const shake = jar.getByRole("button", { name: "Shake Again" });
      await expect(shake).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(pick).toHaveText(eligible.find((title) => title !== first)!);
      await expect(shake).toBeFocused();
      await testInfo.attach("Task Jar", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      await page.keyboard.press("Escape");
      await expect(jar).toBeHidden();
      await expect(opener).toBeFocused();
      await page.keyboard.press("Enter");
      const chosen = await pick.innerText();
      await jar.getByRole("button", { name: "Start This Task" }).press("Enter");
      await expect(jar).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(chosen);
    } finally {
      await server.cleanup();
    }
  });
}
