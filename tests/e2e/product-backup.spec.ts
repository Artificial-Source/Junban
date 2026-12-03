import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { TaskListResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

async function addTask(server: ServerContext, title: string) {
  const response = await fetch(`${server.baseUrl}/api/v1/tasks`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({ title }),
  });
  expect(response.status).toBe(201);
  const data = await response.json();
  return data.event.snapshot.task.id as string;
}

async function api(server: ServerContext, path: string) {
  return fetch(`${server.baseUrl}/api/v1${path}`, {
    headers: { Authorization: `Bearer ${server.token}` },
  });
}

async function sync(server: ServerContext): Promise<{ event_epoch: string; revision: number }> {
  const response = await api(server, "/sync-state");
  expect(response.status).toBe(200);
  return response.json();
}

type BackupFile = { name: string; mimeType: string; buffer: Buffer };

async function downloadBackup(page: Page, server: ServerContext): Promise<BackupFile> {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/data"));
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Create backup" }).click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const name = download.suggestedFilename();
  expect(name).toMatch(/\.junban-backup$/);
  await expect(
    page.getByText(`Download started: ${name}. Find it in your browser’s downloads.`),
  ).toBeVisible();
  return {
    name,
    mimeType: "application/octet-stream",
    buffer: await readFile(await download.path()),
  };
}

async function chooseFile(page: Page, label: string, backup: BackupFile) {
  const file = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: label, exact: true }).press("Enter");
  await (await file).setFiles(backup);
}

async function previewPackingList(page: Page) {
  const section = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Import", exact: true }),
  });
  await section.getByLabel("Format").selectOption("markdown");
  await section.getByLabel("File").setInputFiles({
    name: "packing.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("- [ ] Pack spare batteries\n"),
  });
  await section.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(section.getByText("1 task ready")).toBeVisible();
  return section;
}

test("checks a real download on mobile without changing live tasks or requiring a restart", async ({
  page,
}) => {
  const server = await startServer({ seed: false });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await addTask(server, "Included in download");
    const backup = await downloadBackup(page, server);
    const sentinel = await addTask(server, "Still here after checking");
    const before = await sync(server);
    const sentinelBefore = await (await api(server, `/tasks/${sentinel}`)).json();

    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.startsWith("/api/v1/backup/")) requests.push(path);
    });
    const validation = page.waitForResponse((response) => {
      return new URL(response.url()).pathname === "/api/v1/backup/validate";
    });
    await chooseFile(page, "Check a backup…", backup);
    const checked = await validation;
    expect(checked.status()).toBe(204);
    expect(checked.request().headers()["content-type"]).toBe("application/octet-stream");
    await expect(
      page.getByText(`Backup checked. You can restore from “${backup.name}”`),
    ).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(await sync(server)).toEqual(before);
    expect(await (await api(server, `/tasks/${sentinel}`)).json()).toEqual(sentinelBefore);
    expect(await (await api(server, "/recovery/status")).json()).toEqual({
      mode: "normal",
      restart_required: false,
    });
    expect(requests).toEqual(["/api/v1/backup/validate"]);
  } finally {
    await server.cleanup();
  }
});

test("reopening Data replays a lost import reply without adding the tasks twice", async ({
  page,
}) => {
  const server = await startServer({ seed: false });
  try {
    const keys: string[] = [];
    // The stream opens before dispatch, but carries no commit event to confirm the lost reply.
    await page.route("**/api/v1/events?*", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: ": connected\n\n" }),
    );
    await page.route("**/api/v1/imports/apply", async (route) => {
      keys.push(route.request().headers()["idempotency-key"]);
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (keys.length === 1) return route.abort("failed");
      await route.fulfill({ response });
    });
    const checkpoint = page.waitForResponse("**/api/v1/events?*");
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/data"));
    await checkpoint;
    const section = await previewPackingList(page);
    await section.getByRole("button", { name: "Apply import" }).click();
    await expect(section.getByText(/check your list before applying again/i)).toBeVisible();

    const tabs = page.getByRole("navigation", { name: "Settings tabs" });
    await tabs.getByRole("button", { name: "Appearance" }).click();
    await tabs.getByRole("button", { name: "Data", exact: true }).click();
    await expect(section.getByText("Selected: packing.md")).toBeVisible();
    await section.getByRole("button", { name: "Retry same import" }).click();
    await expect(section.getByText("Imported 1 task.")).toBeVisible();
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    const { tasks }: TaskListResponse = await (await api(server, "/tasks")).json();
    expect(tasks.map(({ title }) => title)).toEqual(["Pack spare batteries"]);
  } finally {
    await server.cleanup();
  }
});

test("cancels without uploading, then restores into a different disposable profile only after consent", async ({
  page,
}) => {
  const source = await startServer({ seed: false });
  try {
    const original = await addTask(source, "From the backup source");
    const backup = await downloadBackup(page, source);
    const target = await startServer({ seed: false });
    try {
      expect(target.dataDir).not.toBe(source.dataDir);
      const sentinel = await addTask(target, "Only in the restore target");
      const before = await sync(target);
      await page.goto(appUrlWithToken(target.baseUrl, target.token, "/settings/data"));
      const restore = page.getByRole("button", { name: "Restore a backup…", exact: true });
      const dialog = page.getByRole("alertdialog");
      const restoreRequests: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST" && path.startsWith("/api/v1/backup/")) {
          restoreRequests.push(path);
        }
      });
      await chooseFile(page, "Restore a backup…", backup);
      await expect(dialog).toContainText(backup.name);
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(restore).toBeFocused();
      expect(restoreRequests).toEqual([]);
      expect(await sync(target)).toEqual(before);
      expect((await api(target, `/tasks/${sentinel}`)).status).toBe(200);
      expect((await api(target, `/tasks/${original}`)).status).toBe(404);

      const observer = await page.context().newPage();
      const connected = observer.waitForRequest("**/api/v1/events?*");
      await observer.goto(appUrlWithToken(target.baseUrl, target.token, "/settings/data"));
      await connected;
      const oldPreview = await previewPackingList(observer);

      await chooseFile(page, "Restore a backup…", backup);
      expect(restoreRequests).toEqual([]);
      const response = page.waitForResponse((reply) => {
        return new URL(reply.url()).pathname === "/api/v1/backup/restore";
      });
      await dialog.getByRole("button", { name: "Replace tasks and settings" }).click();
      expect(await (await response).json()).toEqual({ restart_required: true });
      await expect(page.getByText("Restore complete. Restart Junban to continue.")).toBeVisible();
      const tabs = page.getByRole("navigation", { name: "Settings tabs" });
      await tabs.getByRole("button", { name: "Appearance" }).click();
      await tabs.getByRole("button", { name: "Data", exact: true }).click();
      await expect(page.getByText("Restore complete. Restart Junban to continue.")).toBeVisible();
      await expect(
        page.getByText(/Stop and start Junban on the computer running it/),
      ).toBeVisible();
      await expect(restore).toBeDisabled();
      await expect(page.getByRole("button", { name: "Create backup" })).toBeDisabled();
      expect(restoreRequests).toEqual(["/api/v1/backup/restore"]);
      expect((await api(target, `/tasks/${original}`)).status).toBe(503);
      expect(await (await api(target, "/recovery/status")).json()).toEqual({
        mode: "normal",
        restart_required: true,
      });

      await target.restart();
      expect((await sync(target)).event_epoch).not.toBe(before.event_epoch);
      await expect(
        observer.getByText("Your data was restored; unsaved changes were cleared.", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(oldPreview.getByText("Selected: packing.md")).toHaveCount(0);
      await expect(oldPreview.getByText("1 task ready")).toHaveCount(0);
      await expect(oldPreview.getByRole("button", { name: "Apply import" })).toBeDisabled();
      await observer.close();
      expect((await api(target, `/tasks/${original}`)).status).toBe(200);
      expect((await api(target, `/tasks/${sentinel}`)).status).toBe(404);
      await page.goto(appUrlWithToken(target.baseUrl, target.token, "/inbox"));
      await expect(page.getByText("From the backup source", { exact: true })).toBeVisible();
      await expect(page.getByText("Only in the restore target", { exact: true })).toHaveCount(0);
      expect((await api(source, `/tasks/${original}`)).status).toBe(200);
    } finally {
      await target.cleanup();
    }
  } finally {
    await source.cleanup();
  }
});
