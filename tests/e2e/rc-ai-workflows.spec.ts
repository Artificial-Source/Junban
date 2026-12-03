import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startServer, appUrlWithToken } from "./fixtures";

test("offline extraction cancels without writes and creates only the reviewed task", async ({
  page,
  request,
}) => {
  const owner = await startServer({ seed: false });
  try {
    const headers = { Authorization: `Bearer ${owner.token}`, Origin: owner.baseUrl };
    const project = await request.post(`${owner.baseUrl}/api/v1/projects`, {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { name: "Exhibition", color: "#004488" },
    });
    expect(project.status()).toBe(201);
    const projectId = (await project.json()).event.snapshot.project.id;
    const providerCalls: string[] = [];
    page.on("request", (req) => {
      if (new URL(req.url()).pathname.startsWith("/api/v1/ai/")) providerCalls.push(req.url());
    });
    await page.goto(appUrlWithToken(owner.baseUrl, owner.token, "/inbox"));
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Extract tasks from text" });
    async function review() {
      await page.keyboard.press("Control+Shift+P");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByRole("combobox").fill("Extract tasks from text");
      await palette.getByRole("option", { name: /Extract tasks from text/i }).click();
      await dialog
        .getByLabel("Meeting notes or other text")
        .fill("Exhibit meeting\n- Send urgent invitation\nCall the designer\nWho has the drafts?");
      await dialog.getByRole("button", { name: "Preview tasks" }).click();
      await expect(dialog.getByRole("checkbox")).toHaveCount(2);
    }
    const tasks = async () => {
      const response = await request.get(`${owner.baseUrl}/api/v1/tasks`, { headers });
      expect(response.ok()).toBe(true);
      return (await response.json()).tasks;
    };
    await review();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await tasks()).toEqual([]);
    await review();
    await dialog.getByRole("checkbox", { name: "Select Call the designer" }).uncheck();
    await dialog
      .getByRole("combobox", { name: "Project", exact: true })
      .selectOption({ label: "Exhibition" });
    await dialog.getByLabel("Title", { exact: true }).first().fill("Send final invitation");
    await dialog.getByLabel("Due date").first().fill("2027-06-10");
    await dialog.getByLabel("Description").first().fill("Reviewed invitation list");
    await dialog.getByRole("button", { name: "Create 1 selected" }).click();
    await expect(dialog).toBeHidden();
    expect(await tasks()).toEqual([
      expect.objectContaining({
        title: "Send final invitation",
        project_id: projectId,
        priority: 1,
        due_date: "2027-06-10",
        description: "Reviewed invitation list",
      }),
    ]);
    expect(providerCalls).toEqual([]);
  } finally {
    await owner.cleanup();
  }
});
