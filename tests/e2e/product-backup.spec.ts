import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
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

      await chooseFile(page, "Restore a backup…", backup);
      expect(restoreRequests).toEqual([]);
      const response = page.waitForResponse((reply) => {
        return new URL(reply.url()).pathname === "/api/v1/backup/restore";
      });
      await dialog.getByRole("button", { name: "Replace tasks and settings" }).click();
      expect(await (await response).json()).toEqual({ restart_required: true });
      await expect(page.getByText("Restore complete. Restart Junban to continue.")).toBeVisible();
      expect(restoreRequests).toEqual(["/api/v1/backup/restore"]);
      expect((await api(target, `/tasks/${original}`)).status).toBe(503);
      expect(await (await api(target, "/recovery/status")).json()).toEqual({
        mode: "normal",
        restart_required: true,
      });

      await target.restart();
      expect((await sync(target)).event_epoch).not.toBe(before.event_epoch);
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
