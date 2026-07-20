import fs from "node:fs";
import path from "node:path";
import { chromium, expect } from "@playwright/test";

const appUrl = process.env.APP_URL;
const apiBase = "http://127.0.0.1:4182/api";
const token = process.env.API_TOKEN_B;
const artifactDir = path.join(process.env.ARTIFACT_DIR, "temporal");

async function api(method, route, body) {
  const response = await fetch(`${apiBase}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${await response.text()}`);
  const value = await response.json();
  return value.data?.task ?? value.data ?? value.task ?? value;
}

await api("PUT", "/settings/onboarding_completed", { value: "true" });
const sentinelTitles = new Set([
  "Midnight rollover sentinel",
  "Overdue remains visible sentinel",
  "Absolute timezone sentinel",
  "DST nonexistent wall time sentinel",
  "DST ambiguous wall time sentinel",
]);
for (const task of await api("GET", "/tasks")) {
  if (sentinelTitles.has(task.title)) await api("DELETE", `/tasks/${task.id}`);
}
const rollover = await api("POST", "/tasks", {
  title: "Midnight rollover sentinel",
  dueDate: "2025-06-19T07:00:00.000Z",
  dueTime: false,
});
await api("POST", "/tasks", {
  title: "Overdue remains visible sentinel",
  dueDate: "2025-06-17T07:00:00.000Z",
  dueTime: false,
});
await api("POST", "/tasks", {
  title: "Absolute timezone sentinel",
  dueDate: "2025-06-19T00:00:00.000Z",
  dueTime: true,
});
await api("POST", "/tasks", {
  title: "DST nonexistent wall time sentinel",
  remindAt: "2027-03-14T06:30:00.000Z",
});
const ambiguous = await api("POST", "/tasks", {
  title: "DST ambiguous wall time sentinel",
  remindAt: "2027-11-07T05:30:00.000Z",
});

const browser = await chromium.launch({ headless: true });
const results = {};

async function newPage(timezoneId, fixedTime) {
  const context = await browser.newContext({ timezoneId, viewport: { width: 1280, height: 900 } });
  await context.addInitScript(
    ({ apiUrl, apiToken }) => {
      localStorage.setItem("junban.remoteApiUrl", apiUrl);
      localStorage.setItem("junban.remoteApiToken", apiToken);
    },
    { apiUrl: apiBase, apiToken: token },
  );
  const page = await context.newPage();
  if (fixedTime) await page.clock.install({ time: new Date(fixedTime) });
  await page.goto(appUrl, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 15000 });
  return { context, page };
}

// Midnight rollover without reload.
{
  const { context, page } = await newPage("America/Los_Angeles", "2025-06-19T06:59:55.000Z");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByText("Overdue remains visible sentinel", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Midnight rollover sentinel", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(artifactDir, "before-midnight.png"), fullPage: true });
  await page.clock.fastForward(10_000);
  await expect(page.getByText("Midnight rollover sentinel", { exact: true }).first()).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: path.join(artifactDir, "after-midnight.png"), fullPage: true });
  results.midnightRollover = { result: "pass", taskId: rollover.id, reloadRequired: false, overdueRetained: true };
  await context.close();
}

// Compare local-calendar expectations with the Today view's grouping at one absolute instant.
for (const [timezoneId, expectedToday] of [["America/Los_Angeles", true], ["Asia/Tokyo", false]]) {
  const { context, page } = await newPage(timezoneId, "2025-06-18T12:00:00.000Z");
  const localDue = await page.evaluate(() => new Date("2025-06-19T00:00:00.000Z").toString());
  const localNow = await page.evaluate(() => new Date().toString());
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const count = await page.getByText("Absolute timezone sentinel", { exact: true }).count();
  const todayText = await page.locator("main").innerText();
  results.timezoneChange ??= {};
  results.timezoneChange[timezoneId] = { expectedToday, observedToday: count > 0, localNow, localDue, todayText };
  await page.screenshot({ path: path.join(artifactDir, `timezone-${timezoneId.replaceAll("/", "-")}-today.png`), fullPage: true });
  if (timezoneId === "America/Los_Angeles") {
    await page.getByRole("button", { name: "Upcoming", exact: true }).click();
    await expect(page.getByText("Absolute timezone sentinel", { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: path.join(artifactDir, "timezone-la-upcoming-misgroup.png"), fullPage: true });
  }
  await context.close();
}
results.timezoneChange.result = results.timezoneChange["America/Los_Angeles"].observedToday ? "pass" : "finding";
results.timezoneChange.finding = "A timed task due at 5:00 PM on the browser's local June 18 is omitted from Today because grouping compares the UTC ISO date prefix (June 19).";

// DST picker rejects a nonexistent spring-forward wall time and disambiguates a fall-back time.
{
  const { context, page } = await newPage("America/New_York");
  await page.getByRole("button", { name: "Inbox", exact: true }).click();

  await page.getByText("DST nonexistent wall time sentinel", { exact: true }).first().click();
  await page.getByRole("button", { name: "Edit reminder" }).click();
  const springPicker = page.getByRole("dialog", { name: "Choose date and time" });
  await springPicker.getByLabel("Time").fill("02:30");
  await expect(springPicker.getByRole("alert")).toContainText(/does not exist/i);
  await expect(springPicker.getByRole("button", { name: "Apply" })).toBeDisabled();
  await page.screenshot({ path: path.join(artifactDir, "dst-nonexistent.png"), fullPage: true });
  await springPicker.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Close task details" }).click();

  await page.getByText("DST ambiguous wall time sentinel", { exact: true }).first().click();
  await page.getByRole("button", { name: "Edit reminder" }).click();
  const fallPicker = page.getByRole("dialog", { name: "Choose date and time" });
  await expect(fallPicker.getByRole("radio", { name: "Earlier (UTC−04:00)" })).toBeChecked();
  await fallPicker.getByRole("radio", { name: "Later (UTC−05:00)" }).check();
  await page.screenshot({ path: path.join(artifactDir, "dst-ambiguous.png"), fullPage: true });
  await fallPicker.getByRole("button", { name: "Apply" }).click();
  await expect(fallPicker).toBeHidden();
  await expect.poll(async () => (await api("GET", `/tasks/${ambiguous.id}`)).remindAt).toBe("2027-11-07T06:30:00.000Z");
  results.dstPicker = {
    result: "pass",
    nonexistentTimeRejected: true,
    ambiguousOffsetsExposed: ["UTC−04:00", "UTC−05:00"],
    laterChoicePersisted: "2027-11-07T06:30:00.000Z",
  };
  await context.close();
}

await browser.close();
fs.writeFileSync(path.join(artifactDir, "browser-temporal-results.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
