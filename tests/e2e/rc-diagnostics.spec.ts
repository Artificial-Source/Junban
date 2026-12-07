import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeAll(async () => {
  server = await startServer({ seed: true });
});
test.afterAll(async () => {
  await server?.cleanup();
});

test("copies the support report when the startup catalog fails", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.baseUrl });
  await page.route(`${server.baseUrl}/api/v1/catalog`, (route) => route.abort());
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/diagnostics"));

  await page.getByRole("button", { name: "Copy report", exact: true }).click({ timeout: 5000 });
  await expect(page.getByText("Support report copied.", { exact: true })).toBeVisible();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("Junban support report");
  expect(report).toMatch(/Tasks: 5\nInstalled plugins: \d+/);
});

test("copies a private support report manually and clears retained errors across reloads", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) },
    });
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/diagnostics"));
  const copy = page.getByRole("button", { name: "Copy report", exact: true });
  await expect(copy).toBeEnabled();
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      (/^https?:$/.test(url.protocol) && url.origin !== server.baseUrl) ||
      /Junban support report|script_error|private-secret/.test(
        `${url.href} ${request.postData() ?? ""}`,
      )
    ) {
      requests.push(request.method());
    }
  });
  await page.evaluate(() => {
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Bearer private-token · Review accessibility audit findings",
        filename: "https://private.test/home/private-file?key=private-secret",
      }),
    );
  });
  await expect(page.getByText("script_error", { exact: true })).toBeVisible();
  await page.reload();
  await copy.click();
  const field = page.getByRole("textbox", { name: "Support report" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(/Tasks: 5\nInstalled plugins: \d+/);
  const report = await field.inputValue();
  expect(report).toContain("Runtime: Web browser");
  expect(report).toContain("script_error");
  expect(report).toContain("server_state_created");
  expect(report).not.toContain(server.token);
  expect(report).not.toMatch(
    /private-|private\.test|Review accessibility audit findings|https?:\/\//,
  );
  expect(requests).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Back to settings" })).toBeVisible();
  await expect(field).toHaveValue(report);
  await page.getByText("Open source credits", { exact: true }).click();
  await expect(page.getByRole("link", { name: "SQLite", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Third-party licenses" })).toHaveAttribute(
    "href",
    "/licenses/THIRD-PARTY.txt",
  );
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(field).toHaveValue(report);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Clear diagnostics", exact: true }).click();
  await expect(field).toHaveCount(0);
  await expect(page.getByText("diagnostics_cleared", { exact: true })).toBeVisible();
  await page.reload();
  await copy.click();
  await expect(field).toHaveValue(/Frontend errors \(this tab\)\nNone recorded/);
  await expect(field).toHaveValue(/diagnostics_cleared/);
  expect(await field.inputValue()).not.toMatch(/script_error|server_state_created/);
});

test("the native link gesture opens only the exact local notices document", async ({ page }) => {
  const path = "/licenses/THIRD-PARTY.txt";
  const gestures = readFileSync("src-tauri/src/shell/gestures.js", "utf8")
    .replace("__ORIGIN__", JSON.stringify(server.baseUrl))
    .replace("__PROOF__", '"test"');
  const opened: string[] = [];
  await page.exposeFunction(
    "recordLink",
    (command: string, args: { action: string; link: string }) => {
      if (command === "desktop_trusted_gesture" && args.action === "link") opened.push(args.link);
    },
  );
  await page.addInitScript({
    content: `window.__TAURI_INTERNALS__ = {invoke: (...args) => window.recordLink(...args)};\n${gestures}`,
  });
  await page.route(`${server.baseUrl}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: [
        path + "?token=private",
        path + "#fragment",
        path + ".bak",
        server.baseUrl.replace("://", "://user:pass@") + path,
        "/api/v1/catalog",
        path,
      ]
        .map((href, index) => `<a href="${href}">${index}</a>`)
        .join(" "),
    }),
  );
  await page.goto(server.baseUrl);
  // Prevent normal navigation for the negative cases; the native handler runs in capture.
  await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault()));
  for (const link of await page.getByRole("link").all()) await link.click();
  await expect.poll(() => opened).toEqual([`${server.baseUrl}${path}`]);
  const response = await page.request.get(`${server.baseUrl}${path}`);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/plain");
  expect(await response.text()).toContain("Junban third-party attribution");
});
