import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { TimeBlockListResponse } from "../../src/ui/api/types";
import type { components } from "../../src/ui/api/generated";
import { appUrlWithToken, startServer } from "./fixtures";

test.use({ timezoneId: "UTC" });

test("without a provider, preview around locked work, cancel, reject a stale schedule and resume reviewed blocks after a lost reply", async ({
  page,
  request,
}) => {
  const server = await startServer({ seed: false });
  try {
    const headers = { Authorization: `Bearer ${server.token}`, Origin: server.baseUrl };
    const api = `${server.baseUrl}/api/v1`;
    async function create(path: string, data: object) {
      const result = await request.post(api + path, {
        headers: { ...headers, "Idempotency-Key": randomUUID() },
        data,
      });
      expect(result.status()).toBe(201);
    }
    const date = "2027-07-23";
    const settings = (await (
      await request.get(api + "/ai/config", { headers })
    ).json()) as components["schemas"]["AiConfigResponse"];
    expect(settings.ai.enabled).toBe(false);
    await create("/time-blocks", {
      title: "Reserved",
      date,
      start: "09:00",
      end: "10:00",
      locked: true,
    });
    await create("/tasks", { title: "Review maps", priority: 1, estimated_minutes: 45 });
    await create("/tasks", { title: "Check bearings", priority: 2, estimated_minutes: 400 });
    await create("/tasks", { title: "Sort receipts", priority: 4, estimated_minutes: 45 });
    async function blocks() {
      const result = await request.get(`${api}/time-blocks?from=${date}&to=${date}`, { headers });
      return ((await result.json()) as TimeBlockListResponse).time_blocks;
    }
    const providerRequests: string[] = [];
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        (url.origin !== server.baseUrl || /\/ai\/responses/.test(url.pathname))
      )
        providerRequests.push(url.origin + url.pathname);
    });
    await page.clock.setFixedTime(new Date("2027-07-23T12:00:00Z"));
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/timeblocking"));
    const preview = page.getByRole("button", { name: "Auto-schedule", exact: true });
    const dialog = page.getByRole("dialog", { name: "Schedule preview" });
    const apply = dialog.getByRole("button", { name: "Apply schedule" });
    await preview.click();
    await expect(dialog.getByRole("listitem").filter({ hasText: "Review maps" })).toContainText(
      "10:00 – 10:45",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect((await blocks()).map((b) => b.title)).toEqual(["Reserved"]);
    await preview.click();
    await expect(apply).toBeVisible();
    await create("/time-blocks", { title: "New appointment", date, start: "10:00", end: "10:30" });
    await apply.click();
    await expect(dialog.getByRole("alert")).toContainText("schedule changed");
    expect((await blocks()).map((b) => b.title).sort()).toEqual(["New appointment", "Reserved"]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await preview.click();
    await expect(dialog.getByRole("listitem").filter({ hasText: "Review maps" })).toContainText(
      "10:30 – 11:15",
    );
    await expect(dialog.getByRole("listitem").filter({ hasText: "Check bearings" })).toContainText(
      "11:30 – 17:00",
    );
    await expect(dialog.getByText("Only 330 of 400 estimated minutes fit.")).toBeVisible();
    await expect(dialog.getByText("1 task could not fit (45 estimated minutes).")).toBeVisible();
    let dropped = false;
    await page.route("**/api/v1/time-blocks", async (route) => {
      if (
        !dropped &&
        route.request().method() === "POST" &&
        route.request().postDataJSON().title === "Check bearings"
      ) {
        dropped = true;
        expect((await route.fetch()).status()).toBe(201);
        await route.abort("failed");
      } else await route.continue();
    });
    await apply.click();
    await expect(dialog.getByRole("alert")).toContainText("1 of 2 blocks confirmed");
    const committed = await blocks();
    expect(committed.map((b) => b.title).sort()).toEqual([
      "Check bearings",
      "New appointment",
      "Reserved",
      "Review maps",
    ]);
    await dialog.getByRole("button", { name: "Retry apply" }).click();
    await expect(dialog).toBeHidden();
    expect((await blocks()).map((b) => b.id).sort()).toEqual(committed.map((b) => b.id).sort());
    expect(providerRequests).toEqual([]);
  } finally {
    await server.cleanup();
  }
});

test("focus uses the recurring occurrence’s actual remaining time across the New York fall fold", async ({
  page,
  request,
}) => {
  const server = await startServer({ seed: false });
  try {
    const response = await request.post(`${server.baseUrl}/api/v1/time-blocks`, {
      headers: {
        Authorization: `Bearer ${server.token}`,
        Origin: server.baseUrl,
        "Idempotency-Key": randomUUID(),
      },
      data: {
        title: "Sunday writing",
        date: "2027-10-31",
        start: "01:30",
        end: "02:15",
        time_zone: "America/New_York",
        recurrence_rule: "weekly",
      },
    });
    expect(response.status()).toBe(201);
    await page.clock.setFixedTime(new Date("2027-11-07T05:45:00Z"));
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/timeblocking"));
    await page.getByRole("button", { name: "Focus on Sunday writing" }).click();
    await expect(page.getByRole("timer")).toHaveText("Sunday writing: 1h 30m remaining");
    await page.getByRole("button", { name: "Stop focus" }).click();
    await expect(page.getByRole("timer")).toBeHidden();
  } finally {
    await server.cleanup();
  }
});

test("scheduling without dragging uses visible, keyboard-operable controls", async ({
  page,
  request,
}) => {
  const server = await startServer({ seed: false });
  try {
    const created = await request.post(`${server.baseUrl}/api/v1/tasks`, {
      headers: {
        Authorization: `Bearer ${server.token}`,
        Origin: server.baseUrl,
        "Idempotency-Key": randomUUID(),
      },
      data: { title: "Fold the tarp", priority: 2 },
    });
    expect(created.status()).toBe(201);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/timeblocking"));
    const sidebar = page.getByTestId("timeblocking-task-sidebar");
    const schedule = sidebar.getByRole("button", { name: "Add Fold the tarp to the schedule" });
    const addSlot = page.getByRole("button", { name: "Add slot", exact: true });
    // Visually hidden buttons still have a 1px box; real targets are at least 24px.
    for (const control of [schedule, addSlot]) {
      const box = await control.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(24);
      expect(box?.height).toBeGreaterThanOrEqual(24);
    }

    await schedule.click();
    const editor = page.getByRole("dialog");
    await expect(editor).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();

    await sidebar.getByRole("button", { name: "Fold the tarp, priority 2", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Task: Fold the tarp" })).toBeVisible();
  } finally {
    await server.cleanup();
  }
});
