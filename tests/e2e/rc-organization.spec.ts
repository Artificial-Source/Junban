import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

async function create(
  resource: "projects" | "tasks" | "tags" | "sections",
  data: Record<string, unknown>,
) {
  const response = await fetch(server.baseUrl + "/api/v1/" + resource, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + server.token,
      Origin: server.baseUrl,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(data),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  const receipt = await response.json();
  return receipt.event.snapshot[resource.slice(0, -1)].id as string;
}

test("saved filter edits and deletion follow its open deep link in another tab", async ({
  page,
  context,
}) => {
  await create("tasks", { title: "Draft itinerary", priority: 1 });
  await create("tasks", { title: "Check platform", priority: 2 });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/filters"));
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Filter query" }).fill("p:1");
  await main.getByRole("button", { name: "Save", exact: true }).click();
  await main.getByRole("textbox", { name: "Filter name" }).fill("First pass");
  await main.getByRole("button", { name: "Save", exact: true }).last().click();
  const sidebarLink = page.getByRole("link", { name: "First pass", exact: true });
  await expect(sidebarLink).toBeVisible();
  const deepLink = (await sidebarLink.getAttribute("href"))!;
  const other = await context.newPage();
  await other.goto(appUrlWithToken(server.baseUrl, server.token, deepLink));
  await expect(other.getByText("Draft itinerary", { exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Edit filter First pass" }).click();
  const editor = main.getByRole("form", { name: "Edit saved filter" });
  await editor.getByLabel("Filter name").fill("Second pass");
  await editor.getByLabel("Filter query").fill("p:2");
  await editor.getByRole("button", { name: "Save changes" }).click();
  await expect(other.getByRole("heading", { name: "Second pass" })).toBeVisible();
  await expect(other.getByText("Check platform", { exact: true })).toBeVisible();
  await expect(other.getByText("Draft itinerary", { exact: true })).toHaveCount(0);
  await main.getByRole("button", { name: "Delete filter Second pass" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete filter", exact: true })
    .click();
  await expect(other.getByRole("heading", { name: "Filter not found" })).toBeVisible();
  await other.reload();
  await expect(other.getByRole("heading", { name: "Filter not found" })).toBeVisible();
});

test("opening a label by keyboard or pointer uses its ID, not its query-like name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await create("tags", { name: "Train #work p:2", color: "#237282" });
  await create("tasks", { title: "Pack railcard", tag_ids: [id] });
  await create("tasks", { title: "File expenses", priority: 2 });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/filters"));
  const main = page.getByRole("main");
  const row = main.getByRole("button", { name: "Open label Train #work p:2", exact: true });
  for (const method of ["keyboard", "pointer"]) {
    if (method === "keyboard") await row.press("Enter");
    else await row.click();
    await expect(main.getByRole("heading", { name: "Train #work p:2" })).toBeVisible();
    await expect(main.getByText("Pack railcard", { exact: true })).toBeVisible();
    await expect(main.getByText("File expenses", { exact: true })).toHaveCount(0);
    await main.getByRole("button", { name: "Filters & Labels" }).click();
  }
});

test("project hierarchy, icon, color and archive survive reopening without removing tasks", async ({
  page,
}) => {
  const parent = await create("projects", { name: "Railway", color: "#305581" });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Platform");
  await dialog.getByLabel("Icon", { exact: true }).fill("🚉");
  await dialog.getByLabel("Custom color").fill("#328577");
  await dialog.getByLabel("Parent project").selectOption(parent);
  await dialog.getByLabel("Add to favorites").check();
  await dialog.getByRole("button", { name: "Create Project" }).click();
  const favorite = page
    .getByRole("region", { name: "Favorite projects" })
    .getByRole("link", { name: "Platform" });
  await expect(favorite).toBeVisible();
  await favorite.click();
  const entry = page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
  await entry.fill("Check departures");
  await entry.press("Enter");
  await expect(page.getByText("Check departures", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Edit project Platform" }).click();
  await expect(dialog.getByLabel("Icon", { exact: true })).toHaveValue("🚉");
  await expect(dialog.getByLabel("Custom color")).toHaveValue("#328577");
  await expect(dialog.getByLabel("Parent project")).toHaveValue(parent);
  await dialog.getByLabel("Parent project").selectOption("");
  await dialog.getByLabel("Archive project").check();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(favorite).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Check departures", { exact: true })).toBeVisible();
  await page.getByText("Archived projects", { exact: true }).click();
  await page.getByRole("button", { name: "Edit archived project Platform" }).click();
  await expect(dialog.getByLabel("Parent project")).toHaveValue("");
  await expect(dialog.getByLabel("Archive project")).toBeChecked();
  await dialog.getByLabel("Archive project").uncheck();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(favorite).toBeVisible();
});

test("section rename and order persist and deletion keeps the assigned task", async ({ page }) => {
  const id = await create("projects", { name: "Timetable", color: "#385261" });
  await create("sections", { name: "Departures", project_id: id, sort_order: 0 });
  const section = await create("sections", { name: "Arrivals", project_id: id, sort_order: 1 });
  await create("tasks", { title: "Check station clock", project_id: id, section_id: section });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/projects/" + id));
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Rename section Arrivals" }).click();
  await main.getByLabel("Section name").fill("Connections");
  await main.getByRole("button", { name: "Save", exact: true }).click();
  await main.getByRole("button", { name: "Move Connections to top" }).click();
  await expect(main.getByRole("button", { name: "Move Connections to top" })).toBeDisabled();
  await page.reload();
  await expect(
    main.locator("button[aria-expanded]").filter({ hasText: /Connections|Departures/ }),
  ).toHaveText(["Connections", "Departures"]);
  await main.getByRole("button", { name: "Delete section Connections" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete section", exact: true })
    .click();
  await expect(main.getByRole("button", { name: "Connections", exact: true })).toHaveCount(0);
  await expect(main.getByText("Check station clock", { exact: true })).toBeVisible();
});

test("pinned views survive reload and project progress follows another client's completion", async ({
  page,
  context,
}) => {
  const project_id = await create("projects", { name: "Signals", color: "#246373" });
  await create("tasks", { title: "Read timetable", project_id });
  await create("tasks", { title: "Check route", project_id });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  await page.getByRole("button", { name: "Pin Upcoming", exact: true }).click();
  const pins = page.getByRole("region", { name: "Favorite views" });
  await expect(pins.getByRole("link", { name: "Upcoming" })).toBeVisible();
  await page.reload();
  await expect(pins.getByRole("link", { name: "Upcoming" })).toBeVisible();
  const progress = page.getByRole("progressbar", { name: "Signals progress" });
  await expect(progress).toHaveAttribute("aria-valuetext", "0 of 2 completed");
  const other = await context.newPage();
  await other.goto(appUrlWithToken(server.baseUrl, server.token, "/projects/" + project_id));
  await other.getByRole("button", { name: "Complete task: Check route", exact: true }).click();
  await expect(progress).toHaveAttribute("aria-valuetext", "1 of 2 completed");
  await pins.getByRole("button", { name: "Unpin Upcoming", exact: true }).click();
  await expect(pins).toHaveCount(0);
});

test("turning off sections and board keeps section tasks accessible and restores their grouping", async ({
  page,
}) => {
  const project_id = await create("projects", {
    name: "Line diagrams",
    color: "#456789",
    view: "board",
  });
  const section_id = await create("sections", { name: "Eastbound", project_id });
  await create("tasks", { title: "Redraw junction", project_id, section_id });
  const patch = async (workflow: { sections_enabled?: boolean; board_enabled?: boolean }) => {
    const result = await page.request.patch(server.baseUrl + "/api/v1/settings", {
      headers: {
        Authorization: "Bearer " + server.token,
        Origin: server.baseUrl,
        "Idempotency-Key": randomUUID(),
      },
      data: { workflow },
    });
    expect(result.ok(), await result.text()).toBe(true);
  };
  await patch({ sections_enabled: false });
  await page.goto(
    appUrlWithToken(server.baseUrl, server.token, "/projects/" + project_id + "/board"),
  );
  const main = page.getByRole("main");
  await expect(
    main
      .getByRole("region", { name: "Tasks board column" })
      .getByRole("button", { name: "Open task: Redraw junction" }),
  ).toBeVisible();
  await expect(main.getByRole("button", { name: "Add section" })).toHaveCount(0);
  await patch({ board_enabled: false });
  await expect(main.getByText("Redraw junction", { exact: true })).toBeVisible();
  await expect(main.getByRole("region", { name: "Line diagrams board" })).toHaveCount(0);
  await patch({ sections_enabled: true, board_enabled: true });
  await expect(
    main
      .getByRole("region", { name: "Eastbound board column" })
      .getByRole("button", { name: "Open task: Redraw junction" }),
  ).toBeVisible();
});
