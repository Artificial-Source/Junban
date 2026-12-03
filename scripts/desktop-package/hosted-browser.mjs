// Headless Chromium is only the hosted-browser peer; native input is witnessed separately.
import { chromium } from "@playwright/test";
import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
let browser;
let phase = "read synthetic profile input";
try {
  const { origin, token, hostedTitle, nativeTitle, completedTitle, restoredId } = JSON.parse(
    (await input.next()).value,
  );
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("requires literal loopback");
  phase = "open authenticated hosted workspace";
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  const view = restoredId ? "completed" : "today";
  await page.goto(`${origin}/${view}#access_token=${encodeURIComponent(token)}`);
  let taskId = restoredId;
  if (!restoredId) {
    phase = "write from hosted Chromium";
    const box = page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
    await box.fill(hostedTitle);
    await box.press("Enter");
    await page
      .getByRole("button", { name: `Complete task: ${hostedTitle}`, exact: true })
      .waitFor();
    if (completedTitle) {
      taskId = await page
        .locator("[data-task-id]")
        .filter({ hasText: hostedTitle })
        .getAttribute("data-task-id");
      phase = "open empty completion history before the native edit";
      const link = page.getByRole("link", { name: "Completed", exact: true });
      if (!(await link.isVisible()))
        await page.getByRole("button", { name: "More views", exact: true }).click();
      await link.click();
      await page.getByText("No completed tasks yet", { exact: true }).waitFor();
      console.log(JSON.stringify({ taskId }));
    } else {
      console.log("hosted-write-committed");
      phase = "read native WebKit write in hosted Chromium";
      await page
        .getByRole("button", { name: `Complete task: ${nativeTitle}`, exact: true })
        .waitFor();
      console.log("native-write-visible-in-hosted-browser");
    }
  }
  if (completedTitle) {
    phase = "read the completed task in hosted Chromium";
    const row = page.getByText(completedTitle, { exact: true });
    await row.waitFor({ timeout: 90_000 });
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${origin}/api/v1/tasks/${taskId}` && r.ok()),
      row.click(),
    ]);
    const task = await response.json();
    if (task.id !== taskId || task.title !== completedTitle || task.status !== "completed") {
      throw new Error("wrong completed task");
    }
    console.log(JSON.stringify({ completed: task.id, revision: task.revision }));
  }
} catch {
  // Playwright errors can contain a navigation URL; never log the fragment credential.
  console.error(`Installed hosted-browser check failed: ${phase}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
