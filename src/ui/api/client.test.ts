import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  NetworkError,
  acquireReminderLease,
  addRelation,
  appendTimeSlotTask,
  authenticatedJson,
  bootstrapFragmentToken,
  bulkTasks,
  claimDueReminders,
  clearStoredToken,
  createComment,
  createProject,
  createTask,
  createTimeBlock,
  dismissReminder,
  generateOperationId,
  getDopamineMenu,
  getDailyPlan,
  getStats,
  getWeeklyReview,
  getStoredToken,
  getTemporalSettings,
  getSettings,
  patchSettings,
  previewImport,
  applyImport,
  exportTasks,
  createBackup,
  validateBackup,
  restoreBackup,
  getHosts,
  putHosts,
  rotateToken,
  getDiagnostics,
  clearDiagnostics,
  hasStoredToken,
  listCalendarTasks,
  listTaskReminders,
  listTasks,
  listTimeBlocks,
  moveTask,
  parseQuickEntry,
  patchTask,
  previewReplanTimeBlocks,
  replanTimeBlocks,
  rescheduleReminder,
  settleReminderDelivered,
  storeToken,
  subscribeToEvents,
  undoOperation,
  type SseEvent,
} from "./client";
import { applyScheduledBlock } from "./timeblocking";

function setLocation(hash: string, search = "") {
  history.replaceState(null, "", `/today${search}${hash}`);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function syncStateResponse(revision = 0, eventEpoch = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa") {
  return jsonResponse(200, { event_epoch: eventEpoch, revision });
}

function mutationEvent(overrides: Record<string, unknown> = {}) {
  return {
    event: {
      revision: 1,
      operation_id: "11111111-1111-4111-8111-111111111111",
      event_type: "task.created",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: { task_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] },
      resync: { tasks: false, catalog: false, settings: false },
      primary: {
        resource_type: "task",
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
      snapshot: {
        resource_type: "task",
        task: {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Task",
          description: "",
          someday: false,
          tag_ids: [],
          sort_order: 0,
          status: "pending",
          created_at: "2026-07-28T00:00:00Z",
          updated_at: "2026-07-28T00:00:00Z",
          revision: 1,
          due_date: null,
          completed_at: null,
        },
      },
      ...overrides,
    },
  };
}

function mutationReply(_url: unknown, init: RequestInit) {
  const operation_id = new Headers(init.headers).get("Idempotency-Key");
  return Promise.resolve(jsonResponse(200, mutationEvent({ operation_id })));
}

describe("fragment token bootstrap", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.spyOn(history, "replaceState");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    history.replaceState(null, "", "/");
  });

  it("accepts one decoded fragment token, strips query tokens, and uses session storage only", () => {
    setLocation("#access_token=test%2Dsecret+token", "?view=compact&access_token=query-token");

    expect(bootstrapFragmentToken()).toBe(true);
    expect(getStoredToken()).toBe("test-secret token");
    expect(localStorage.getItem("junban-access-token")).toBeNull();
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/today?view=compact");
  });

  it.each([
    "#access_token=",
    "#access_token=first&access_token=second",
    "#access_token=first&other=value",
    "#other=value",
    "#access_token=%E0%A4%A",
  ])("rejects malformed fragment %s while scrubbing it", (hash) => {
    setLocation(hash, "?view=compact");

    expect(bootstrapFragmentToken()).toBe(false);
    expect(getStoredToken()).toBeNull();
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/today?view=compact");
  });

  it("rejects and removes a query token without affecting unrelated query parameters", () => {
    setLocation("", "?view=compact&access_token=query-token&filter=open");

    expect(bootstrapFragmentToken()).toBe(false);
    expect(getStoredToken()).toBeNull();
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/today?view=compact&filter=open");
  });
});

describe("token storage", () => {
  beforeEach(() => sessionStorage.clear());

  it("stores and retrieves tokens from sessionStorage", () => {
    storeToken("my-token");
    expect(getStoredToken()).toBe("my-token");
    expect(hasStoredToken()).toBe(true);
  });

  it("clears tokens from sessionStorage", () => {
    storeToken("my-token");
    clearStoredToken();
    expect(getStoredToken()).toBeNull();
    expect(hasStoredToken()).toBe(false);
  });
});

describe("generateOperationId", () => {
  it("generates a valid UUID v4 string", () => {
    const id = generateOperationId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("generates unique IDs", () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateOperationId()));
    expect(ids.size).toBe(100);
  });
});

describe("mutation transport retries", () => {
  beforeEach(() => {
    sessionStorage.clear();
    storeToken("test-token");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("does not replay an unfenced mutation on a lost response", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("connection reset"));
    vi.stubGlobal("fetch", fetchMock);
    const body = { title: "Retry task", due_date: null };
    const operation = "11111111-1111-4111-8111-111111111111";
    await expect(createTask(body, operation)).rejects.toBeInstanceOf(NetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toMatchObject({ "Idempotency-Key": operation });
    expect(init.body).toBe(JSON.stringify(body));
  });

  it.each([
    ["no content", new Response(null, { status: 204 })],
    ["missing event", jsonResponse(200, {})],
    ["another save", jsonResponse(200, mutationEvent({ operation_id: "other" }))],
  ])("treats %s as an uncertain save before returning to the form", async (_name, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    await expect(createTask({ title: "Keep this" }, "my-save")).rejects.toBeInstanceOf(
      NetworkError,
    );
  });

  it("does not infer permission to replay an operator or provider effect", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("connection reset"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      authenticatedJson("/api/v1/plugins/community-policy", {
        method: "PUT",
        body: { enabled: false },
        retryNetwork: true,
      }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a fenced write single-shot so only its caller can replay it", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("connection lost"));
    vi.stubGlobal("fetch", fetchMock);
    const operation = "11111111-1111-4111-8111-111111111111";
    const epoch = "22222222-2222-4222-8222-222222222222";
    await expect(createTask({ title: "Keep my draft" }, operation, epoch)).rejects.toBeInstanceOf(
      NetworkError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({
      "Idempotency-Key": operation,
      "X-Junban-Event-Epoch": epoch,
    });
  });

  it("does not retry an HTTP error envelope", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(422, {
        request_id: "request-id",
        error: {
          code: "validation_error",
          message: "Title is invalid",
          retryable: false,
          fields: { title: "required" },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createTask({ title: "", due_date: null }, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "validation_error",
      fields: { title: "required" },
      requestId: "request-id",
    } satisfies Partial<ApiError>);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("turns malformed HTTP errors into NetworkError without retrying or leaking bodies", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("<html>secret-token</html>", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createTask({ title: "Task", due_date: null }, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(NetworkError);
      expect(String(error)).not.toContain("secret-token");
      expect(String(error)).not.toContain("<html>");
      return true;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retains a newer bearer when an older request returns 401, and keeps it on 403", async () => {
    let deliver!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            deliver = resolve;
          }),
      )
      .mockResolvedValueOnce(
        jsonResponse(403, {
          request_id: "scope",
          error: { code: "scope_denied", message: "Scope is restricted", retryable: false },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const stale = listTasks();
    storeToken("replacement");
    deliver(
      jsonResponse(401, {
        request_id: "stale",
        error: { code: "unauthorized", message: "Rejected", retryable: false },
      }),
    );
    await expect(stale).rejects.toMatchObject({ status: 401 });
    expect(getStoredToken()).toBe("replacement");
    await expect(listTasks()).rejects.toMatchObject({ status: 403 });
    expect(getStoredToken()).toBe("replacement");
  });

  it("enforces the implicit deadline and external abort on JSON bodies after headers", async () => {
    vi.useFakeTimers();
    try {
      const stopped = vi.fn();
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init: RequestInit) =>
          Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  init.signal?.addEventListener("abort", () => {
                    stopped();
                    controller.error(init.signal?.reason);
                  });
                },
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          ),
        ),
      );
      const response = authenticatedJson("/api/v1/body", { timeoutMs: undefined });
      const rejected = expect(response).rejects.toThrow("Request timed out");
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
      await rejected;
      expect(stopped).toHaveBeenCalledTimes(1);

      const abort = new AbortController();
      const explicit = authenticatedJson("/api/v1/body", { signal: abort.signal });
      const cancelled = expect(explicit).rejects.toThrow("Request aborted");
      await Promise.resolve();
      abort.abort();
      await cancelled;
      expect(stopped).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("captures optional error details without treating them as retryable transport failures", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(409, {
        request_id: "req-2",
        error: {
          code: "conflict",
          message: "Conflict",
          retryable: false,
          details: { reason: "duplicate" },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const error = await createTask({ title: "Task" }, "11111111-1111-4111-8111-111111111111").catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      details: { reason: "duplicate" },
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports an ordinary write timeout without dispatching a second request", async () => {
    vi.useFakeTimers();
    const body = { title: "Hanging create" };
    const opId = "22222222-2222-4222-8222-222222222222";
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("expected abort signal"));
          return;
        }
        const onAbort = () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = createTask(body, opId);
    // Attach the handler before advancing the synthetic deadline.
    const expectation = expect(pending).rejects.toMatchObject({
      name: "NetworkError",
      message: "Request timed out",
      retryable: true,
      aborted: false,
    } satisfies Partial<NetworkError>);

    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
    await expectation;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const [, init] of fetchMock.mock.calls) {
      const requestInit = init as RequestInit;
      expect(requestInit.headers).toMatchObject({ "Idempotency-Key": opId });
      expect(requestInit.body).toBe(JSON.stringify(body));
    }

    vi.useRealTimers();
  });

  it("times out hanging parse/quick-entry calls as a retryable network error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("expected abort signal"));
          return;
        }
        const onAbort = () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = parseQuickEntry({ input: "buy milk p1" });
    const expectation = expect(pending).rejects.toMatchObject({
      name: "NetworkError",
      message: "Request timed out",
      retryable: true,
      aborted: false,
    } satisfies Partial<NetworkError>);

    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
    await expectation;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it("leaves the authenticated event stream unbounded by the ordinary request timeout", async () => {
    grantLiveReader();
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/v1/sync-state") return Promise.resolve(syncStateResponse());
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {
        /* intentionally never settles */
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const cleanup = subscribeToEvents(vi.fn(), vi.fn(), vi.fn());
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);

    // Far beyond DEFAULT_REQUEST_TIMEOUT_MS — stream must stay open.
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS * 4);
    expect(signal?.aborted).toBe(false);

    cleanup();
    expect(signal?.aborted).toBe(true);
    vi.useRealTimers();
  });
});

describe("endpoint request shapes", () => {
  beforeEach(() => {
    sessionStorage.clear();
    storeToken("test-token");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("lists tasks with view, filters, and clamped page limit", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        tasks: [],
        revision: 0,
        as_of_date: "2026-07-28",
        next_cursor: null,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listTasks({
      view: "today",
      project_id: "-",
      section_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      tag_ids: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      status: "pending,completed",
      limit: 500,
      cursor: "opaque-cursor",
      sort: "due_asc",
      overdue: true,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/tasks?");
    expect(url).toContain("view=today");
    expect(url).toContain("project_id=-");
    expect(url).toContain(
      "tag_ids=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa%2Cbbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    );
    expect(url).toContain("status=pending%2Ccompleted");
    expect(url).toContain("limit=100");
    expect(url).toContain("cursor=opaque-cursor");
    expect(url).toContain("overdue=true");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
  });

  it("omits client-generated ids from create bodies", async () => {
    const fetchMock = vi.fn(mutationReply);
    vi.stubGlobal("fetch", fetchMock);

    await createTask(
      { title: "No id", due_date: null, description: "x" },
      "11111111-1111-4111-8111-111111111111",
    );
    await createProject({ name: "Work", color: "#fff" }, "22222222-2222-4222-8222-222222222222");
    await createComment(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      { content: "Hello" },
      "33333333-3333-4333-8333-333333333333",
    );

    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
      expect(body).not.toHaveProperty("id");
    }
  });

  it("patches tasks, moves with explicit anchors, and posts nested bulk actions", async () => {
    const fetchMock = vi.fn(mutationReply);
    vi.stubGlobal("fetch", fetchMock);

    await patchTask(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      { title: "Updated", priority: null },
      "11111111-1111-4111-8111-111111111111",
    );
    await moveTask(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      {
        project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        section_id: null,
        parent_id: null,
        order: { after: { task_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } },
      },
      "22222222-2222-4222-8222-222222222222",
    );
    await bulkTasks(
      {
        task_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
        action: {
          type: "move",
          target: {
            project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            order: "keep",
          },
        },
      },
      "33333333-3333-4333-8333-333333333333",
    );
    await addRelation(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      { to_task_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "blocks" },
      "44444444-4444-4444-8444-444444444444",
    );
    await undoOperation(
      "55555555-5555-4555-8555-555555555555",
      "66666666-6666-4666-8666-666666666666",
    );
    await parseQuickEntry({ input: "Buy milk tomorrow #errands" });

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit).method,
      body: (init as RequestInit).body
        ? (JSON.parse(String((init as RequestInit).body)) as unknown)
        : undefined,
      headers: (init as RequestInit).headers as Record<string, string>,
    }));

    expect(calls[0]).toMatchObject({
      url: "/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      method: "PATCH",
      body: { title: "Updated", priority: null },
    });
    expect(calls[1]).toMatchObject({
      url: "/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/move",
      method: "POST",
      body: {
        order: { after: { task_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } },
      },
    });
    expect(calls[2]).toMatchObject({
      url: "/api/v1/tasks/actions",
      method: "POST",
      body: {
        action: {
          type: "move",
          target: { order: "keep" },
        },
      },
    });
    // Nested bulk shape must remain unknown-property-safe (no flattened fields).
    expect(calls[2]?.body).toEqual({
      task_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
      action: {
        type: "move",
        target: {
          project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          order: "keep",
        },
      },
    });
    expect(calls[3]).toMatchObject({
      url: "/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/relations",
      method: "POST",
    });
    expect(calls[4]).toMatchObject({
      url: "/api/v1/operations/55555555-5555-4555-8555-555555555555/undo",
      method: "POST",
      headers: expect.objectContaining({
        "Idempotency-Key": "66666666-6666-4666-8666-666666666666",
      }),
    });
    expect(calls[5]).toMatchObject({
      url: "/api/v1/parse/quick-entry",
      method: "POST",
      body: { input: "Buy milk tomorrow #errands" },
    });
    expect(calls[5]?.headers["Idempotency-Key"]).toBeUndefined();
  });
});

function grantLiveReader() {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
    },
  });
}

describe("event stream lifecycle", () => {
  beforeEach(() => {
    grantLiveReader();
    sessionStorage.clear();
    storeToken("test-token");
  });

  afterEach(() => vi.unstubAllGlobals());

  function streamResponse(chunks: string[]): Response {
    const encoder = new TextEncoder();
    let index = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }

  it("surfaces terminal authentication failures without reconnecting", async () => {
    const onReconnect = vi.fn();
    const onTerminal = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse())
        .mockResolvedValueOnce(jsonResponse(401, { error: "not used by stream parsing" })),
    );

    const cleanup = subscribeToEvents(vi.fn(), onReconnect, onTerminal);

    await vi.waitFor(() => {
      expect(onTerminal).toHaveBeenCalledWith({
        kind: "authentication",
        message: "Event stream authentication failed.",
      });
    });
    expect(onReconnect).not.toHaveBeenCalled();
    cleanup();
  });

  it("surfaces a non-stream response as a terminal protocol error", async () => {
    const onReconnect = vi.fn();
    const onTerminal = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse())
        .mockResolvedValueOnce(
          new Response("not an event stream", { headers: { "content-type": "application/json" } }),
        ),
    );

    const cleanup = subscribeToEvents(vi.fn(), onReconnect, onTerminal);

    await vi.waitFor(() => {
      expect(onTerminal).toHaveBeenCalledWith({
        kind: "protocol",
        message: "Event stream returned an invalid response.",
      });
    });
    expect(onReconnect).not.toHaveBeenCalled();
    cleanup();
  });

  it("aborts an in-flight connection on cleanup", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        if (url === "/api/v1/sync-state") return Promise.resolve(syncStateResponse());
        signal = init.signal as AbortSignal;
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      }),
    );

    const cleanup = subscribeToEvents(vi.fn(), vi.fn(), vi.fn());
    await vi.waitFor(() => expect(signal).toBeDefined());
    cleanup();
    expect(signal?.aborted).toBe(true);
  });

  it("recovers from 503 and EOF, then cancels the active body on unsubscribe", async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(syncStateResponse())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(streamResponse([]))
      .mockResolvedValueOnce(
        new Response(new ReadableStream<Uint8Array>({ cancel: cancelled }), {
          headers: { "content-type": "text/event-stream" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const onTerminal = vi.fn();
    const onConnected = vi.fn();
    const stop = subscribeToEvents(vi.fn(), vi.fn(), onTerminal, 0, undefined, { onConnected });
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onConnected).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(onTerminal).not.toHaveBeenCalled();
      stop();
      expect(cancelled).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("reopens at the same cursor when handling a resync marker fails", async () => {
    vi.useFakeTimers();
    const marker = mutationEvent({
      event_type: "sync.resync_required",
      revision: 12,
      primary: null,
      snapshot: null,
    }).event;
    const frames = `id: 12\ndata: ${JSON.stringify(marker)}\n\n`;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(syncStateResponse(12))
      .mockResolvedValueOnce(streamResponse([frames]))
      .mockResolvedValueOnce(streamResponse([frames]));
    vi.stubGlobal("fetch", fetchMock);
    const onResync = vi
      .fn()
      .mockRejectedValueOnce(new Error("snapshot failed"))
      .mockResolvedValueOnce(undefined);
    const onCheckpoint = vi.fn();
    const stop = subscribeToEvents(vi.fn(), vi.fn(), vi.fn(), 10, onResync, { onCheckpoint });
    try {
      await vi.advanceTimersByTimeAsync(1_100);
      expect(onResync).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[2]?.[0]).toContain("since=10");
      expect(onCheckpoint.mock.calls.map(([, revision]) => revision)).toEqual([10, 12]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("parses committed envelopes, dedupes by revision, and sends Last-Event-ID on reconnect", async () => {
    vi.useFakeTimers();
    const onEvent = vi.fn();
    const onReconnect = vi.fn();
    const onResync = vi.fn();
    const eventPayload = {
      revision: 3,
      operation_id: "11111111-1111-4111-8111-111111111111",
      event_type: "task.updated",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: { task_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] },
      resync: { tasks: false, catalog: false, settings: false },
      primary: { resource_type: "task", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      snapshot: null,
    };
    const duplicate = { ...eventPayload };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(syncStateResponse())
      .mockResolvedValueOnce(
        streamResponse([
          `id: 3\nevent: revision\ndata: ${JSON.stringify(eventPayload)}\n\n`,
          `id: 3\nevent: revision\ndata: ${JSON.stringify(duplicate)}\n\n`,
        ]),
      )
      .mockImplementationOnce(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetchMock);

    const cleanup = subscribeToEvents(onEvent, onReconnect, vi.fn(), 2, onResync);

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
    const firstEvent = onEvent.mock.calls[0]?.[0] as SseEvent | undefined;
    expect(firstEvent?.data.revision).toBe(3);

    await vi.waitFor(() => expect(onReconnect).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const secondCall = fetchMock.mock.calls[2];
    expect(secondCall).toBeDefined();
    const secondInit = secondCall![1] as RequestInit;
    const secondHeaders = secondInit.headers as Record<string, string>;
    expect(secondHeaders["Last-Event-ID"]).toBe("3");
    expect(String(secondCall![0])).toContain("since=3");
    expect(String(secondCall![0])).toContain("event_epoch=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    cleanup();
    vi.useRealTimers();
  });

  it("handles one 409 with authoritative resync and reconnects using the new epoch", async () => {
    const secondStream = new ReadableStream<Uint8Array>({
      start() {
        // Keep the reconnected stream open until cleanup.
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(syncStateResponse(8, "11111111-1111-4111-8111-111111111111"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "event_reset_required" } }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(syncStateResponse(3, "22222222-2222-4222-8222-222222222222"))
      .mockResolvedValueOnce(
        new Response(secondStream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const onReconnect = vi.fn();
    const onResync = vi.fn(async () => undefined);

    const cleanup = subscribeToEvents(vi.fn(), onReconnect, vi.fn(), 8, onResync);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

    expect(onResync).toHaveBeenCalledTimes(1);
    expect(onResync).toHaveBeenCalledWith(
      { tasks: true, catalog: true, settings: true },
      "event_reset_required",
    );
    expect(onReconnect).not.toHaveBeenCalled();
    const reconnectCall = fetchMock.mock.calls[3];
    expect(reconnectCall).toBeDefined();
    expect(String(reconnectCall![0])).toContain("event_epoch=22222222-2222-4222-8222-222222222222");
    expect(String(reconnectCall![0])).toContain("since=3");
    const reconnectInit = reconnectCall![1] as RequestInit;
    expect((reconnectInit.headers as Record<string, string>)["Last-Event-ID"]).toBe("3");
    cleanup();
  });

  it("fails closed without advancing when the 409 authoritative resync fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(syncStateResponse(8, "11111111-1111-4111-8111-111111111111"))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(syncStateResponse(3, "22222222-2222-4222-8222-222222222222"));
    vi.stubGlobal("fetch", fetchMock);
    const onReconnect = vi.fn();
    const onTerminal = vi.fn();
    const onResync = vi.fn(async () => {
      throw new Error("snapshot failed");
    });

    const cleanup = subscribeToEvents(vi.fn(), onReconnect, onTerminal, 8, onResync);
    await vi.waitFor(() =>
      expect(onTerminal).toHaveBeenCalledWith({
        kind: "protocol",
        message: "Event stream reset could not converge.",
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onResync).toHaveBeenCalledTimes(1);
    expect(onReconnect).not.toHaveBeenCalled();
    cleanup();
  });

  it("treats sync.resync_required and unknown event types as resync, not fatal", async () => {
    const onEvent = vi.fn();
    const onCommit = vi.fn();
    const onTerminal = vi.fn();
    const onResync = vi.fn();
    const resyncEvent = {
      revision: 4,
      operation_id: "00000000-0000-0000-0000-000000000000",
      event_type: "sync.resync_required",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: {},
      resync: { tasks: true, catalog: true, settings: false },
    };
    const unknownEvent = {
      revision: 5,
      operation_id: "11111111-1111-4111-8111-111111111111",
      event_type: "future.capability",
      occurred_at: "2026-07-28T00:00:01Z",
      affected: {},
      resync: { tasks: true, catalog: false, settings: false },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse())
        .mockResolvedValueOnce(
          streamResponse([
            `id: 4\ndata: ${JSON.stringify(resyncEvent)}\n\n`,
            `id: 5\ndata: ${JSON.stringify(unknownEvent)}\n\n`,
          ]),
        ),
    );

    const cleanup = subscribeToEvents(onEvent, vi.fn(), onTerminal, 0, onResync, { onCommit });

    await vi.waitFor(() => expect(onResync).toHaveBeenCalledTimes(2));
    expect(onResync).toHaveBeenNthCalledWith(
      1,
      { tasks: true, catalog: true, settings: true },
      "sync.resync_required",
    );
    expect(onResync).toHaveBeenNthCalledWith(
      2,
      { tasks: true, catalog: false, settings: false },
      "unknown_event_type",
    );
    expect(onEvent).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(unknownEvent, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(onTerminal).not.toHaveBeenCalled();
    cleanup();
  });

  it("hands a time block event to its views instead of resyncing every view", async () => {
    const onEvent = vi.fn();
    const onResync = vi.fn();
    const blockEvent = {
      revision: 1,
      operation_id: "22222222-2222-4222-8222-222222222222",
      event_type: "time_block.created",
      occurred_at: "2026-07-28T00:00:00Z",
      affected: { time_block_ids: ["33333333-3333-4333-8333-333333333333"] },
      resync: { tasks: false, catalog: false, settings: false },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse())
        .mockResolvedValueOnce(streamResponse([`id: 1\ndata: ${JSON.stringify(blockEvent)}\n\n`])),
    );

    const cleanup = subscribeToEvents(onEvent, vi.fn(), vi.fn(), 0, onResync);

    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ data: blockEvent })),
    );
    expect(onResync).not.toHaveBeenCalled();
    cleanup();
  });

  describe("finite follower reads", () => {
    let stop: (() => void) | undefined;
    const headers = { "content-type": "text/event-stream", "x-junban-page": "end" };
    const frame = `data: ${JSON.stringify(mutationEvent().event)}\n\n`;

    beforeEach(() => {
      vi.stubGlobal("navigator", {});
      vi.useFakeTimers();
      // Native AbortSignal.timeout uses the host clock, not Vitest's clock.
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
        return controller.signal;
      });
    });
    afterEach(() => {
      stop?.();
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it("applies a 2 MiB page received over 20 seconds of steady progress", async () => {
      let writer!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start: (c) => (writer = c) });
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(syncStateResponse())
          .mockResolvedValueOnce(new Response(body, { headers })),
      );
      const applied = vi.fn();
      const reconnect = vi.fn();
      stop = subscribeToEvents(applied, reconnect, vi.fn());
      const event = mutationEvent().event;
      event.snapshot.task.description = "x".repeat(2 * 1024 * 1024 - frame.length);
      const page = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
      for (let offset = 0; offset < page.length; offset += page.length / 4) {
        await vi.advanceTimersByTimeAsync(5000);
        expect(reconnect).not.toHaveBeenCalled();
        writer.enqueue(page.subarray(offset, offset + page.length / 4));
      }
      writer.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(applied).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
    });

    it("discards a stalled page and retries from the last applied revision", async () => {
      const cancel = vi.fn();
      let writer!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start: (c) => (writer = c), cancel });
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse())
        .mockResolvedValueOnce(new Response(body, { headers }))
        .mockResolvedValueOnce(new Response(frame, { headers }));
      vi.stubGlobal("fetch", fetch);
      const applied = vi.fn();
      stop = subscribeToEvents(applied, vi.fn(), vi.fn());
      await vi.advanceTimersByTimeAsync(5000);
      writer.enqueue(new TextEncoder().encode(frame));
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS - 1);
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(cancel).toHaveBeenCalledOnce();
      expect(applied).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(String(fetch.mock.calls[2]?.[0])).toContain("since=0");
      expect(applied).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "1" }));
    });

    it("announces the first successful follower page of each epoch exactly once", async () => {
      const original = "11111111-1111-4111-8111-111111111111";
      const restored = "22222222-2222-4222-8222-222222222222";
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse(8, original))
        .mockResolvedValueOnce(new Response("", { headers }))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(syncStateResponse(0, restored))
        .mockResolvedValueOnce(new Response(frame, { headers }))
        .mockResolvedValueOnce(new Response("", { headers }));
      vi.stubGlobal("fetch", fetch);
      let epoch = "";
      const opened: string[] = [];
      const reconnect = vi.fn();
      const terminal = vi.fn();
      stop = subscribeToEvents(vi.fn(), reconnect, terminal, 8, vi.fn(), {
        onEpoch: (next) => {
          epoch = next;
        },
        onConnected: () => opened.push(epoch),
      });

      await vi.advanceTimersByTimeAsync(2000);
      expect(fetch.mock.calls[5]?.[0]).toContain(`event_epoch=${restored}&since=1`);
      expect(terminal).not.toHaveBeenCalled();
      expect(reconnect).not.toHaveBeenCalled();
      expect(opened).toEqual([original, restored]);
    });

    it("keeps following the resampled epoch after the next header wait times out", async () => {
      const epoch = "22222222-2222-4222-8222-222222222222";
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(syncStateResponse(8))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(syncStateResponse(0, epoch))
        .mockImplementationOnce(
          (_url, { signal }: RequestInit) =>
            new Promise<Response>((_, reject) => {
              signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
            }),
        )
        .mockResolvedValueOnce(new Response(frame, { headers }));
      vi.stubGlobal("fetch", fetch);
      const applied = vi.fn();
      const terminal = vi.fn();
      stop = subscribeToEvents(applied, vi.fn(), terminal, 8, vi.fn());
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS + 1000);
      expect(terminal).not.toHaveBeenCalled();
      expect(String(fetch.mock.calls[4]?.[0])).toContain(`event_epoch=${epoch}&since=0`);
      expect(applied).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
    });
  });

  it("finishes a follower response before an event handler needs its connection for a read", async () => {
    vi.stubGlobal("navigator", {}); // No Web Locks: every tab must use finite pages.
    let releaseSlot!: () => void;
    const available = new Promise<void>((resolve) => {
      releaseSlot = resolve;
    });
    let sent = false;
    const event = mutationEvent().event;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) {
            controller.close();
            releaseSlot();
          } else {
            sent = true;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          }
        },
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/v1/sync-state") return syncStateResponse();
        if (url.includes("browser=snapshot"))
          return new Response(body, {
            headers: {
              "Content-Type": "text/event-stream",
              "x-junban-page": "end",
              "x-junban-instance": "owner",
            },
          });
        throw new Error("An unbounded subscription is not available");
      }),
    );
    const applied = vi.fn();
    const stop = subscribeToEvents(
      async ({ data }) => {
        await available;
        applied(data.operation_id);
      },
      vi.fn(),
      vi.fn(),
    );
    try {
      await vi.waitFor(() => expect(applied).toHaveBeenCalledWith(event.operation_id));
    } finally {
      stop();
      releaseSlot();
    }
  });

  it("drops the old response on credential replacement and resyncs using the new bearer", async () => {
    const cancelled = vi.fn();
    const onResync = vi.fn();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === "/api/v1/sync-state") return syncStateResponse();
        calls.push(new Headers(init.headers).get("Authorization")!);
        return new Response(new ReadableStream({ cancel: cancelled }), {
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );
    const stop = subscribeToEvents(vi.fn(), vi.fn(), vi.fn(), 0, onResync);
    try {
      await vi.waitFor(() => expect(calls).toEqual(["Bearer test-token"]));
      storeToken("replacement");
      await vi.waitFor(() => expect(calls).toEqual(["Bearer test-token", "Bearer replacement"]));
      expect(cancelled).toHaveBeenCalledTimes(1);
      expect(onResync).toHaveBeenCalledWith(
        { tasks: true, catalog: true, settings: true },
        "stream_restarted",
      );
    } finally {
      stop();
    }
  });
});

describe("Phase 3 endpoint request shapes", () => {
  beforeEach(() => {
    sessionStorage.clear();
    storeToken("test-token");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("lists calendar tasks with civil range and optional project filter", async () => {
    const body = { revision: 3, tasks: [] };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, body));
    vi.stubGlobal("fetch", fetchMock);

    const result = await listCalendarTasks({
      from: "2026-07-01",
      to: "2026-07-31",
      project_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });

    expect(result).toEqual(body);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "/api/v1/calendar/tasks?from=2026-07-01&to=2026-07-31&project_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
  });

  it("surfaces calendar range errors through ApiError without retrying", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(422, {
        request_id: "req-cal",
        error: {
          code: "RESULT_LIMIT_EXCEEDED",
          message: "Calendar range exceeds 42 days.",
          retryable: false,
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(listCalendarTasks({ from: "2026-07-01", to: "2026-09-01" })).rejects.toMatchObject(
      {
        name: "ApiError",
        code: "RESULT_LIMIT_EXCEEDED",
        status: 422,
        retryable: false,
        requestId: "req-cal",
      } satisfies Partial<ApiError>,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires a full stats payload shape from the server", async () => {
    const body = {
      revision: 2,
      from: "2026-07-17",
      to: "2026-07-23",
      days: [{ date: "2026-07-23", completions: 3, creations: 1, completion_minutes: 90 }],
      current_streak_days: 7,
      estimate_accuracy_percent: 88,
      estimate_accuracy_samples: 14,
      total_completion_minutes: 1500,
      total_completions: 15,
      total_creations: 4,
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, body));
    vi.stubGlobal("fetch", fetchMock);

    const result = await getStats({ from: "2026-07-17", to: "2026-07-23" });
    expect(result).toEqual(body);
    expect(Array.isArray(result.days)).toBe(true);
    expect(result.days[0]).toMatchObject({
      date: "2026-07-23",
      completions: 3,
      creations: 1,
      completion_minutes: 90,
    });
    expect(result).toHaveProperty("current_streak_days", 7);
    expect(result).toHaveProperty("total_completions", 15);
  });

  it("uses Rust's default Sunday week start for weekly review", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { revision: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    await getWeeklyReview();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/planning/weekly");
  });

  it("reads planning, temporal settings, stats, and dopamine menu", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          revision: 1,
          capacity_minutes: 480,
          estimated_total_minutes: 0,
          focus_task_ids: [],
          focus_tasks: [],
          overdue_task_ids: [],
          overdue_tasks: [],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          capacity_minutes: 480,
          eat_the_frog_enabled: false,
          nudges_enabled: true,
          task_jar_enabled: false,
          time_zone: "UTC",
          week_start: "sunday",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          revision: 2,
          from: "2026-07-17",
          to: "2026-07-23",
          days: [],
          current_streak_days: 0,
          estimate_accuracy_samples: 0,
          total_completion_minutes: 0,
          total_completions: 0,
          total_creations: 0,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { revision: 1, task_ids: [], tasks: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await getDailyPlan();
    await getTemporalSettings();
    await getStats({ from: "2026-07-17", to: "2026-07-23" });
    await getDopamineMenu();

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/planning/daily");
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/v1/settings/temporal");
    expect(fetchMock.mock.calls[2]![0]).toBe("/api/v1/stats?from=2026-07-17&to=2026-07-23");
    expect(fetchMock.mock.calls[3]![0]).toBe("/api/v1/motivation/dopamine-menu");
  });

  it("keeps a reviewed block retryable until the same operation is confirmed", async () => {
    const id = generateOperationId();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(201, mutationEvent()))
      .mockResolvedValueOnce(jsonResponse(201, mutationEvent({ operation_id: id })));
    vi.stubGlobal("fetch", fetchMock);
    const preview = {
      revision: 1,
      event_epoch: "epoch",
      unplaced_tasks: 0,
      unplaced_minutes: 0,
      proposed_blocks: [
        {
          task_id: "task",
          title: "Review",
          date: "2027-01-15",
          start: "09:00",
          end: "10:00",
          time_zone: "UTC",
          estimated_minutes: 60,
        },
      ],
    };
    const apply = () => applyScheduledBlock(preview, 0, id);
    await expect(apply()).rejects.toBeInstanceOf(NetworkError);
    await expect(apply()).rejects.toBeInstanceOf(NetworkError);
    await expect(apply()).resolves.toHaveProperty("event.operation_id", id);
  });

  it("creates time blocks and replans with idempotency keys", async () => {
    const fetchMock = vi.fn(mutationReply);
    vi.stubGlobal("fetch", fetchMock);

    await createTimeBlock(
      {
        title: "Deep work",
        date: "2026-07-23",
        start: "09:00",
        end: "10:00",
      },
      "11111111-1111-4111-8111-111111111111",
    );
    await replanTimeBlocks(
      {
        action: "move_to_today",
        expected_as_of_date: "2026-07-24",
        expected_candidate_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
      },
      "22222222-2222-4222-8222-222222222222",
    );
    await appendTimeSlotTask(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      { task_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      "33333333-3333-4333-8333-333333333333",
    );

    const createCall = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(createCall[0]).toBe("/api/v1/time-blocks");
    expect(createCall[1].method).toBe("POST");
    expect(createCall[1].headers).toMatchObject({
      Authorization: "Bearer test-token",
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(createCall[1].body))).toEqual({
      title: "Deep work",
      date: "2026-07-23",
      start: "09:00",
      end: "10:00",
    });

    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toBe(
      "/api/v1/time-blocks/replan",
    );
    expect((fetchMock.mock.calls[2] as [string, RequestInit])[0]).toBe(
      "/api/v1/time-slots/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/tasks",
    );
  });

  it("loads the server-derived replan preview", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        as_of_date: "2026-07-24",
        candidate_ids: [],
        time_blocks: [],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await previewReplanTimeBlocks();
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/time-blocks/replan/preview");
  });

  it("lists time blocks by civil range", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, { revision: 1, time_blocks: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await listTimeBlocks({ from: "2026-07-20", to: "2026-07-26" });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/time-blocks?from=2026-07-20&to=2026-07-26");
  });

  it("reschedules and dismisses task reminders with idempotency keys", async () => {
    const fetchMock = vi.fn(mutationReply);
    vi.stubGlobal("fetch", fetchMock);

    await rescheduleReminder(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      { remind_at: "2026-12-15T15:00:00.000Z" },
      "11111111-1111-4111-8111-111111111111",
    );
    await dismissReminder(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "22222222-2222-4222-8222-222222222222",
    );

    const [rescheduleUrl, rescheduleInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(rescheduleUrl).toBe(
      "/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/reminders/reschedule",
    );
    expect(rescheduleInit.headers).toMatchObject({
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
    });
    expect(JSON.parse(String(rescheduleInit.body))).toEqual({
      remind_at: "2026-12-15T15:00:00.000Z",
    });

    const [dismissUrl, dismissInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(dismissUrl).toBe("/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/reminders/dismiss");
    expect(dismissInit.headers).toMatchObject({
      "Idempotency-Key": "22222222-2222-4222-8222-222222222222",
    });
  });

  it("lists reminders and runs control-plane lease/claim/settle without idempotency keys", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { reminders: [] }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          fence_term: "fence-1",
          expires_at: "2026-07-23T10:31:30Z",
          updated_at: "2026-07-23T10:30:00Z",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { reminders: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await listTaskReminders("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await acquireReminderLease({ lease_secs: 90 });
    await claimDueReminders({ fence_term: "fence-1", limit: 20 });
    await settleReminderDelivered({
      fence_term: "fence-1",
      claim_attempt: 1,
      channel: "in_app",
      remind_at: "2026-07-23T10:30:00Z",
      task_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });

    expect(fetchMock.mock.calls[0]![0]).toBe(
      "/api/v1/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/reminders",
    );

    const [, leaseInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(leaseInit.headers).not.toHaveProperty("Idempotency-Key");
    expect(JSON.parse(String(leaseInit.body))).toEqual({ lease_secs: 90 });

    const [, claimInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(claimInit.headers).not.toHaveProperty("Idempotency-Key");

    const [settleUrl, settleInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(settleUrl).toBe("/api/v1/reminders/settle/delivered");
    expect(settleInit.headers).not.toHaveProperty("Idempotency-Key");
  });
});

describe("Phase 4 endpoint request shapes", () => {
  beforeEach(() => {
    sessionStorage.clear();
    storeToken("test-token");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("reads and patches settings", async () => {
    const settingsBody = {
      appearance: {
        theme: "dark",
        accent: "#3b82f6",
        density: "comfortable",
        font_size: "medium",
        font_family: "outfit",
        reduced_motion: false,
      },
      date_time: {
        week_start: "sunday",
        calendar_default: "week",
        date_format: "iso",
        time_format: "h24",
      },
      task_defaults: {
        default_priority: null,
        default_view: "today",
        default_estimated_minutes: null,
        confirm_before_delete: true,
      },
      notifications: {
        channels: ["in_app"],
        sound_enabled: true,
        volume_percent: 70,
        task_completed_sound: true,
        task_created_sound: true,
        task_deleted_sound: true,
        reminder_sound: true,
      },
      features: {
        nudges_enabled: true,
        eat_the_frog_enabled: false,
        task_jar_enabled: false,
        focus_mode_enabled: true,
        daily_planning_enabled: true,
        weekly_review_enabled: true,
      },
      planning: {
        capacity_minutes: 480,
        work_hours: null,
        nudge_rules: [],
      },
      keyboard_shortcuts: [{ action: "quick-add", chord: "cmd+k" }],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, settingsBody))
      .mockResolvedValueOnce(jsonResponse(200, mutationEvent({ event_type: "settings.updated" })));
    vi.stubGlobal("fetch", fetchMock);

    await getSettings();
    await patchSettings(
      {
        appearance: {
          theme: "dark",
          accent: "#3b82f6",
          density: "comfortable",
          font_size: "medium",
          font_family: "outfit",
          reduced_motion: false,
        },
      },
      "11111111-1111-4111-8111-111111111111",
    );

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/settings");
    const patchCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(patchCall[0]).toBe("/api/v1/settings");
    expect(patchCall[1].method).toBe("PATCH");
    expect(patchCall[1].headers).toMatchObject({
      Authorization: "Bearer test-token",
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
      "Content-Type": "application/json",
    });
  });

  it("previews and applies imports", async () => {
    const preview = {
      format: "json",
      content_fingerprint: "abc",
      drafts: [],
      project_names: [],
      tag_names: [],
      warnings: [],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, preview))
      .mockImplementationOnce(mutationReply);
    vi.stubGlobal("fetch", fetchMock);

    await previewImport({ format: "json", content: "[]" });
    await applyImport(
      { format: "json", content: "[]", fingerprint: "abc" },
      "22222222-2222-4222-8222-222222222222",
      "original-epoch",
    );

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/imports/preview");
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe("POST");
    const applyCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(applyCall[0]).toBe("/api/v1/imports/apply");
    expect(applyCall[1].headers).toMatchObject({
      "Idempotency-Key": "22222222-2222-4222-8222-222222222222",
      "X-Junban-Event-Epoch": "original-epoch",
    });
  });

  it("exports tasks and creates backups as download artifacts", async () => {
    const exportResponse = new Response("title\nA", {
      status: 200,
      headers: {
        "content-type": "text/csv",
        "content-disposition": 'attachment; filename="tasks.csv"',
      },
    });
    const backupBytes = new Uint8Array([1, 2, 3]);
    const backupResponse = new Response(backupBytes, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="junban.junban-backup"',
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(exportResponse)
      .mockResolvedValueOnce(backupResponse);
    vi.stubGlobal("fetch", fetchMock);

    const exported = await exportTasks({ format: "csv" });
    expect(exported.filename).toBe("tasks.csv");
    expect(exported.contentType).toContain("text/csv");
    expect(await exported.blob.text()).toBe("title\nA");

    const backup = await createBackup();
    expect(backup.filename).toBe("junban.junban-backup");
    expect(backup.blob.size).toBe(3);
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/exports/tasks?format=csv");
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/v1/backup");
  });

  it("checks the selected file without a restore or a success receipt from any other status", async () => {
    const file = new File(["same bytes"], "selected.junban-backup");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(200, { restart_required: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(validateBackup(file)).resolves.toBeUndefined();
    await expect(validateBackup(file)).rejects.toThrow();
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("/api/v1/backup/validate");
      expect(init.body).toBe(file);
    }
  });

  it("does not replay a restore if the response is lost", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("connection lost"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(restoreBackup(new Blob(["backup"]))).rejects.toBeInstanceOf(NetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores backups, manages hosts, rotates tokens, and clears diagnostics", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { restart_required: true }))
      .mockResolvedValueOnce(jsonResponse(200, { hosts: ["a.example"] }))
      .mockResolvedValueOnce(jsonResponse(200, { hosts: ["a.example", "b.example"] }))
      .mockResolvedValueOnce(jsonResponse(200, { token: "new-token-value" }))
      .mockResolvedValueOnce(jsonResponse(200, { entries: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const restore = await restoreBackup(new Blob([new Uint8Array([9])]));
    expect(restore.restart_required).toBe(true);
    const restoreCall = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(restoreCall[0]).toBe("/api/v1/backup/restore");
    expect(restoreCall[1].method).toBe("POST");
    expect(restoreCall[1].headers).toMatchObject({
      Authorization: "Bearer test-token",
      "Content-Type": "application/octet-stream",
    });

    await getHosts();
    await putHosts({ hosts: ["a.example", "b.example"] });
    const putCall = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(putCall[0]).toBe("/api/v1/hosts");
    expect(putCall[1].method).toBe("PUT");

    const rotated = await rotateToken("33333333-3333-4333-8333-333333333333");
    expect(rotated.token).toBe("new-token-value");
    const rotateCall = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(rotateCall[0]).toBe("/api/v1/auth/rotate");
    expect(rotateCall[1].headers).toMatchObject({
      "Idempotency-Key": "33333333-3333-4333-8333-333333333333",
    });

    await getDiagnostics();
    await clearDiagnostics();
    expect(fetchMock.mock.calls[4]![0]).toBe("/api/v1/diagnostics");
    expect((fetchMock.mock.calls[5] as [string, RequestInit])[1].method).toBe("DELETE");
  });
});
