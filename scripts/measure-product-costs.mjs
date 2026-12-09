#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { arch, cpus, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";

const SAMPLES = 3;
const LISTS = 11;
const PAGE_SIZE = 100;
const SETTLE_MS = 1_000;
const VIEWPORT = { width: 1440, height: 900 };
const SCOPES = ["read", "write"];
const PROTOCOL = "2025-11-25";
const VOICE_FILE =
  /(?:whisper|kokoro|cmudict|silero|ort[.-]wasm|configure-transformers|transformers\.web|\bvad[.-]|\.onnx\b|\.wasm$)/i;
const OPTIONAL_UI_FILE = /(?:AIChatRoute|AiTab-|VoiceTab-|local-adapters|voices_static)/i;
const EAGER_API =
  /^\/api\/v1\/(?:ai(?:\/|$)|voice(?:\/|$)|plugins\/[^/]+\/(?:invoke|panel|surfaces)\b)/;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (file) => readFile(file, "utf8").then(JSON.parse);
const command = (cwd, bin, ...args) => execFileSync(bin, args, { cwd, encoding: "utf8" }).trim();

function closure(manifest, key, dynamic) {
  const seen = new Set();
  const files = new Set([key]);
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const entry = manifest[name];
    assert(entry?.file, `Missing manifest entry: ${name}`);
    for (const file of [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]) files.add(file);
    for (const imported of entry.imports ?? []) walk(imported);
    if (dynamic) for (const imported of entry.dynamicImports ?? []) walk(imported);
  };
  walk(key);
  return files;
}

async function graph(dist) {
  const manifestFile = join(dist, ".vite/manifest.json");
  const manifest = await json(manifestFile);
  assert(manifest["index.html"]?.isEntry, "Expected production Vite entry in dist");
  const initial = closure(manifest, "index.html", false);
  const optional = [...closure(manifest, "index.html", true)].filter((file) => !initial.has(file));
  const voice = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter((file) => file.isFile() && VOICE_FILE.test(file.name))
    .map((file) => join(file.parentPath, file.name).slice(dist.length + 1));
  async function sizes(files) {
    const artifacts = [];
    for (const file of [...files].sort()) {
      const data = await readFile(join(dist, file));
      artifacts.push({
        file,
        raw_bytes: data.length,
        gzip_bytes: gzipSync(data, { level: 9 }).length,
      });
    }
    return {
      raw_bytes: sum(artifacts.map((item) => item.raw_bytes)),
      gzip_bytes: sum(artifacts.map((item) => item.gzip_bytes)),
      artifacts,
    };
  }
  return {
    manifest_sha256: sha(await readFile(manifestFile)),
    initial: await sizes(initial),
    optional: await sizes(optional),
    voice: await sizes(voice),
  };
}

async function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function openOwner(context, profile, token) {
  const child = spawn(
    context.server,
    ["--bind", "127.0.0.1:0", "--data-dir", profile, "--web-dir", context.dist],
    { stdio: "ignore", env: { ...process.env, TZ: "UTC", RUST_LOG: "warn" } },
  );
  await once(child, "spawn");
  try {
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      const runtime = await json(join(profile, "runtime.json")).catch(() => null);
      if (runtime?.pid === child.pid && /^127\.0\.0\.1:\d+$/.test(runtime.address)) {
        const origin = `http://${runtime.address}`;
        const response = await fetch(`${origin}/api/v1/health`, {
          redirect: "error",
          signal: AbortSignal.timeout(500),
        }).catch(() => null);
        const health = response?.ok ? await response.json() : null;
        if (health?.status === "ok" && health.instance_id === runtime.instance_id) {
          return { child, origin, token };
        }
      }
      await sleep(50);
    }
    throw new Error("Optimized loopback owner did not become healthy");
  } catch (error) {
    await terminate(child);
    throw error;
  }
}

async function api(owner, route, body) {
  const response = await fetch(`${owner.origin}/api/v1${route}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${owner.token}`,
      Origin: owner.origin,
      ...(body && { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  assert(response.ok, `${route}: HTTP ${response.status}`);
  return response.json();
}

async function seed(owner, credential) {
  const { as_of_date: asOfDate } = await api(owner, "/tasks?view=today&limit=1");
  assert.match(asOfDate, /^\d{4}-\d{2}-\d{2}$/);
  for (let i = 1; i <= 3; i++) {
    await api(owner, "/tasks", { title: `Transfer task ${i}`, due_date: asOfDate });
  }
  const project = await api(owner, "/projects", {
    name: "Paging fixture",
    color: "#3366FF",
    view: "list",
  });
  const projectId = project.event.snapshot.project.id;
  for (let i = 1; i <= PAGE_SIZE * 2 + 1; i++) {
    await api(owner, "/tasks", {
      title: `Paging task ${String(i).padStart(3, "0")}`,
      project_id: projectId,
    });
  }
  const { scopes } = await api(owner, "/auth/credentials", {
    ...credential,
    label: "Product evidence",
    scopes: SCOPES,
  });
  assert.deepEqual([...scopes].sort(), SCOPES);
  return { asOfDate, projectId };
}

async function directChildCount(pid) {
  const tasks = await readdir(`/proc/${pid}/task`);
  const children = new Set();
  for (const tid of tasks) {
    const ids = await readFile(`/proc/${pid}/task/${tid}/children`, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    for (const id of ids.trim().split(/\s+/)) if (id) children.add(id);
  }
  return children.size;
}

async function measurePage(browser, owner, run) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    const requests = new Map();
    let workerStarts = 0;
    page.on("worker", () => workerStarts++);
    context.on("serviceworker", () => workerStarts++);
    cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
      const url = new URL(request.url);
      if (url.protocol === "http:" || url.protocol === "https:") {
        requests.set(requestId, {
          same_origin: url.origin === owner.origin,
          path: url.pathname,
          method: request.method,
        });
      }
    });
    cdp.on("Network.responseReceived", ({ requestId, response, type }) => {
      const request = requests.get(requestId);
      if (request)
        Object.assign(request, { status: response.status, type, mime: response.mimeType });
    });
    cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
      const request = requests.get(requestId);
      if (request) request.encoded_bytes = encodedDataLength;
    });
    const checkpoint = async () => {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      // SSE intentionally never goes network-idle; take the same bounded observation window.
      await sleep(SETTLE_MS);
      const records = [...requests.values()];
      const staticRequests = records.filter((r) => r.same_origin && !r.path.startsWith("/api/"));
      const completed = records.filter((r) => r.encoded_bytes !== undefined);
      assert(records.some((r) => r.type === "Document" && r.status === 200));
      assert(records.some((r) => r.type === "Script" && r.encoded_bytes > 0));
      assert.equal(staticRequests.filter((r) => !r.encoded_bytes || r.status >= 400).length, 0);
      const assets = staticRequests.map((r) => [r.path, r.encoded_bytes]);
      // No request/response bodies, query parameters, origins, tokens, or UUID paths in evidence.
      const apiCounts = {};
      for (const r of records.filter((r) => r.same_origin && r.path.startsWith("/api/"))) {
        const path = r.path.replaceAll(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi, ":id");
        const key = `${r.method} ${path}`;
        apiCounts[key] = (apiCounts[key] ?? 0) + 1;
      }
      return {
        total_completed_encoded_bytes: sum(completed.map((r) => r.encoded_bytes)),
        same_origin_static_encoded_bytes: sum(assets.map(([, size]) => size)),
        same_origin_api_encoded_bytes: sum(
          completed
            .filter((r) => r.same_origin && r.path.startsWith("/api/"))
            .map((r) => r.encoded_bytes),
        ),
        static_assets: assets,
        api_requests: apiCounts,
        open_event_streams: records.filter(
          (r) => r.mime === "text/event-stream" && r.encoded_bytes === undefined,
        ).length,
        off_origin_requests: records.filter((r) => !r.same_origin).length,
        optional_ai_voice_ui_requests: records.filter((r) => OPTIONAL_UI_FILE.test(r.path)).length,
        voice_asset_requests: records.filter((r) => VOICE_FILE.test(r.path)).length,
        ai_voice_or_plugin_execution_requests: records.filter((r) => EAGER_API.test(r.path)).length,
        worker_starts: workerStarts,
        owner_direct_children: await directChildCount(owner.child.pid),
      };
    };
    return await run(page, checkpoint);
  } finally {
    await context.close();
  }
}

async function frontend(browser, owner, { projectId, asOfDate }) {
  const { expect } = await import("@playwright/test");
  const connection = await measurePage(browser, owner, async (page, checkpoint) => {
    await page.goto(owner.origin);
    await expect(page.getByRole("heading", { name: "Junban", exact: true })).toBeVisible();
    return checkpoint();
  });
  const auth = (path) => `${owner.origin}${path}#access_token=${owner.token}`;
  const { today, quick_add: quickAdd } = await measurePage(
    browser,
    owner,
    async (page, checkpoint) => {
      await page.clock.setFixedTime(new Date(`${asOfDate}T12:00:00Z`));
      await page.goto(auth("/today"));
      await expect(page.getByText(/^Transfer task [123]$/)).toHaveCount(3);
      const today = await checkpoint();
      await page.keyboard.press("Control+a");
      await expect(page.getByRole("dialog", { name: "Quick Add" })).toBeVisible();
      return { today, quick_add: await checkpoint() };
    },
  );
  const context = await browser.newContext({
    viewport: VIEWPORT,
    timezoneId: "UTC",
    locale: "en-US",
  });
  let rowDom;
  try {
    const page = await context.newPage();
    await page.goto(auth(`/projects/${projectId}`));
    const count = async (expected) => {
      const rows = page.getByText(/^Paging task \d{3}$/);
      await expect(rows).toHaveCount(expected);
      return page.evaluate(() => {
        const main = document.querySelector("main");
        const rows = [...main.querySelectorAll("[data-task-id]")];
        return {
          rows: rows.length,
          row_elements: rows.reduce((n, row) => n + 1 + row.querySelectorAll("*").length, 0),
          main_elements: main.querySelectorAll("*").length,
          document_elements: document.querySelectorAll("*").length,
        };
      });
    };
    const first = await count(PAGE_SIZE);
    await page.getByRole("button", { name: "Load more tasks", exact: true }).click();
    const second = await count(PAGE_SIZE * 2);
    assert.equal(first.rows, PAGE_SIZE);
    assert.equal(second.rows, PAGE_SIZE * 2);
    rowDom = { one_page: first, two_pages: second };
  } finally {
    await context.close();
  }
  return {
    connection,
    today,
    quick_add_cumulative: quickAdd,
    quick_add_increment: {
      total_completed_encoded_bytes:
        quickAdd.total_completed_encoded_bytes - today.total_completed_encoded_bytes,
      same_origin_static_encoded_bytes:
        quickAdd.same_origin_static_encoded_bytes - today.same_origin_static_encoded_bytes,
      same_origin_api_encoded_bytes:
        quickAdd.same_origin_api_encoded_bytes - today.same_origin_api_encoded_bytes,
    },
    row_dom: rowDom,
  };
}

async function mcp(context, owner, profile, credentialFile) {
  // Writes are opt-in. A base checkout may predate the option.
  const writes = command(".", context.mcp, "--help").includes("--allow-writes")
    ? ["--allow-writes"]
    : [];
  const child = spawn(
    context.mcp,
    [
      "--data-dir",
      profile,
      "--server",
      owner.origin,
      "--credential-file",
      credentialFile,
      ...writes,
    ],
    { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, TZ: "UTC", RUST_LOG: "warn" } },
  );
  await once(child, "spawn");
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const send = (data) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...data })}\n`);
  async function rpc(id, method, params) {
    send({ id, method, params });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    const { value: line, done } = await iterator.next().finally(() => clearTimeout(timer));
    assert(!done, `MCP closed before ${method}`);
    const response = JSON.parse(line);
    assert(
      response.id === id && response.jsonrpc === "2.0" && !response.error,
      `MCP rejected ${method}`,
    );
    const status = await readFile(`/proc/${child.pid}/status`, "utf8");
    const rss = status.match(/^VmRSS:\s+(\d+) kB$/m);
    assert(rss, "MCP VmRSS unavailable");
    return {
      result: response.result,
      stdout_bytes: Buffer.byteLength(line) + 1,
      pid_rss_bytes: Number(rss[1]) * 1024,
    };
  }
  const totals = ({ stdout_bytes, pid_rss_bytes }) => ({ stdout_bytes, pid_rss_bytes });
  try {
    const init = await rpc(1, "initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "junban-product-measurement", version: "1" },
    });
    assert.equal(init.result.protocolVersion, PROTOCOL);
    assert.equal(init.result.serverInfo.name, "junban-mcp");
    send({ method: "notifications/initialized" });
    const first = await rpc(2, "tools/list", {});
    const names = first.result.tools.map((tool) => tool.name).sort();
    assert(
      names.includes("list_tasks") &&
        names.includes("create_task") &&
        !names.includes("validate_backup") &&
        !names.includes("preview_task_recurrence"),
    );
    assert.equal(new Set(names).size, names.length);
    assert(
      !first.result.nextCursor,
      "Discovery was paginated; a single response is not the inventory",
    );
    const repeated = [];
    for (let i = 2; i <= LISTS; i++) {
      const sample = await rpc(i + 1, "tools/list", {});
      assert.deepEqual(sample.result, first.result);
      repeated.push(totals(sample));
    }
    const exited = once(child, "exit");
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    const [code] = await exited.finally(() => clearTimeout(timer));
    assert.equal(code, 0, "MCP must exit cleanly on EOF");
    return {
      initialize: totals(init),
      first_list: totals(first),
      repeated_list: repeated,
      tools: names,
    };
  } finally {
    lines.close();
    await terminate(child);
  }
}

async function setup(root) {
  assert.equal(
    command(root, "git", "status", "--porcelain", "--untracked-files=no"),
    "",
    "Use a clean artifact checkout",
  );
  const target = join(root, "target/release");
  const server = join(target, "junban-server");
  const mcp = join(target, "junban-mcp");
  const dist = join(root, "dist");
  return {
    server,
    mcp,
    dist,
    provenance: {
      revision: command(root, "git", "rev-parse", "HEAD"),
      rustc: command(root, "rustc", "--version"),
      cargo_lock_sha256: sha(await readFile(join(root, "Cargo.lock"))),
      pnpm_lock_sha256: sha(await readFile(join(root, "pnpm-lock.yaml"))),
      release_binary_sha256: { server: sha(await readFile(server)), mcp: sha(await readFile(mcp)) },
    },
    graph: await graph(dist),
    samples: [],
  };
}

async function sample(context, browser, credential) {
  const profile = await mkdtemp(join(tmpdir(), "junban-product-"));
  const token = randomBytes(32).toString("hex");
  const credentialFile = join(profile, "measurement.token");
  let owner;
  try {
    await writeFile(join(profile, "access-token"), `${token}\n`, { mode: 0o600 });
    await writeFile(credentialFile, `${credential.token}\n`, { mode: 0o600 });
    owner = await openOwner(context, profile, token);
    const fixture = await seed(owner, credential);
    const surface = await frontend(browser, owner, fixture);
    const discovery = await mcp(context, owner, profile, credentialFile);
    return { as_of_date: fixture.asOfDate, frontend: surface, mcp: discovery };
  } finally {
    try {
      if (owner) await terminate(owner.child);
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
}

function summary(base, candidate) {
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const compare = (get) => {
    const before = get(base);
    const after = get(candidate);
    return { base: before, candidate: after, delta: after - before };
  };
  const sampled = (pick) => compare((version) => median(version.samples.map(pick)));
  const transport = (checkpoint) =>
    Object.fromEntries(
      [
        "total_completed_encoded_bytes",
        "same_origin_static_encoded_bytes",
        "same_origin_api_encoded_bytes",
      ].map((field) => [field, sampled(({ frontend }) => frontend[checkpoint][field])]),
    );
  const rowDom = (pageCount) =>
    Object.fromEntries(
      ["rows", "row_elements", "main_elements", "document_elements"].map((field) => [
        field,
        sampled(({ frontend }) => frontend.row_dom[pageCount][field]),
      ]),
    );
  const discovery = (select) =>
    Object.fromEntries(
      ["stdout_bytes", "pid_rss_bytes"].map((field) => [
        field,
        sampled(({ mcp }) => median(select(mcp).map((entry) => entry[field]))),
      ]),
    );
  return {
    graph: Object.fromEntries(
      ["initial", "optional", "voice"].map((name) => [
        name,
        {
          raw_bytes: compare(({ graph }) => graph[name].raw_bytes),
          gzip_bytes: compare(({ graph }) => graph[name].gzip_bytes),
        },
      ]),
    ),
    browser: Object.fromEntries(
      ["connection", "today", "quick_add_cumulative", "quick_add_increment"].map((checkpoint) => [
        checkpoint,
        transport(checkpoint),
      ]),
    ),
    row_dom: { one_page: rowDom("one_page"), two_pages: rowDom("two_pages") },
    mcp: {
      initialize: discovery((entry) => [entry.initialize]),
      first_list: discovery((entry) => [entry.first_list]),
      repeated_list: discovery((entry) => entry.repeated_list),
      tool_count: compare(({ samples }) => samples[0].mcp.tools.length),
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--graph") {
    assert.equal(args.length, 3, "Usage: --graph <production-dist> <output.json>");
    await writeFile(args[2], `${JSON.stringify(await graph(resolve(args[1])), null, 2)}\n`, {
      flag: "wx",
    });
    return;
  }
  const smoke = args[0] === "--smoke";
  const [baseRoot, candidateRoot, output] = smoke ? args.slice(1) : args;
  assert(
    baseRoot && candidateRoot && output && args.length === (smoke ? 4 : 3),
    "Usage: node scripts/measure-product-costs.mjs [--smoke] <base-checkout> <candidate-checkout> <output.json>",
  );
  assert.equal(process.platform, "linux", "MCP PID RSS measurement uses Linux /proc");
  const base = await setup(resolve(baseRoot));
  const candidate = await setup(resolve(candidateRoot));
  if (!smoke) {
    assert.notEqual(
      base.provenance.revision,
      candidate.provenance.revision,
      "Expected distinct revisions",
    );
  }
  assert.equal(base.provenance.rustc, candidate.provenance.rustc, "Use the same Rust toolchain");
  const id = randomUUID();
  const credential = { id, token: `jba_${id}_${randomBytes(32).toString("hex")}` };
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const samples = smoke ? 1 : SAMPLES;
    for (let i = 0; i < samples; i++) {
      for (const version of i % 2 === 0 ? [base, candidate] : [candidate, base]) {
        version.samples.push(await sample(version, browser, credential));
      }
    }
    const dates = new Set(
      [...base.samples, ...candidate.samples].map((sample) => sample.as_of_date),
    );
    assert.equal(dates.size, 1, "Matched observation crossed owner civil midnight; run again");
    const sanitized = ({ provenance, graph, samples }) => ({ provenance, graph, samples });
    const report = {
      date_utc: new Date().toISOString(),
      evidence_status: smoke ? "non_authoritative_smoke" : "matched_observation",
      host: {
        os: "Linux",
        kernel: release(),
        arch: arch(),
        logical_cpus: cpus().length,
        cpu: cpus()[0]?.model,
      },
      tools: {
        node: process.version,
        pnpm: command(resolve(baseRoot), "pnpm", "--version"),
        chromium: browser.version(),
      },
      config: {
        samples_per_revision: samples,
        viewport: VIEWPORT,
        locale: "en-US",
        timezone: "UTC",
        device_scale_factor: 1,
        browser_cache: "fresh contexts; HTTP cache disabled for transfer checkpoints",
        observation_after_ready_ms: SETTLE_MS,
        seed: { today_tasks: 3, project_tasks: PAGE_SIZE * 2 + 1, task_page_size: PAGE_SIZE },
        mcp: { scopes: SCOPES, protocol: PROTOCOL, list_requests_per_process: LISTS },
      },
      base: sanitized(base),
      candidate: sanitized(candidate),
      median_and_delta: summary(base, candidate),
    };
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(
    String(error.message).replaceAll(/(?:access_token=|jba_[\w-]+_)[\w-]+/g, "[redacted]"),
  );
  process.exitCode = 1;
});
