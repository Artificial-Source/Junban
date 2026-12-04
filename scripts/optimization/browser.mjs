// Use a private pipe for checkpoints: X11/DBus services can also write to stdout.
import assert from "node:assert/strict";
import { writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { dirname, join, resolve } from "node:path";

const [engine, packageRoot] = process.argv.slice(2);
const checkpoint = (name) => writeSync(Number(process.env.JUNBAN_BENCH_SIGNAL_FD), `${name}\n`);
assert(["chromium", "webkit"].includes(engine));
assert(process.env.DISPLAY, "Run on a private Xvfb display");
assert.equal(process.env.GDK_BACKEND, "x11", "Private X11 backend required");
for (const key of ["WAYLAND_DISPLAY", "WAYLAND_SOCKET"]) {
  assert.equal(process.env[key], undefined, `Refusing inherited ${key}`);
}
const { chromium, webkit, expect } = createRequire(resolve(packageRoot, "package.json"))(
  "@playwright/test",
);
// WebKit's Linux headless launcher selects WPE; headed Xvfb selects WebKitGTK.
const launchOptions = { headless: false };
if (engine === "chromium") launchOptions.args = ["--ozone-platform=x11"];
if (engine === "webkit" && process.env.JUNBAN_BENCH_WEBKIT_LIBS) {
  // Playwright's Linux MiniBrowser shell wrapper replaces LD_LIBRARY_PATH.
  // Use its exact GTK binary and bundled libraries, then the private distro dependencies.
  const gtk = join(dirname(webkit.executablePath()), "minibrowser-gtk");
  launchOptions.executablePath = join(gtk, "bin/MiniBrowser");
  launchOptions.env = {
    ...process.env,
    WEBKIT_EXEC_PATH: join(gtk, "bin"),
    WEBKIT_INJECTED_BUNDLE_PATH: join(gtk, "lib"),
    WEBKIT_FORCE_COMPLEX_TEXT: "1",
    LD_LIBRARY_PATH: [
      join(gtk, "lib"),
      join(gtk, "sys/lib"),
      process.env.JUNBAN_BENCH_WEBKIT_LIBS,
    ].join(":"),
  };
}
const browser = await { chromium, webkit }[engine].launch(launchOptions);
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const main = page.getByRole("main");
  const pending = new Map();
  const requests = [];
  const readings = {};
  let journey = "today";
  let origin;
  const link = (name) => page.getByRole("link", { name, exact: true });
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.origin !== origin) return;
    const path = url.pathname.replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi, ":id");
    pending.set(r, { journey, method: r.method(), path, start: performance.now() });
  });
  page.on("response", (res) => {
    const rec = pending.get(res.request());
    if (rec) rec.status = res.status();
  });
  const sizes = [];
  function end(r, failed) {
    const rec = pending.get(r);
    if (!rec) return;
    pending.delete(r);
    const { start, ...fields } = rec;
    const row = { ...fields, ms: performance.now() - start, failed };
    requests.push(row);
    if (!failed) sizes.push(r.sizes().then((s) => (row.response_body_bytes = s.responseBodySize)));
  }
  page.on("requestfinished", (r) => end(r, false));
  page.on("requestfailed", (r) => end(r, true));
  async function measure(name, fn) {
    journey = name;
    const start = performance.now();
    try {
      await fn();
    } catch (error) {
      // Diagnose the real UI state, not secrets, form values, tokens or response bodies.
      const shell = await page.evaluate(() => ({
        path: location.pathname,
        viewport: [innerWidth, innerHeight],
        headings: [...document.querySelectorAll("h1")].map((el) => el.textContent),
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map((el) =>
          el.getAttribute("aria-label"),
        ),
        navVisible: [...document.querySelectorAll("aside")].some(
          (el) => el.getBoundingClientRect().width > 0,
        ),
      }));
      console.error(JSON.stringify({ journey, shell, recent: requests.slice(-8) }));
      throw error;
    }
    readings[name] = performance.now() - start;
  }
  checkpoint("ready");
  const input = createInterface({ input: process.stdin });
  const messages = input[Symbol.asyncIterator]();
  const { value } = await messages.next();
  const launch = JSON.parse(value);
  origin = launch.origin;
  const taskInput = main.getByRole("textbox", { name: "Task", exact: true });
  await measure("today", async () => {
    await page.goto(`${origin}/today#access_token=${launch.token}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(main.getByRole("button", { name: /^Complete task:/ }).first()).toBeVisible();
    await taskInput.focus();
    await expect(taskInput).toBeFocused();
  });
  checkpoint("usable");
  // Startup includes lazy activation; subsequent interaction timings start
  // only after the host confirms the seeded plugin's contributions are active.
  assert.equal((await messages.next()).value, "continue");
  input.close();
  const initialRows = await main
    .getByRole("button", { name: /^Complete task:/ })
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
  await measure("capture", async () => {
    await taskInput.fill("Confirm benchmark handoff");
    await taskInput.press("Enter");
    await expect(page.getByText("Task added", { exact: true })).toBeVisible();
  });
  await measure("search", async () => {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("combobox", { name: "Search tasks" }).fill("Confirm benchmark handoff");
    await expect(page.getByRole("option", { name: /Confirm benchmark handoff/ })).toBeVisible();
  });
  await page.keyboard.press("Escape");
  await measure("upcoming", async () => {
    await link("Upcoming").click();
    await expect(main.getByRole("button", { name: /^Complete task:/ }).first()).toBeVisible();
    await expect(main.getByRole("heading", { name: "Upcoming", exact: true })).toBeVisible();
  });
  await measure("project", async () => {
    await link("Initiative 000").click();
    await expect(main.getByRole("heading", { name: "Initiative 000", exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: /^Complete task:/ }).first()).toBeVisible();
  });
  const source = main
    .getByRole("region", { name: "Planned board column" })
    .getByRole("button", { name: /^Move task / })
    .first();
  const destination = main.getByRole("region", { name: "In progress board column" });
  await measure("board", async () => {
    await link("Launch board").click();
    await expect(source).toBeVisible();
    await expect(destination).toBeVisible();
  });
  const moved = await source.getAttribute("aria-label");
  // A successful move may append beyond the first visible page. Measure the
  // browser receiving the committed move, not whether its new rank fits that page.
  let move;
  await measure("board_drag_to_receipt", async () => {
    [move] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          /\/tasks\/[\da-f-]+\/move$/.test(new URL(r.url()).pathname),
      ),
      source.dragTo(destination.getByRole("article").first()),
    ]);
    assert(move.ok());
    await move.finished();
  });
  const headers = { Authorization: `Bearer ${launch.token}` };
  const taskPath = new URL(move.url()).pathname.replace(/\/move$/, "");
  const [taskResponse, catalogResponse] = await Promise.all([
    context.request.get(origin + taskPath, { headers }),
    context.request.get(`${origin}/api/v1/catalog`, { headers }),
  ]);
  assert(taskResponse.ok() && catalogResponse.ok());
  const task = await taskResponse.json();
  const catalog = await catalogResponse.json();
  assert.equal(`Move task ${task.title}`, moved);
  assert(catalog.sections.some((s) => s.id === task.section_id && s.name === "In progress"));
  await measure("back_to_today", async () => {
    await link("Today").click();
    await expect(taskInput).toBeVisible();
    await expect(main.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  });
  const completions = [];
  await measure("complete_50", async () => {
    for (let i = 0; i < 50; i++) {
      const control = main.getByRole("button", { name: /^Complete task: .* · work / }).first();
      const label = await control.getAttribute("aria-label");
      assert(label);
      const start = performance.now();
      await control.click();
      await expect(main.getByRole("button", { name: label, exact: true })).toHaveCount(0);
      completions.push(performance.now() - start);
    }
  });
  await Promise.all(sizes);
  const open = [...pending.values()].map(({ start, ...row }) => row);
  writeFileSync(
    process.env.JUNBAN_BENCH_RECEIPT,
    JSON.stringify({
      engine,
      version: browser.version(),
      readings,
      completions,
      requests,
      open,
      identity: initialRows,
    }),
  );
} finally {
  await browser.close();
}
