// Private, out-of-process keyboard adapter. It observes the production page and
// sends real keyboard input; it never writes DOM/app state or exposes its token.
import { createRequire } from "node:module";
import { createServer, createConnection } from "node:net";
import { appendFile, chmod, mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const scratch = process.env.R1_RUN;
const socket = join(scratch, "hosted.sock");
if (process.argv[2] === "send") {
  const conn = createConnection(socket);
  conn.on("data", (b) => process.stdout.write(b));
  await once(conn, "connect");
  conn.end(JSON.stringify(JSON.parse(process.argv[3])));
  await once(conn, "close");
} else {
  if (
    !process.env.FROZEN ||
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !==
      process.env.FROZEN ||
    !scratch ||
    !process.env.TMPDIR?.startsWith(process.env.SCRATCH + "/")
  )
    throw Error("FROZEN/TMPDIR required");
  const require = createRequire(join(root, "package.json"));
  const { chromium, expect } = require("@playwright/test");
  const { appUrlWithToken, startServer } = await import(
    pathToFileURL(join(root, "tests/e2e/fixtures.ts"))
  );
  const session = await mkdtemp(join(scratch, "hosted."));
  await using resources = new AsyncDisposableStack();
  const owner = await startServer({ seed: false });
  resources.defer(() => owner.cleanup());
  const browser = await chromium.launch({ headless: true });
  resources.defer(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const clean = (s) =>
    String(s)
      .replaceAll(owner.token, "[redacted]")
      .replaceAll(owner.dataDir, "[profile]")
      .replace(/#(?:token|access_token|access-token)=[^\s\]]+/gi, "#[redacted]");
  const info = () =>
    page.evaluate(() => ({
      path: location.pathname,
      theme: document.documentElement.className,
      width: innerWidth,
      height: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth,
      forced: matchMedia("(forced-colors: active)").matches,
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      focus: {
        tag: document.activeElement?.tagName,
        name:
          document.activeElement?.getAttribute("aria-label") ??
          document.activeElement?.getAttribute("placeholder") ??
          document.activeElement?.textContent?.slice(0, 70),
      },
    }));
  const key = async (stroke) => {
    await page.keyboard.press(stroke);
  };
  const perform = async (op) => {
    if (op.action === "info") return await info();
    if (op.action === "seed") {
      const { seedPhase2Workspace } = await import(
        pathToFileURL(join(root, "tests/e2e/phase2-seed.ts"))
      );
      return await seedPhase2Workspace(owner.baseUrl, owner.token);
    }
    if (op.action === "tree")
      return clean(await page.locator("body").ariaSnapshot()).replace(/\n\s*- \/url:.*/g, "");
    if (op.action === "key") {
      await key(op.key);
      return await info();
    }
    if (op.action === "type") {
      await page.keyboard.type(op.text);
      return await info();
    }
    if (op.action === "waitFocus") {
      await expect(page.getByRole(op.role, { name: op.name, exact: true })).toBeFocused({
        timeout: 4000,
      });
      return await info();
    }
    if (op.action === "tabTo") {
      const target = page.getByRole(op.role, { name: op.name, exact: true }).nth(op.nth ?? 0);
      await target.waitFor({ state: "attached", timeout: 2500 });
      const limit = op.limit ?? 150;
      for (let i = 0; i <= limit; i++) {
        if (await target.evaluate((el) => document.activeElement === el))
          return { tabs: i, ...(await info()) };
        if (i !== limit) await key(op.reverse ? "Shift+Tab" : "Tab");
      }
      throw Error("No keyboard route to " + op.role + " " + op.name + " after " + limit + " tabs");
    }
    if (op.action === "size") {
      await page.setViewportSize({ width: op.width, height: op.height });
      return await info();
    }
    if (op.action === "media") {
      await page.emulateMedia({
        forcedColors: op.forced ?? null,
        reducedMotion: op.motion ?? null,
      });
      return await info();
    }
    if (op.action === "reload") {
      await page.reload();
      return await info();
    }
    if (op.action === "open") {
      if (!/^\/(?!\/)[^#?]*$/.test(op.path)) throw Error("Only local route paths");
      await page.goto(owner.baseUrl + op.path);
      return await info();
    }
    if (op.action === "shot") {
      if (!/^[a-z0-9_-]+$/.test(op.name)) throw Error("Invalid capture name");
      await page.screenshot({ path: join(session, op.name + ".png"), fullPage: false });
      return { capture: op.name + ".png", ...(await info()) };
    }
    if (op.action === "connect") {
      await page.goto(appUrlWithToken(owner.baseUrl, owner.token, "/"));
      return await info();
    }
    if (op.action === "wait") {
      await page
        .getByRole(op.role, {
          name: op.name,
          exact: true,
          checked: op.checked,
          disabled: op.disabled,
        })
        .first()
        .waitFor({ state: op.state ?? "visible", timeout: 4000 });
      return await info();
    }
    if (op.action === "state") {
      return await page
        .getByRole(op.role, { name: op.name, exact: true })
        .nth(op.nth ?? 0)
        .evaluate((el) => ({
          text: el.textContent,
          checked: el.checked ?? el.getAttribute("aria-checked"),
          pressed: el.getAttribute("aria-pressed"),
          expanded: el.getAttribute("aria-expanded"),
          selected: el.getAttribute("aria-selected"),
          disabled: el.disabled ?? el.getAttribute("aria-disabled"),
        }));
    }
    throw Error("Unknown action");
  };
  await page.goto(owner.baseUrl);
  const done = Promise.withResolvers();
  const server = createServer({ allowHalfOpen: true }, (conn) => {
    let packet = "";
    conn.setEncoding("utf8");
    conn.on("data", (s) => (packet += s));
    conn.on("end", async () => {
      let result = [];
      try {
        for (const op of JSON.parse(packet)) {
          if (op.action === "quit") {
            done.resolve();
            break;
          }
          const outcome = await perform(op);
          result.push(outcome);
          if (op.action !== "tree")
            await appendFile(
              join(session, "steps.jsonl"),
              clean(JSON.stringify({ op, outcome })) + "\n",
            );
        }
        conn.end(clean(JSON.stringify({ ok: true, result })) + "\n");
      } catch (e) {
        await appendFile(
          join(session, "steps.jsonl"),
          clean(JSON.stringify({ error: e.message, packet })) + "\n",
        );
        conn.end(clean(JSON.stringify({ ok: false, error: String(e.message), result })) + "\n");
      }
    });
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    await chmod(socket, 0o600);
    console.log("PRIVATE R1 READY", session);
    await done.promise;
  } finally {
    server.close();
    await rm(socket, { force: true });
  }
}
