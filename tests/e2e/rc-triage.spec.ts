import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

async function create(resource: string, data: Record<string, unknown>) {
  const response = await fetch(`${server.baseUrl}/api/v1/${resource}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(data),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json()).event.primary.id as string;
}

test("dragging the Move grip transfers the intended card and keeps keyboard Move available", async ({ page }) => {
  const project = await create("projects", { name: "Repairs", view: "board", color: "#2563eb" });
  await create("sections", { project_id: project, name: "Ready" });
  const id = await create("tasks", { project_id: project, title: "Mend the gate" });
  await create("tasks", { project_id: project, title: "Oil the latch" });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, `/projects/${project}`));
  const grip = page.getByRole("button", { name: "Move task Mend the gate" });
  const target = page.getByLabel("Ready board column");
  await grip.focus();
  const payload = await page.evaluateHandle(() => {
    const observed: { id?: string; effect?: string } = {};
    document.addEventListener("dragstart", event => {
      observed.id = event.dataTransfer?.getData("text/junban-task-id");
      observed.effect = event.dataTransfer?.effectAllowed;
    }, { once: true });
    return observed;
  });
  await grip.dragTo(target);
  expect(await payload.jsonValue()).toEqual({ id, effect: "move" });
  await expect(target.getByText("Mend the gate")).toBeVisible();
  await page.reload();
  await expect(target.getByText("Mend the gate")).toBeVisible();
  const source = page.getByLabel("No Section board column");
  await expect(source.getByText("Oil the latch")).toBeVisible();
  await grip.press("Enter");
  await page.getByRole("menuitem", { name: "No Section" }).press("Enter");
  await expect(source.getByText("Mend the gate")).toBeVisible();
});
