/**
 * Phase 6 immutable visual suite.
 * Compares rewrite rendering against legacy-captured PNGs (byte-identical snapshots).
 * Never regenerates authority images; fix failures in production or fixture presentation.
 */
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";
import {
  readVisualManifest,
  SCREENSHOT_OPTS,
  stageVisualSnapshots,
  type VisualScene,
} from "./immutable-visual-snapshots";

const AUTHORITY_DIR = join(
  process.cwd(),
  "docs/rust-rewrite/evidence/phase-6-legacy-visual-baseline",
);
const manifest = readVisualManifest(AUTHORITY_DIR, 16);

let server: ServerContext;

test.beforeAll(async () => {
  stageVisualSnapshots(test.info(), AUTHORITY_DIR, manifest);

  server = await startServer({ artifact: "qa", seed: false });
});

test.afterAll(async () => {
  await server?.cleanup();
});

async function openScene(page: Page, scene: VisualScene) {
  await page.setViewportSize({
    width: scene.viewport.width,
    height: scene.viewport.height,
  });
  await page.clock.setFixedTime(new Date(manifest.environment.clock));
  await page.addInitScript(() => {
    window.matchMedia = (query: string) => ({
      matches:
        query === "(prefers-reduced-motion: reduce)" ||
        (query === "(max-width: 767px)" && window.innerWidth <= 767),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  });
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (
      url.startsWith(server.baseUrl) ||
      url.startsWith("data:") ||
      url.startsWith("blob:") ||
      url.startsWith("http://127.0.0.1") ||
      url.startsWith("http://localhost")
    ) {
      await route.continue();
      return;
    }
    await route.abort();
  });

  const path = `/?visual-fixture=phase-6&scene=${encodeURIComponent(scene.id)}`;
  await page.goto(appUrlWithToken(server.baseUrl, server.token, path), {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByTestId("phase6-scene-root")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => page.locator("html").getAttribute("data-phase6-ready"), {
      timeout: 30_000,
    })
    .toBe("1");
  await page.evaluate(() => document.fonts.ready);
  // Match the capture suite's justified font/render settle only.
  await page.waitForTimeout(400);
}

for (const scene of manifest.scenes) {
  test(`visual phase-6: ${scene.id}`, async ({ page }) => {
    await openScene(page, scene);
    const root = page.getByTestId("phase6-scene-root");
    await expect(root).toHaveScreenshot(`${scene.id}.png`, {
      ...SCREENSHOT_OPTS,
      animations: "disabled",
    });
  });
}
