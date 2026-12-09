import { expect, test, type Page } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

// The signed independent-author journeys (starter panel review, weekly Rust/TypeScript guests)
// needed artifacts signed by outside authors that are not in the repository, so they never ran
// in CI. Install confirmation is covered by the server test
// `local_package_install_refuses_any_difference_from_the_inspected_authority`; publisher trust
// and Restricted Mode by the storage plugin tests.

const PLUGINS = "/plugins";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => server?.cleanup());

async function api<T>(path: string): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/v1${path}`, {
    headers: { Authorization: `Bearer ${server.token}`, Origin: server.baseUrl },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status, `GET ${path}`).toBe(200);
  return response.json() as Promise<T>;
}

async function openExtensions(page: Page) {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/plugins"));
  await expect(page.getByRole("button", { name: "Browse Community Plugins" })).toBeVisible();
}

test("Extensions offers the author guide after Browse on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openExtensions(page);
  const browse = page.getByRole("button", { name: "Browse Community Plugins" });
  const guide = page.getByRole("link", { name: "Make a plugin with AI" });
  await expect(guide).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/Artificial-Source\/Junban\/blob\/[0-9a-f]{40}\/docs\/plugin-authoring-for-ai\.md$/,
  );
  await browse.focus();
  await page.keyboard.press("Tab");
  await expect(guide).toBeFocused();
  const browseBox = await browse.boundingBox();
  const guideBox = await guide.boundingBox();
  expect(guideBox!.y).toBeGreaterThanOrEqual(browseBox!.y + browseBox!.height);
  expect(guideBox!.height).toBeGreaterThanOrEqual(44);
  expect(await api(`${PLUGINS}/community-policy`)).toMatchObject({ enabled: false });
});
