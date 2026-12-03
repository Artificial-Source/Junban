// Headless Chromium is only the hosted-browser peer; native input is witnessed separately.
import { chromium } from "@playwright/test";
import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
let browser;
let phase = "read synthetic profile input";
try {
  const { origin, token, hostedTitle, nativeTitle } = JSON.parse((await input.next()).value);
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("requires literal loopback");
  phase = "open authenticated hosted workspace";
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${origin}/today#access_token=${encodeURIComponent(token)}`);
  const box = page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
  phase = "write from hosted Chromium";
  await box.fill(hostedTitle);
  await box.press("Enter");
  await page.getByRole("button", { name: `Complete task: ${hostedTitle}`, exact: true }).waitFor();
  console.log("hosted-write-committed");
  phase = "read native WebKit write in hosted Chromium";
  await page.getByRole("button", { name: `Complete task: ${nativeTitle}`, exact: true }).waitFor();
  console.log("native-write-visible-in-hosted-browser");
} catch {
  // Playwright errors can contain a navigation URL; never log the fragment credential.
  console.error(`Installed hosted-browser check failed: ${phase}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
