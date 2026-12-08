import { expect, test, type Page, type Response } from "@playwright/test";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { MutationResponse, TaskDto } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";
import { enableReferencePomodoro, ownerJson } from "./owner-api";

let owner: ServerContext;
test.beforeEach(async () => {
  owner = await startServer({ seed: false, heavyPersona: process.env.JUNBAN_HEAVY_PERSONA });
  if (!process.env.JUNBAN_HEAVY_PERSONA) await enableReferencePomodoro(owner);
});
test.afterEach(async () => {
  await owner?.cleanup();
});

const open = (page: Page, path: string) =>
  page.goto(appUrlWithToken(owner.baseUrl, owner.token, path));
const status = (page: Page) => page.getByTestId("plugin-status-bar");
const title = (page: Page) => page.getByRole("textbox", { name: "Task title" });
async function createTask() {
  const result = await ownerJson<MutationResponse>(owner, "/tasks", "POST", {
    title: "Confirm the room",
  });
  if (result.event.snapshot?.resource_type !== "task") throw new Error("Missing created task");
  return `/tasks/${result.event.snapshot.task.id}`;
}

test("six hosted tabs can save and cancel with four simultaneous chat streams", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const outputs = new Set<ServerResponse>();
  // Only the external model is a fixture. The four UI -> Junban SSE bodies, plugin
  // host, mutation and cancellation all run over the same real HTTP/1 origin.
  const provider = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"choices":[{"index":0,"delta":{"content":"Working on it"}}]}\n\n');
    outputs.add(res);
    res.on("close", () => outputs.delete(res));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  try {
    await ownerJson(owner, "/ai/config", "PUT", {
      ai: {
        enabled: true,
        provider: "ollama",
        model: "fixture-model",
        base_url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
        custom_instructions: "",
        daily_briefing_enabled: false,
        default_energy: null,
        auto_send: false,
        smart_endpoint: false,
      },
      voice: {
        cloud_speech_enabled: false,
        stt_provider: "browser",
        tts_provider: "browser",
        tts_enabled: false,
        voice_mode: "push_to_talk",
        grace_period_ms: 1000,
      },
    });
    const task = await createTask();
    const liveReader = (r: Response) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/v1/events" && url.searchParams.get("browser") === "live" && r.ok()
      );
    };
    let firstFollows = false;
    page.on("response", (r) => {
      if (liveReader(r)) firstFollows = true;
    });
    await open(page, "/ext/pomodoro/timer");
    await expect(status(page).getByRole("button", { name: "Start" })).toBeEnabled();
    if (await page.evaluate(() => Boolean(navigator.locks))) {
      await expect.poll(() => firstFollows).toBe(true);
    }
    const editor = await context.newPage();
    await open(editor, task);
    await expect(title(editor)).toHaveValue("Confirm the room");
    const chats: Page[] = [];
    for (let n = 0; n < 4; n++) {
      const chat = await context.newPage();
      chats.push(chat);
      await open(chat, "/ai-chat");
      await expect(status(chat).getByRole("button", { name: "Start" })).toBeEnabled();
      await expect(chat.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    }
    for (const [index, chat] of chats.entries()) {
      await chat.bringToFront();
      await chat
        .getByRole("textbox", { name: "Message", exact: true })
        .fill(`Review item ${index}`);
      await chat.getByRole("button", { name: "Send message" }).click();
      await expect(chat.getByText("Working on it", { exact: true })).toBeVisible();
    }
    expect(outputs.size).toBe(4);
    await editor.bringToFront();
    await title(editor).fill("Confirmed room 12");
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.getByText("Task updated", { exact: true })).toBeVisible();
    expect(await ownerJson<TaskDto>(owner, task)).toMatchObject({ title: "Confirmed room 12" });
    expect(outputs.size).toBe(4);
    // A KV-only action must refresh a different tab without any workspace mutation.
    await page.bringToFront();
    await page.getByTestId("plugin-view-host").getByRole("button", { name: "Skip" }).click();
    await editor.bringToFront();
    await expect(status(editor).getByText("Break", { exact: true })).toBeVisible();
    // A follower must still surface (not overwrite) a competing committed edit
    // when the four AI responses and the elected reader occupy five slots.
    await title(editor).fill("My room");
    await editor.getByRole("button", { name: "Priority P1" }).click();
    await ownerJson(owner, task, "PATCH", { title: "West room" });
    const acceptLatest = editor.getByRole("button", { name: "Use latest values" });
    await expect(acceptLatest).toBeVisible();
    await expect(editor.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(title(editor)).toHaveValue("My room");
    await acceptLatest.click();
    await expect(title(editor)).toHaveValue("West room");
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect
      .poll(() => ownerJson<TaskDto>(owner, task))
      .toMatchObject({ title: "West room", priority: 1 });
    expect(outputs.size).toBe(4);
    const chat = chats[0]!;
    await chat.bringToFront();
    const cancelled = chat.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/cancel"),
    );
    await chat.getByRole("button", { name: "Stop generating" }).click();
    expect((await cancelled).ok()).toBe(true);
    await expect.poll(() => outputs.size).toBe(3);
    const handoff = firstFollows ? context.waitForEvent("response", liveReader) : undefined;
    await page.close();
    await handoff;
    await ownerJson(owner, task, "PATCH", { title: "Updated after closing the first tab" });
    await expect(title(editor)).toHaveValue("Updated after closing the first tab");
  } finally {
    for (const res of outputs) res.destroy();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

for (const boundedOnly of [false, true]) {
  test(`recovers a missed task and plugin change across a server restart (${boundedOnly ? "without locks" : "live reader"})`, async ({
    page,
    context,
  }) => {
    if (boundedOnly)
      await context.addInitScript(() =>
        Object.defineProperty(navigator, "locks", { value: undefined }),
      );
    const task = await createTask();
    await open(page, task);
    await expect(title(page)).toHaveValue("Confirm the room");
    await expect(status(page).getByRole("button", { name: "Start" })).toBeEnabled();
    await context.setOffline(true);
    try {
      await owner.restart();
      await ownerJson(owner, task, "PATCH", { title: "Missed while disconnected" });
      await ownerJson(owner, "/plugins/pomodoro/disable", "POST");
    } finally {
      await context.setOffline(false);
    }
    await expect(title(page)).toHaveValue("Missed while disconnected", { timeout: 15_000 });
    await expect(status(page).getByRole("button", { name: "Start" })).toHaveCount(0);
  });
}
