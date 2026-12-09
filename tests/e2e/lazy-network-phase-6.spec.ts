/**
 * Phase 6 release-browser lazy chunk / network assertion.
 *
 * Ordinary boot must not *fetch* AI, voice, local-model, or model-origin
 * resources. AI/Voice surface chunks appear only after opening those surfaces.
 * Engine/model origins appear only after explicit local-model consent (not exercised
 * here — see opt-in acceptance-phase-6-local-voice).
 *
 * Safe for ordinary CI: no model downloads.
 *
 * Note: the main index may contain string references to lazy chunk filenames
 * (Vite import map). That is not a fetch. This suite asserts request URLs and
 * model origins, not the absence of lazy-name strings inside index.js.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page, type Request } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

const MODEL_HOST_RE = /(^|\.)huggingface\.co$|(^|\.)hf\.co$/i;

/** Path/filename markers that must not be fetched on ordinary boot. */
const BOOT_FORBIDDEN_FETCH_RE =
  /LocalVoiceAcceptanceRoot|runLocalVoiceAcceptance|Phase6VisualRoot|AIChatRoute|AiTab-|VoiceTab-|load-whisper|load-kokoro|load-vad|local-adapters|transformers\.web|\/kokoro-|cmudict-en-us|ort\.bundle|vad\.worklet|voices_static/i;

/** Engine runtime markers that must not appear in scripts that *were* fetched on boot. */
const BOOT_SCRIPT_FORBIDDEN = [
  "whisper-tiny.en",
  "Kokoro-82M",
  "silero_vad",
  "@huggingface/transformers",
  "@ricky0123/vad-web",
  "onnxruntime-node",
  "junban-whisper",
  "junban-kokoro",
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function isModelOrigin(url: string): boolean {
  return MODEL_HOST_RE.test(hostOf(url));
}

function assetName(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

async function readSameOriginScriptTexts(
  page: Page,
  origin: string,
  requests: string[],
): Promise<Array<{ url: string; text: string }>> {
  const scriptUrls = [
    ...new Set(
      requests.filter(
        (url) =>
          url.startsWith(origin) &&
          (url.endsWith(".js") || url.includes("/assets/") || url.includes(".mjs")),
      ),
    ),
  ];
  const out: Array<{ url: string; text: string }> = [];
  for (const url of scriptUrls) {
    try {
      const response = await page.request.get(url);
      if (!response.ok()) continue;
      const text = await response.text();
      if (text.includes("\0") || text.length > 8_000_000) continue;
      out.push({ url, text });
    } catch {
      // ignore
    }
  }
  return out;
}

function collectRequests(page: Page) {
  const requests: Array<{ url: string; resourceType: string }> = [];
  const open = new Set<Request>();
  const onRequest = (req: Request) => {
    requests.push({ url: req.url(), resourceType: req.resourceType() });
    // Live event streams stay open for the whole session.
    if (!assetName(req.url()).endsWith("/events")) open.add(req);
  };
  const onDone = (req: Request) => open.delete(req);
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  return {
    requests,
    /** Wait until the page is idle and every request it started, except the streams, ended. */
    settled: async () => {
      await expect
        .poll(async () => {
          await page.evaluate(() => new Promise((resolve) => requestIdleCallback(resolve)));
          return open.size;
        })
        .toBe(0);
    },
    stop: () => {
      page.off("request", onRequest);
      page.off("requestfinished", onDone);
      page.off("requestfailed", onDone);
    },
    urls: () => requests.map((r) => r.url),
  };
}

async function expectNoQaUi(page: Page) {
  await expect(
    page.getByTestId(/^(?:phase[67]-scene-root|local-voice-acceptance-root)$/),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => ({
      runner: "__junbanLocalVoiceAcceptanceRun" in window,
      result: "__junbanLocalVoiceAcceptanceResult" in window,
      input: "__junbanLocalVoiceAcceptanceInput" in window,
      flag: document.documentElement.dataset.localVoiceAcceptance,
    })),
  ).toEqual({ runner: false, result: false, input: false, flag: undefined });
}

test.describe("Production artifact", () => {
  let server: ServerContext;

  test.beforeAll(async () => {
    server = await startServer({ artifact: "production", seed: false });
  });

  test.afterAll(async () => {
    await server?.cleanup();
  });

  test("ordinary / initial load fetches no AI/voice/local-model chunks or model origins", async ({
    page,
  }) => {
    const origin = server.baseUrl;
    const probe = collectRequests(page);

    await page.goto(appUrlWithToken(origin, server.token, "/today"), { waitUntil: "load" });
    await page.waitForSelector("h1", { timeout: 30_000 });
    await probe.settled();
    probe.stop();

    const modelHits = probe.urls().filter((url) => isModelOrigin(url));
    expect(modelHits, `model origins on boot: ${modelHits.join(", ")}`).toEqual([]);

    for (const url of probe.urls()) {
      if (url.startsWith("data:") || url.startsWith("blob:")) continue;
      expect(url.startsWith(origin), `external boot request: ${url}`).toBe(true);
      expect(assetName(url), `forbidden boot fetch: ${url}`).not.toMatch(BOOT_FORBIDDEN_FETCH_RE);
    }

    const scripts = await readSameOriginScriptTexts(page, origin, probe.urls());
    expect(scripts.length).toBeGreaterThan(0);

    // Only inspect fetched scripts other than the main index for engine markers.
    // Index may hold lazy chunk *names* without loading those modules.
    for (const script of scripts) {
      const path = assetName(script.url);
      if (/\/assets\/index-/.test(path)) continue;
      for (const marker of BOOT_SCRIPT_FORBIDDEN) {
        expect(script.text, `${script.url} contains ${marker}`).not.toContain(marker);
      }
    }

    expect(await page.getByTestId("local-voice-acceptance-root").count()).toBe(0);
    expect(
      await page.evaluate(() => document.documentElement.dataset.localVoiceAcceptance ?? ""),
    ).toBe("");
  });

  test("AI and Voice settings chunks appear only after opening those surfaces", async ({
    page,
  }) => {
    const origin = server.baseUrl;

    const boot = collectRequests(page);
    await page.goto(appUrlWithToken(origin, server.token, "/today"), { waitUntil: "load" });
    await page.waitForSelector("h1", { timeout: 30_000 });
    await boot.settled();
    boot.stop();
    const bootSet = new Set(boot.urls());

    // Open Settings → AI
    const ai = collectRequests(page);
    await page.goto(appUrlWithToken(origin, server.token, "/settings/ai"), { waitUntil: "load" });
    await expect(page.getByTestId("ai-settings-tab")).toBeVisible({ timeout: 30_000 });
    await ai.settled();
    ai.stop();

    expect(ai.urls().filter((u) => isModelOrigin(u))).toEqual([]);
    const aiNew = ai.urls().filter((u) => !bootSet.has(u));
    expect(
      aiNew.some((u) => /AiTab-|useAiConfigController|AIChatRoute/i.test(assetName(u))),
      `expected AI settings chunk among: ${aiNew.map(assetName).join(", ")}`,
    ).toBe(true);
    expect(
      aiNew.some(
        (u) =>
          BOOT_FORBIDDEN_FETCH_RE.test(assetName(u)) &&
          /load-whisper|transformers|kokoro-|cmudict/i.test(u),
      ),
    ).toBe(false);

    // Open Settings → Voice
    const voice = collectRequests(page);
    await page.goto(appUrlWithToken(origin, server.token, "/settings/voice"), {
      waitUntil: "load",
    });
    await expect(page.getByTestId("voice-settings-tab")).toBeVisible({ timeout: 30_000 });
    await voice.settled();
    voice.stop();

    expect(voice.urls().filter((u) => isModelOrigin(u))).toEqual([]);
    const voiceNew = voice.urls().filter((u) => !bootSet.has(u) && !ai.urls().includes(u));
    expect(
      voiceNew.some((u) => /VoiceTab-|local-|manifest-/i.test(assetName(u))),
      `expected Voice settings chunk among: ${voiceNew.map(assetName).join(", ")}`,
    ).toBe(true);

    await expect(page.getByTestId("local-model-card-whisper-tiny.en-q4")).toBeVisible();
    await expect(page.getByTestId("local-model-card-kokoro-82m-v1-q8")).toBeVisible();
    await expect(page.getByTestId("local-model-card-piper-en_US-ljspeech-medium")).toHaveCount(0);
    // Don't bake the unrelated time-dependent daily nudge into the voice baselines.
    const dismiss = page.getByRole("alert").getByRole("button", { name: "Dismiss", exact: true });
    if (await dismiss.isVisible()) await dismiss.click();
    // The immutable legacy fixtures predate the real local-model controls.
    await expect(page.getByTestId("local-models-section")).toHaveScreenshot(
      "english-local-models.png",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("combobox", { name: "Local text-to-speech selection" }),
    ).toBeVisible();
    const mobileCard = page.getByTestId("local-model-card-kokoro-82m-v1-q8");
    await expect.poll(async () => (await mobileCard.boundingBox())?.width).toBeLessThanOrEqual(390);
    await expect(mobileCard).toHaveScreenshot("english-local-models-mobile.png");

    // No worker construction / engine package fetch until consent Load.
    const workerFetches = voice.requests.filter(
      (r) => r.resourceType === "worker" || /whisper\.worker|kokoro\.worker/i.test(r.url),
    );
    expect(workerFetches, JSON.stringify(workerFetches)).toEqual([]);
    expect(
      voice
        .urls()
        .some((u) => /transformers\.web|\/kokoro-|cmudict-en-us|load-whisper|load-kokoro/i.test(u)),
    ).toBe(false);
  });

  test("Extensions settings code loads only when Extensions opens", async ({ page }) => {
    const probe = collectRequests(page);
    const pluginsTabFetches = () =>
      probe.urls().filter((url) => /\/PluginsTab-[\w-]+\.js$/.test(assetName(url)));
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const extensions = page.getByRole("button", { name: "Extensions", exact: true });
    await expect(extensions).toBeVisible();
    expect(pluginsTabFetches()).toEqual([]);

    await extensions.click();
    await expect(page.getByRole("button", { name: "Browse Community Plugins" })).toBeVisible();
    expect(pluginsTabFetches()).toHaveLength(1);
    probe.stop();
  });

  test("acceptance query is inert without exact allowlist value and does not load engines", async ({
    page,
  }) => {
    const origin = server.baseUrl;
    const probe = collectRequests(page);

    await page.goto(appUrlWithToken(origin, server.token, "/today?acceptance=1"), {
      waitUntil: "load",
    });
    await page.waitForSelector("h1", { timeout: 30_000 });
    await probe.settled();
    probe.stop();

    expect(await page.getByTestId("local-voice-acceptance-root").count()).toBe(0);
    expect(probe.urls().filter((u) => isModelOrigin(u))).toEqual([]);
    expect(probe.urls().some((u) => /LocalVoiceAcceptance|runLocalVoiceAcceptance/i.test(u))).toBe(
      false,
    );
  });

  const oldFixtureUrls = [
    { path: "/today?visual-fixture=phase-2&phase2-detail-fixture=1", heading: "Today" },
    { path: "/today?visual-fixture=phase-2&phase2-legacy-today-fixture=1", heading: "Today" },
    { path: "/calendar?visual-fixture=phase-3", group: "Calendar view" },
    { path: "/timeblocking?visual-fixture=phase-3", tab: "auto-schedule-btn" },
    { path: "/inbox?visual-fixture=phase-4", heading: "Inbox" },
    {
      path: "/?visual-fixture=phase-6&scene=ai-conversation-tools-desktop-light",
      heading: "Today",
    },
    {
      path: "/?visual-fixture=phase-7&scene=settings-extensions-main-desktop-light",
      heading: "Today",
    },
    { path: "/settings/ai?visual-fixture=phase-6&settings-ai=configured", tab: "ai-settings-tab" },
    {
      path: "/settings/ai?visual-fixture=phase-6&settings-ai=unconfigured",
      tab: "ai-settings-tab",
    },
    {
      path: "/settings/voice?visual-fixture=phase-6&settings-voice=cloud",
      tab: "voice-settings-tab",
    },
    {
      path: "/settings/voice?visual-fixture=phase-6&settings-voice=browser",
      tab: "voice-settings-tab",
    },
    { path: "/?acceptance=phase-6-local-voice", heading: "Today" },
  ];

  for (const { path, heading, tab, group } of oldFixtureUrls) {
    test(`old fixture URL uses normal release auth and UI: ${path}`, async ({ page }) => {
      const { baseUrl, token } = server;
      const probe = collectRequests(page);
      await page.goto(baseUrl + path);
      await expect(
        page.getByText("Open the connection link from the person running Junban.", { exact: true }),
      ).toBeVisible();
      expect(probe.urls().some((url) => assetName(url).startsWith("/api/v1/"))).toBe(false);
      await expectNoQaUi(page);

      const resource = tab?.endsWith("-settings-tab") ? "/api/v1/ai/config" : "/api/v1/settings";
      // Authenticate from the fragment on the same URL, without changing the old selector.
      const [realResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            assetName(response.url()) === resource && response.request().method() === "GET",
        ),
        page.goto(appUrlWithToken(baseUrl, token, path)),
      ]);
      expect(realResponse.ok()).toBe(true);
      await expect(page.locator("#main-content")).toBeVisible();
      if (heading) {
        await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      }
      if (group) await expect(page.getByRole("group", { name: group })).toBeVisible();
      if (tab) await expect(page.getByTestId(tab)).toBeVisible();
      if (tab === "auto-schedule-btn") {
        await expect(page.getByTestId(tab)).toHaveAccessibleName("Auto-schedule");
      }
      await expectNoQaUi(page);
      probe.stop();

      expect(probe.urls().filter(isModelOrigin)).toEqual([]);
      const qaFetch =
        /Phase2TaskDetailVisualFixture|Phase[67]VisualRoot|LocalVoiceAcceptance|FixtureData/i;
      expect(probe.urls().some((url) => qaFetch.test(assetName(url)))).toBe(false);
    });
  }

  test("old visual selector does not suppress persisted startup view or theme", async ({
    page,
  }) => {
    const url = server.baseUrl + "/api/v1/settings";
    const headers = { Authorization: `Bearer ${server.token}` };
    const response = await page.request.get(url, { headers });
    expect(response.ok()).toBe(true);
    const settings = await response.json();
    const saved = await page.request.patch(url, {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: {
        appearance: { ...settings.appearance, theme: "nord" },
        task_defaults: { ...settings.task_defaults, default_view: "inbox" },
      },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/?visual-fixture=phase-4"));
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/\bnord\b/);
  });
});

test.describe("QA artifact", () => {
  let server: ServerContext;

  test.beforeAll(async () => {
    server = await startServer({ artifact: "qa", seed: false });
  });

  test.afterAll(async () => {
    await server?.cleanup();
  });

  test("exact acceptance query mounts only the allowlisted lazy seam", async ({ page }) => {
    const origin = server.baseUrl;
    const probe = collectRequests(page);

    await page.goto(appUrlWithToken(origin, server.token, "/?acceptance=phase-6-local-voice"), {
      waitUntil: "load",
    });
    await expect(page.getByTestId("local-voice-acceptance-root")).toBeVisible({ timeout: 30_000 });
    await probe.settled();
    probe.stop();

    // Seam chunk is allowed; models and engine packages are not until Run.
    expect(probe.urls().some((u) => /LocalVoiceAcceptanceRoot/i.test(u))).toBe(true);
    expect(probe.urls().filter((u) => isModelOrigin(u))).toEqual([]);
    expect(
      probe.urls().some((u) => /transformers\.web|\/kokoro-|cmudict-en-us|load-whisper/i.test(u)),
    ).toBe(false);
    await expect(page.getByTestId("local-voice-acceptance-run")).toBeVisible();
  });
});
