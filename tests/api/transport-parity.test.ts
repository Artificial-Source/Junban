import { Readable } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
  PostCommitDurabilityError,
} from "../../src/core/errors.js";
import {
  ApplicationOperationError,
  applicationMutationOptionsFromIdempotencyKey,
  RequestBodyTooLargeError,
} from "../../src/application/operations.js";
import { aiRoutes } from "../../src/api/ai.js";
import { operationErrorEnvelope } from "../../src/api/operation-error.js";
import { projectRoutes } from "../../src/api/projects.js";
import { reminderRoutes } from "../../src/api/reminders.js";
import { sectionRoutes } from "../../src/api/sections.js";
import { statsRoutes } from "../../src/api/stats.js";
import { tagRoutes } from "../../src/api/tags.js";
import { taskRoutes } from "../../src/api/tasks.js";
import { templateRoutes } from "../../src/api/templates.js";
import {
  createDirectApplicationOperations,
  createDirectMutationGateway,
} from "../../src/ui/api/direct-services.js";
import { registerRoutes } from "../../vite-api-routes/index.js";
import { DEFAULT_JSON_BODY_LIMIT_BYTES } from "../../vite-api-routes/types.js";
import { generateOperationIdentity } from "../../src/utils/ids.js";
import { createReceiptStorage } from "../helpers/receipt-storage.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../../src/storage/operation-receipt-retention.js";
import { CompleteBackupRuntimeBarrier } from "../../src/application/complete-backup-runtime.js";

function reminderLease(ownerId = "delivery-owner") {
  return {
    scope: "global" as const,
    ownerId,
    expiresAt: "2026-07-13T10:01:30.000Z",
    createdAt: "2026-07-13T10:00:00.000Z",
    updatedAt: "2026-07-13T10:00:00.000Z",
  };
}

function reminderOccurrence() {
  return {
    id: "task%2Fone@2026-07-13T10:00:00.000Z",
    taskId: "task/one",
    scheduledAt: "2026-07-13T10:00:00.000Z",
    status: "claimed" as const,
    claimOwner: "delivery-owner",
    claimExpiresAt: "2026-07-13T10:01:30.000Z",
    attempts: 1,
    nextAttemptAt: "2026-07-13T10:00:00.000Z",
    deliveredAt: null,
    deliveredChannel: null,
    lastError: null,
    createdAt: "2026-07-13T10:00:00.000Z",
    updatedAt: "2026-07-13T10:00:00.000Z",
  };
}

function structuredIdentityAt(issuedAt: number): string {
  return `junban-1.${issuedAt.toString(36)}.${"A".repeat(21)}`;
}

function maximalTransportTask() {
  const timestamp = "2026-07-14T12:00:00.000Z";
  return {
    id: "legacy-transport-task",
    title: "Legacy transport task",
    description: null,
    status: "pending" as const,
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function oversizedCompletionUndoTasks() {
  const description = "d".repeat(10_000);
  return Array.from({ length: 4_000 }, (_, index) => ({
    id: index === 0 ? "oversized-root" : `oversized-child-${index}`,
    title: `Task ${index}`,
    description,
    status: "pending",
    completedAt: null,
    updatedAt: "2026-07-14T12:00:00.000Z",
    parentId: index === 0 ? null : "oversized-root",
    recurrence: null,
    tags: [],
  }));
}

function overLimitCompletionTasks() {
  return Array.from({ length: 15_001 }, (_, index) => ({
    id: index === 0 ? "over-limit-root" : `over-limit-child-${index}`,
    title: `Task ${index}`,
    description: null,
    status: "pending",
    completedAt: null,
    updatedAt: "2026-07-14T12:00:00.000Z",
    parentId: index === 0 ? null : "over-limit-root",
    recurrence: null,
    tags: [],
  }));
}

function overLimitDeleteReceipt() {
  const timestamp = "2026-07-14T12:00:00.000Z";
  const taskRows = Array.from({ length: 15_001 }, (_, index) => ({
    id: index === 0 ? "over-limit-delete-root" : `over-limit-delete-child-${index}`,
    title: `Task ${index}`,
    description: null,
    status: "pending" as const,
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    creationIdentity: null,
    creationFingerprint: null,
    parentId: index === 0 ? null : "over-limit-delete-root",
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: index,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  return {
    tasks: [],
    deleteDelta: {
      taskRows,
      tags: [],
      taskTags: [],
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    },
  };
}

interface ContractResponse {
  status: number;
  body?: unknown;
}

interface ContractRequest {
  method: string;
  path: string;
  body?: unknown;
  rawBody?: string;
  /** Test-only raw transport chunks for Hono and Vite body-reader parity. */
  bodyChunks?: Buffer[];
  idempotencyKey?: string | string[];
  direct: (operations: ReturnType<typeof createDirectApplicationOperations>) => Promise<unknown>;
  successStatus?: number;
}

function createServices() {
  const task = { id: "task-1", title: "Parity task", status: "pending" };
  const importedTasks: Array<Record<string, unknown>> = [];
  const deleteDelta = {
    taskRows: [],
    tags: [],
    taskTags: [],
    comments: [],
    activity: [],
    relations: [],
    reminderOccurrences: [],
  };
  const singleDeleteReceipt = { tasks: [task], deleteDelta };
  const bulkDeleteReceipt = { tasks: [task], deleteDelta };
  return {
    taskService: {
      list: vi.fn().mockResolvedValue([task]),
      create: vi.fn().mockResolvedValue(task),
      get: vi.fn(async (id: string) => (id === "missing" ? null : task)),
      update: vi
        .fn()
        .mockResolvedValue({ ...task, updateDelta: { changedTasks: [], reminderOccurrences: [] } }),
      complete: vi.fn().mockResolvedValue({
        ...task,
        completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
      }),
      previewDelete: vi.fn(async (ids: string[]) =>
        ids.includes(task.id) ? singleDeleteReceipt : bulkDeleteReceipt,
      ),
      delete: vi.fn(async (_id: string, validate?: (value: unknown) => void) => {
        validate?.(singleDeleteReceipt);
        return singleDeleteReceipt;
      }),
      completeMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(async (_ids: string[], validate?: (value: unknown) => void) => {
        validate?.(bulkDeleteReceipt);
        return bulkDeleteReceipt;
      }),
      undoCompletion: vi.fn(async (_delta, validateResult?: (tasks: unknown[]) => void) => {
        const result = [task];
        validateResult?.(result);
        return result;
      }),
      previewUndoUpdate: vi.fn(
        async (delta: { changedTasks: Array<{ id: string; before: unknown }> }) => [
          ...new Map(delta.changedTasks.map((entry) => [entry.id, entry.before])).values(),
        ],
      ),
      undoUpdate: vi.fn().mockResolvedValue([task]),
      previewUndoDelete: vi.fn().mockResolvedValue([task]),
      undoDelete: vi.fn().mockResolvedValue([task]),
      listAllRelations: vi.fn().mockResolvedValue([]),
      addRelation: vi.fn().mockResolvedValue(undefined),
      removeRelation: vi.fn().mockResolvedValue(undefined),
    },
    projectService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "project-1", name: "Work" }),
      update: vi.fn(),
      delete: vi.fn(),
    },
    tagService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "tag-1", name: "urgent", color: "#fff" }),
      delete: vi.fn(),
    },
    sectionService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "section-1", projectId: "project-1", name: "Now" }),
      update: vi.fn(),
      delete: vi.fn(),
      reorder: vi.fn(),
    },
    templateService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "template-1", name: "Review", title: "Review" }),
      update: vi.fn(),
      delete: vi.fn(),
      instantiate: vi.fn(),
    },
    statsService: {
      getStats: vi.fn().mockResolvedValue([{ date: "2026-07-12", tasksCompleted: 1 }]),
      getToday: vi.fn(),
    },
    reminderDeliveryService: {
      acquireOwner: vi.fn((ownerId: string) => ({ acquired: true, lease: reminderLease(ownerId) })),
      renewOwner: vi.fn((ownerId: string) => ({ acquired: true, lease: reminderLease(ownerId) })),
      releaseOwner: vi.fn(() => ({ released: true })),
      claimDue: vi.fn(() => ({ changes: 1, occurrences: [reminderOccurrence()] })),
      delivered: vi.fn((id: string, _ownerId: string, channel: string) => ({
        ...reminderOccurrence(),
        id,
        status: "delivered" as const,
        deliveredAt: "2026-07-13T10:00:01.000Z",
        deliveredChannel: channel,
      })),
      failed: vi.fn((id: string, _ownerId: string, error: string) => ({
        ...reminderOccurrence(),
        id,
        status: "pending" as const,
        claimOwner: null,
        claimExpiresAt: null,
        lastError: error,
      })),
      diagnostics: vi.fn(() => ({
        lease: null,
        occurrences: [],
        counts: { pending: 0, claimed: 0, delivered: 0, cancelled: 0 },
        dueCount: 0,
        nextDueAt: null,
      })),
    },
    aiConfigurationService: {
      read: vi.fn().mockResolvedValue({ provider: null, model: null, hasApiKey: false }),
      update: vi.fn().mockResolvedValue(undefined),
    },
    aiChatService: {
      switch: vi.fn(async (sessionId: string) => [{ role: "user", content: sessionId }]),
    },
    chatSessionService: {},
    aiMemoryService: {},
    aiProviderRegistry: { getAll: vi.fn(() => []) },
    storage: {
      ...createReceiptStorage(),
      runInTransaction: <T>(operation: () => T) => operation(),
      listProjects: vi.fn(() => []),
      listTags: vi.fn(() => []),
      getProjectByName: vi.fn(() => []),
      getTagByName: vi.fn(() => []),
      getTaskByCreationIdentity: vi.fn((identity: string) =>
        importedTasks.filter((candidate) => candidate.creationIdentity === identity),
      ),
      insertProject: vi.fn(),
      insertTag: vi.fn(),
      insertTask: vi.fn((row: Record<string, unknown>) => importedTasks.push(row)),
      insertTaskTag: vi.fn(),
      updateTask: vi.fn(),
      importedTasks,
    },
    eventBus: { emit: vi.fn() },
    completeBackupRuntime: new CompleteBackupRuntimeBarrier(),
    flush: vi.fn().mockResolvedValue(undefined),
  };
}

type Services = ReturnType<typeof createServices>;

function createHonoRequest(services: Services) {
  const app = new Hono();
  const defaultLimit = bodyLimit({ maxSize: DEFAULT_JSON_BODY_LIMIT_BYTES });
  const undoLimit = bodyLimit({ maxSize: OPERATION_RECEIPT_MAX_RESULT_BYTES });
  app.use("*", (context, next) =>
    /^\/api\/tasks\/(?:completion|update|delete)\/undo$/.test(context.req.path)
      ? undoLimit(context, next)
      : defaultLimit(context, next),
  );
  app.onError((error, c) => {
    const canonical =
      error instanceof HTTPException && error.status === 413
        ? new RequestBodyTooLargeError()
        : error;
    const mapped = operationErrorEnvelope(canonical);
    return c.json(mapped.body, mapped.status);
  });
  app.route("/api/tasks", taskRoutes(services as never));
  app.route("/api/reminders", reminderRoutes(services as never));
  app.route("/api/projects", projectRoutes(services as never));
  app.route("/api/tags", tagRoutes(services as never));
  app.route("/api/sections", sectionRoutes(services as never));
  app.route("/api/templates", templateRoutes(services as never));
  app.route("/api/stats", statsRoutes(services as never));
  app.route("/api/ai", aiRoutes(services as never));
  const apiNotFound = operationErrorEnvelope(
    new ApplicationOperationError("NOT_FOUND", "Not found"),
  );
  app.all("/api", (c) => c.json(apiNotFound.body, apiNotFound.status));
  app.all("/api/*", (c) => c.json(apiNotFound.body, apiNotFound.status));

  return async (request: ContractRequest): Promise<ContractResponse> => {
    const { method, path, body, rawBody, bodyChunks } = request;
    const headers = new Headers({ "Content-Type": "application/json" });
    if (request.idempotencyKey !== undefined) {
      for (const value of Array.isArray(request.idempotencyKey)
        ? request.idempotencyKey
        : [request.idempotencyKey]) {
        headers.append("Idempotency-Key", value);
      }
    }
    const response = bodyChunks
      ? await app.request(
          new Request(`http://localhost${path}`, {
            method,
            headers,
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                for (const chunk of bodyChunks) controller.enqueue(chunk);
                controller.close();
              },
            }),
            duplex: "half",
          } as RequestInit),
        )
      : await app.request(`http://localhost${path}`, {
          method,
          headers,
          ...(rawBody !== undefined
            ? { body: rawBody }
            : body === undefined
              ? {}
              : { body: JSON.stringify(body) }),
        });
    const text = await response.text();
    return { status: response.status, ...(text ? { body: JSON.parse(text) as unknown } : {}) };
  };
}

function createViteRequest(services: Services, getServices = async () => services as never) {
  type Handler = (
    req: Record<string, unknown>,
    res: Record<string, unknown>,
    next: (error?: unknown) => void,
  ) => unknown;
  const handlers: Handler[] = [];
  const server = {
    middlewares: { use: (handler: Handler) => handlers.push(handler) },
  } as never;
  registerRoutes(server, getServices);

  return async (request: ContractRequest): Promise<ContractResponse> => {
    const { method, path, body, rawBody, bodyChunks } = request;
    const req = Readable.from(
      bodyChunks ??
        (rawBody !== undefined
          ? [Buffer.from(rawBody)]
          : body === undefined
            ? []
            : [Buffer.from(JSON.stringify(body))]),
    ) as Record<string, unknown>;
    req.method = method;
    req.url = path;
    req.headers = {
      host: "localhost",
      "content-type": "application/json",
      ...(request.idempotencyKey === undefined
        ? {}
        : { "idempotency-key": request.idempotencyKey }),
    };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string) {
        ended = true;
        if (chunk) text += chunk;
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      await Promise.resolve(
        handlers[index](req, res, (error?: unknown) => {
          if (error) throw error;
          nextPromise = dispatch(index + 1);
        }),
      );
      if (nextPromise) await nextPromise;
    }

    await dispatch(0);
    return {
      status: res.statusCode as number,
      ...(text ? { body: JSON.parse(text) as unknown } : {}),
    };
  };
}

async function directRequest(
  services: Services,
  request: ContractRequest,
): Promise<ContractResponse> {
  const operations = createDirectApplicationOperations(services as never);
  try {
    const body = await request.direct(operations);
    return {
      status: request.successStatus ?? 200,
      ...(body === undefined ? {} : { body }),
    };
  } catch (error) {
    const mapped = operationErrorEnvelope(error, {
      includeCommittedValue: request.path.startsWith("/api/tasks"),
    });
    return { status: mapped.status, body: mapped.body };
  }
}

async function expectParity(
  request: ContractRequest,
  configure?: (services: Services) => void,
): Promise<{ response: ContractResponse; directServices: Services }> {
  const honoServices = createServices();
  const viteServices = createServices();
  const directServices = createServices();
  configure?.(honoServices);
  configure?.(viteServices);
  configure?.(directServices);

  const responses = await Promise.all([
    createHonoRequest(honoServices)(request),
    createViteRequest(viteServices)(request),
    directRequest(directServices, request),
  ]);
  expect(responses[1]).toEqual(responses[0]);
  expect(responses[2]).toEqual(responses[0]);
  return { response: responses[0], directServices };
}

describe("application transport parity", () => {
  it.each<ContractRequest>([
    {
      method: "POST",
      path: "/api/tasks",
      body: { title: "Parity task" },
      successStatus: 201,
      direct: (operations) => operations.tasks.create({ title: "Parity task" }),
    },
    {
      method: "POST",
      path: "/api/reminders/owner/acquire",
      body: { ownerId: "delivery-owner" },
      direct: (operations) => operations.reminders.acquireOwner({ ownerId: "delivery-owner" }),
    },
    {
      method: "POST",
      path: "/api/reminders/owner/renew",
      body: { ownerId: "delivery-owner" },
      direct: (operations) => operations.reminders.renewOwner({ ownerId: "delivery-owner" }),
    },
    {
      method: "POST",
      path: "/api/reminders/owner/release",
      body: { ownerId: "delivery-owner" },
      direct: (operations) => operations.reminders.releaseOwner({ ownerId: "delivery-owner" }),
    },
    {
      method: "POST",
      path: "/api/reminders/claim",
      body: { ownerId: "delivery-owner", limit: 10 },
      direct: (operations) =>
        operations.reminders.claimDue({ ownerId: "delivery-owner", limit: 10 }),
    },
    {
      method: "POST",
      path: "/api/reminders/task%252Fone%402026-07-13T10%3A00%3A00.000Z/delivered",
      body: { ownerId: "delivery-owner", channel: "desktop" },
      direct: (operations) =>
        operations.reminders.delivered("task%2Fone@2026-07-13T10:00:00.000Z", {
          ownerId: "delivery-owner",
          channel: "desktop",
        }),
    },
    {
      method: "POST",
      path: "/api/reminders/task%252Fone%402026-07-13T10%3A00%3A00.000Z/failed",
      body: { ownerId: "delivery-owner", error: "temporary" },
      direct: (operations) =>
        operations.reminders.failed("task%2Fone@2026-07-13T10:00:00.000Z", {
          ownerId: "delivery-owner",
          error: "temporary",
        }),
    },
    {
      method: "POST",
      path: "/api/projects",
      body: { name: "Work" },
      successStatus: 201,
      direct: (operations) => operations.projects.create({ name: "Work" }),
    },
    {
      method: "POST",
      path: "/api/tags",
      body: { name: "urgent", color: "#fff" },
      successStatus: 201,
      direct: (operations) => operations.tags.create({ name: "urgent", color: "#fff" }),
    },
    {
      method: "DELETE",
      path: "/api/tags/id%20with%2Fslash%25",
      successStatus: 204,
      direct: (operations) => operations.tags.delete("id with/slash%"),
    },
    {
      method: "POST",
      path: "/api/sections",
      body: { projectId: "project-1", name: "Now" },
      successStatus: 201,
      direct: (operations) => operations.sections.create({ projectId: "project-1", name: "Now" }),
    },
    {
      method: "POST",
      path: "/api/templates",
      body: { name: "Review", title: "Review" },
      successStatus: 201,
      direct: (operations) => operations.templates.create({ name: "Review", title: "Review" }),
    },
    {
      method: "GET",
      path: "/api/stats/daily?startDate=2026-07-12&endDate=2026-07-12",
      direct: (operations) =>
        operations.stats.daily({ startDate: "2026-07-12", endDate: "2026-07-12" }),
    },
  ])("converges success for $path", async (request) => {
    const { response, directServices } = await expectParity(request);
    expect(response.status).toBe(request.successStatus ?? 200);
    expect(directServices.flush).toHaveBeenCalledTimes(request.method === "GET" ? 0 : 1);
  });

  it("converges validation errors", async () => {
    const { response, directServices } = await expectParity({
      method: "POST",
      path: "/api/tasks",
      body: { title: "" },
      successStatus: 201,
      direct: (operations) => operations.tasks.create({ title: "" }),
    });
    expect(response).toMatchObject({
      status: 400,
      body: { error: "Validation failed", code: "VALIDATION_ERROR" },
    });
    expect(directServices.flush).not.toHaveBeenCalled();
  });

  it("rejects duplicate bulk IDs before dispatch in Hono, Vite, and direct transports", async () => {
    const configured: Services[] = [];
    const ids = Array.from({ length: 500 }, () => "task-1");
    const tags = Array.from(
      { length: 100 },
      (_, index) => `${String(index).padStart(3, "0")}-${"t".repeat(96)}`,
    );
    const { response, directServices } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks/bulk/update",
        body: { ids, changes: { tags } },
        idempotencyKey: generateOperationIdentity(),
        direct: (operations) => operations.tasks.bulkUpdate({ ids, changes: { tags } }),
      },
      (services) => configured.push(services),
    );

    expect(response).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", committed: false, retryable: false },
    });
    for (const services of configured) {
      expect(services.taskService.updateMany).not.toHaveBeenCalled();
    }
    expect(directServices.flush).not.toHaveBeenCalled();
  });

  it("enforces task tag product limits in Hono, Vite, and direct transports", async () => {
    const configured: Services[] = [];
    const tags = Array.from({ length: 101 }, (_, index) => `tag-${index}`);
    const { response } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks",
        body: { title: "Too many tags", tags },
        successStatus: 201,
        direct: (operations) => operations.tasks.create({ title: "Too many tags", tags }),
      },
      (services) => configured.push(services),
    );

    expect(response).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", committed: false, retryable: false },
    });
    for (const services of configured) {
      expect(services.taskService.create).not.toHaveBeenCalled();
    }
  });

  it.each([
    {
      name: "acquire",
      request: {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.acquireOwner({ ownerId: "delivery-owner" }),
      },
      corrupt: (services: Services) =>
        services.reminderDeliveryService.acquireOwner.mockReturnValue({}),
    },
    {
      name: "renew",
      request: {
        method: "POST",
        path: "/api/reminders/owner/renew",
        body: { ownerId: "delivery-owner" },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.renewOwner({ ownerId: "delivery-owner" }),
      },
      corrupt: (services: Services) =>
        services.reminderDeliveryService.renewOwner.mockReturnValue({}),
    },
    {
      name: "release",
      request: {
        method: "POST",
        path: "/api/reminders/owner/release",
        body: { ownerId: "delivery-owner" },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.releaseOwner({ ownerId: "delivery-owner" }),
      },
      corrupt: (services: Services) =>
        services.reminderDeliveryService.releaseOwner.mockReturnValue({}),
    },
    {
      name: "claim",
      request: {
        method: "POST",
        path: "/api/reminders/claim",
        body: { ownerId: "delivery-owner", limit: 10 },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.claimDue({ ownerId: "delivery-owner", limit: 10 }),
      },
      corrupt: (services: Services) =>
        services.reminderDeliveryService.claimDue.mockReturnValue({
          changes: 1,
          occurrences: [{}],
        }),
    },
    {
      name: "delivered",
      request: {
        method: "POST",
        path: "/api/reminders/occurrence-1/delivered",
        body: { ownerId: "delivery-owner", channel: "desktop" },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.delivered("occurrence-1", {
            ownerId: "delivery-owner",
            channel: "desktop",
          }),
      },
      corrupt: (services: Services) =>
        services.reminderDeliveryService.delivered.mockReturnValue({}),
    },
    {
      name: "failed",
      request: {
        method: "POST",
        path: "/api/reminders/occurrence-1/failed",
        body: { ownerId: "delivery-owner", error: "temporary" },
        direct: (operations: ReturnType<typeof createDirectApplicationOperations>) =>
          operations.reminders.failed("occurrence-1", {
            ownerId: "delivery-owner",
            error: "temporary",
          }),
      },
      corrupt: (services: Services) => services.reminderDeliveryService.failed.mockReturnValue({}),
    },
  ])(
    "masks malformed reminder $name results consistently in every transport",
    async ({ request, corrupt }) => {
      const { response } = await expectParity(request, corrupt);
      expect(response).toEqual({
        status: 500,
        body: { error: "Internal server error", code: "INTERNAL_ERROR", committed: false },
      });
    },
  );

  it("replays identical reminder claims by idempotency key in every transport", async () => {
    const identity = generateOperationIdentity();
    const request: ContractRequest = {
      method: "POST",
      path: "/api/reminders/claim",
      body: { ownerId: "delivery-owner", limit: 10 },
      idempotencyKey: identity,
      direct: (operations) =>
        operations.reminders.claimDue(
          { ownerId: "delivery-owner", limit: 10 },
          { idempotencyKey: identity },
        ),
    };

    const honoServices = createServices();
    const honoRequest = createHonoRequest(honoServices);
    expect(await honoRequest(request)).toEqual(await honoRequest(request));
    expect(honoServices.reminderDeliveryService.claimDue).toHaveBeenCalledTimes(1);

    const viteServices = createServices();
    const viteRequest = createViteRequest(viteServices);
    expect(await viteRequest(request)).toEqual(await viteRequest(request));
    expect(viteServices.reminderDeliveryService.claimDue).toHaveBeenCalledTimes(1);

    const directServices = createServices();
    const operations = createDirectApplicationOperations(directServices as never);
    expect(await request.direct(operations)).toEqual(await request.direct(operations));
    expect(directServices.reminderDeliveryService.claimDue).toHaveBeenCalledTimes(1);
  });

  it("replays same-key task creates and conflicts changed payloads in every transport", async () => {
    const identity = generateOperationIdentity();
    const original: ContractRequest = {
      method: "POST",
      path: "/api/tasks",
      body: { title: "Parity task" },
      idempotencyKey: identity,
      successStatus: 201,
      direct: (operations) =>
        operations.tasks.create({ title: "Parity task" }, { idempotencyKey: identity }),
    };
    const changed: ContractRequest = {
      ...original,
      body: { title: "Changed task" },
      direct: (operations) =>
        operations.tasks.create({ title: "Changed task" }, { idempotencyKey: identity }),
    };

    const honoServices = createServices();
    const honoRequest = createHonoRequest(honoServices);
    expect(await honoRequest(original)).toEqual(await honoRequest(original));
    expect((await honoRequest(changed)).status).toBe(409);
    expect(honoServices.taskService.create).toHaveBeenCalledOnce();

    const viteServices = createServices();
    const viteRequest = createViteRequest(viteServices);
    expect(await viteRequest(original)).toEqual(await viteRequest(original));
    expect((await viteRequest(changed)).status).toBe(409);
    expect(viteServices.taskService.create).toHaveBeenCalledOnce();

    const directServices = createServices();
    const operations = createDirectApplicationOperations(directServices as never);
    expect(await original.direct(operations)).toEqual(await original.direct(operations));
    await expect(changed.direct(operations)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(directServices.taskService.create).toHaveBeenCalledOnce();
  });

  it("does not accidentally deduplicate keyless task operations in any transport", async () => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks",
      body: { title: "Parity task" },
      successStatus: 201,
      direct: (operations) => operations.tasks.create({ title: "Parity task" }),
    };

    const honoServices = createServices();
    const honoRequest = createHonoRequest(honoServices);
    await honoRequest(request);
    await honoRequest(request);
    expect(honoServices.taskService.create).toHaveBeenCalledTimes(2);

    const viteServices = createServices();
    const viteRequest = createViteRequest(viteServices);
    await viteRequest(request);
    await viteRequest(request);
    expect(viteServices.taskService.create).toHaveBeenCalledTimes(2);

    const directServices = createServices();
    await request.direct(createDirectApplicationOperations(directServices as never));
    await request.direct(createDirectApplicationOperations(directServices as never));
    expect(directServices.taskService.create).toHaveBeenCalledTimes(2);
  });

  it("dispatches canonical owner acquisition and rejects legacy keys before service dispatch", async () => {
    const validServices: Services[] = [];
    const identity = generateOperationIdentity();
    const valid = await expectParity(
      {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        idempotencyKey: identity,
        direct: (operations) =>
          operations.reminders.acquireOwner(
            { ownerId: "delivery-owner" },
            { idempotencyKey: identity },
          ),
      },
      (services) => validServices.push(services),
    );
    expect(valid.response.status).toBe(200);
    for (const services of validServices) {
      expect(services.reminderDeliveryService.acquireOwner).toHaveBeenCalledOnce();
    }

    const invalidServices: Services[] = [];
    const invalid = await expectParity(
      {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        idempotencyKey: "legacy-invalid-key",
        direct: (operations) =>
          operations.reminders.acquireOwner(
            { ownerId: "delivery-owner" },
            { idempotencyKey: "legacy-invalid-key" },
          ),
      },
      (services) => invalidServices.push(services),
    );
    expect(invalid.response).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", committed: false, retryable: false },
    });
    for (const services of invalidServices) {
      expect(services.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
    }
  });

  it.each([
    { name: "blank", raw: "   " },
    { name: "control character", raw: `${generateOperationIdentity()}\u0001` },
    {
      name: "duplicate",
      raw: [generateOperationIdentity(), generateOperationIdentity()],
    },
  ])(
    "rejects $name explicit reminder keys before service dispatch in every transport",
    async ({ raw }) => {
      const configured: Services[] = [];
      const { response } = await expectParity(
        {
          method: "POST",
          path: "/api/reminders/owner/acquire",
          body: { ownerId: "delivery-owner" },
          idempotencyKey: raw,
          direct: (operations) =>
            operations.reminders.acquireOwner(
              { ownerId: "delivery-owner" },
              applicationMutationOptionsFromIdempotencyKey(raw),
            ),
        },
        (services) => configured.push(services),
      );

      expect(response).toMatchObject({
        status: 400,
        body: {
          error: "Invalid Idempotency-Key header",
          code: "VALIDATION_ERROR",
          committed: false,
          retryable: false,
        },
      });
      for (const services of configured) {
        expect(services.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
      }
    },
  );

  it("accepts old well-formed reminder keys in every transport", async () => {
    const raw = structuredIdentityAt(1);
    const configured: Services[] = [];
    const { response } = await expectParity(
      {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        idempotencyKey: raw,
        direct: (operations) =>
          operations.reminders.acquireOwner(
            { ownerId: "delivery-owner" },
            applicationMutationOptionsFromIdempotencyKey(raw),
          ),
      },
      (services) => configured.push(services),
    );

    expect(response.status).toBe(200);
    for (const services of configured) {
      expect(services.reminderDeliveryService.acquireOwner).toHaveBeenCalledOnce();
    }
  });

  it("rejects malformed structured reminder keys with the canonical identity message in every transport", async () => {
    const raw = "junban-2.invalid.nonce";
    const configured: Services[] = [];
    const { response } = await expectParity(
      {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        idempotencyKey: raw,
        direct: (operations) =>
          operations.reminders.acquireOwner(
            { ownerId: "delivery-owner" },
            applicationMutationOptionsFromIdempotencyKey(raw),
          ),
      },
      (services) => configured.push(services),
    );

    expect(response).toMatchObject({
      status: 400,
      body: {
        error: "Idempotency-Key must be a valid Junban versioned operation identity",
        code: "VALIDATION_ERROR",
        committed: false,
        retryable: false,
      },
    });
    for (const services of configured) {
      expect(services.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
    }
  });

  it("rejects reminder keys beyond five minutes of future skew in every transport", async () => {
    const raw = structuredIdentityAt(Date.now() + 6 * 60_000);
    const configured: Services[] = [];
    const { response } = await expectParity(
      {
        method: "POST",
        path: "/api/reminders/owner/acquire",
        body: { ownerId: "delivery-owner" },
        idempotencyKey: raw,
        direct: (operations) =>
          operations.reminders.acquireOwner(
            { ownerId: "delivery-owner" },
            applicationMutationOptionsFromIdempotencyKey(raw),
          ),
      },
      (services) => configured.push(services),
    );

    expect(response).toMatchObject({
      status: 400,
      body: {
        error: "Idempotency-Key must be a valid Junban versioned operation identity",
        code: "VALIDATION_ERROR",
        committed: false,
        retryable: false,
      },
    });
    for (const services of configured) {
      expect(services.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
    }
  });

  it.each([
    {
      name: "malformed JSON",
      rawBody: "{",
      expected: {
        status: 400,
        body: { error: "Invalid JSON in request body", code: "INVALID_JSON", committed: false },
      },
    },
    {
      name: "oversized JSON",
      rawBody: `{"ownerId":"${"x".repeat(DEFAULT_JSON_BODY_LIMIT_BYTES + 1)}"}`,
      expected: {
        status: 413,
        body: { error: "Request body too large", code: "PAYLOAD_TOO_LARGE", committed: false },
      },
    },
  ])("parses reminder $name before invalid idempotency metadata", async ({ rawBody, expected }) => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/reminders/owner/acquire",
      rawBody,
      idempotencyKey: "legacy-invalid-key",
      direct: () => Promise.resolve(undefined),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const responses = await Promise.all([
      createHonoRequest(honoServices)(request),
      createViteRequest(viteServices)(request),
    ]);
    expect(responses).toEqual([expected, expected]);
    expect(honoServices.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
    expect(viteServices.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
  });

  it("bounds reminder owner IDs before any transport reaches the service", async () => {
    const ownerId = "x".repeat(129);
    const { response, directServices } = await expectParity({
      method: "POST",
      path: "/api/reminders/owner/acquire",
      body: { ownerId },
      direct: (operations) => operations.reminders.acquireOwner({ ownerId }),
    });
    expect(response).toMatchObject({
      status: 400,
      body: { error: "Validation failed", code: "VALIDATION_ERROR" },
    });
    expect(directServices.reminderDeliveryService.acquireOwner).not.toHaveBeenCalled();
    expect(directServices.flush).not.toHaveBeenCalled();
  });

  it("converges Markdown capacity errors as an actionable conflict", async () => {
    const { response, directServices } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks",
        body: { title: "Over capacity" },
        successStatus: 201,
        direct: (operations) => operations.tasks.create({ title: "Over capacity" }),
      },
      (services) => {
        services.taskService.create.mockRejectedValue(
          new MarkdownVaultCapacityError(15_000, 15_000, 15_001),
        );
      },
    );

    expect(response).toMatchObject({
      status: 409,
      body: {
        code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
        error: expect.stringMatching(/junban storage migrate.*SQLite/i),
      },
    });
    expect(directServices.flush).not.toHaveBeenCalled();
  });

  it("converges not-found errors", async () => {
    const { response } = await expectParity({
      method: "GET",
      path: "/api/tasks/missing",
      direct: (operations) => operations.tasks.get("missing"),
    });
    expect(response).toEqual({
      status: 404,
      body: { error: "Task not found: missing", code: "NOT_FOUND" },
    });
  });

  it("maps internal SyntaxError failures to INTERNAL_ERROR in all three transports", async () => {
    const { response } = await expectParity(
      {
        method: "GET",
        path: "/api/templates",
        direct: (operations) => operations.templates.list(),
      },
      (services) => {
        services.templateService.list.mockRejectedValue(
          new SyntaxError("corrupt persisted template JSON"),
        );
      },
    );

    expect(response).toEqual({
      status: 500,
      body: { error: "Internal server error", code: "INTERNAL_ERROR" },
    });
  });

  it("preserves split multibyte task JSON and its idempotency fingerprint in Hono/Vite", async () => {
    const identity = generateOperationIdentity();
    const rawBody = JSON.stringify({ title: "割り当て ✅" });
    const bytes = Buffer.from(rawBody);
    const split = bytes.indexOf(Buffer.from("割")) + 1;
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks",
      rawBody,
      bodyChunks: [bytes.subarray(0, split), bytes.subarray(split)],
      idempotencyKey: identity,
      direct: (operations) => operations.tasks.create({ title: "割り当て ✅" }),
    };
    const honoServices = createServices();
    const viteServices = createServices();

    const hono = await createHonoRequest(honoServices)(request);
    const vite = await createViteRequest(viteServices)(request);
    const viteReplay = await createViteRequest(viteServices)(request);

    expect(vite).toEqual(hono);
    expect(viteReplay).toEqual(vite);
    expect(honoServices.taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: "割り当て ✅" }),
      expect.anything(),
    );
    expect(viteServices.taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: "割り当て ✅" }),
      expect.anything(),
    );
    expect(viteServices.taskService.create).toHaveBeenCalledOnce();
    expect(viteServices.taskService.create.mock.calls[0][1].fingerprint).toBe(
      honoServices.taskService.create.mock.calls[0][1].fingerprint,
    );
  });

  it("maps only explicit malformed request-body parsing to INVALID_JSON", async () => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks",
      rawBody: "{",
      direct: () => Promise.reject(new Error("not used")),
    };
    const responses = await Promise.all([
      createHonoRequest(createServices())(request),
      createViteRequest(createServices())(request),
    ]);

    expect(responses[1]).toEqual(responses[0]);
    expect(responses[0]).toEqual({
      status: 400,
      body: { error: "Invalid JSON in request body", code: "INVALID_JSON", committed: false },
    });
  });

  it.each([
    {
      method: "PUT",
      path: "/api/ai/config",
      rawBody: "{",
      expected: {
        status: 400,
        body: { error: "Invalid JSON in request body", code: "INVALID_JSON", committed: false },
      },
    },
    {
      method: "POST",
      path: "/api/ai/chat",
      body: { message: "" },
      expected: {
        status: 400,
        body: {
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: {
            fieldErrors: { message: expect.any(Array) },
            formErrors: [],
          },
        },
      },
    },
    {
      method: "POST",
      path: "/api/ai/sessions/session%ZZ/switch",
      expected: {
        status: 400,
        body: {
          error: "Invalid URL encoding",
          code: "INVALID_URL_ENCODING",
          committed: false,
          retryable: false,
        },
      },
    },
  ])("keeps Hono/Vite AI route errors in parity for $path", async (route) => {
    const request: ContractRequest = {
      method: route.method,
      path: route.path,
      ...(route.body === undefined ? {} : { body: route.body }),
      ...(route.rawBody === undefined ? {} : { rawBody: route.rawBody }),
      direct: () => Promise.resolve(undefined),
    };
    const responses = await Promise.all([
      createHonoRequest(createServices())(request),
      createViteRequest(createServices())(request),
    ]);

    expect(responses[1]).toEqual(responses[0]);
    expect(responses[0]).toEqual(route.expected);
  });

  it("keeps parsed-query, unknown-route, and oversized AI responses in parity", async () => {
    const queryRequest: ContractRequest = {
      method: "GET",
      path: "/api/ai/config?refresh=true",
      direct: () => Promise.resolve(undefined),
    };
    const unknownRequest: ContractRequest = {
      method: "GET",
      path: "/api/ai/unknown?refresh=true",
      direct: () => Promise.resolve(undefined),
    };
    const oversizedRequest: ContractRequest = {
      method: "POST",
      path: "/api/ai/chat",
      rawBody: `{"message":"${"x".repeat(DEFAULT_JSON_BODY_LIMIT_BYTES)}"}`,
      direct: () => Promise.resolve(undefined),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const honoRequest = createHonoRequest(honoServices);
    const viteRequest = createViteRequest(viteServices);

    const query = await Promise.all([honoRequest(queryRequest), viteRequest(queryRequest)]);
    expect(query[1]).toEqual(query[0]);
    expect(query[0]).toEqual({
      status: 200,
      body: { provider: null, model: null, hasApiKey: false },
    });

    const unknown = await Promise.all([honoRequest(unknownRequest), viteRequest(unknownRequest)]);
    expect(unknown[1]).toEqual(unknown[0]);
    expect(unknown[0]).toEqual({
      status: 404,
      body: { error: "Not found", code: "NOT_FOUND" },
    });

    const oversized = await Promise.all([
      honoRequest(oversizedRequest),
      viteRequest(oversizedRequest),
    ]);
    expect(oversized[1]).toEqual(oversized[0]);
    expect(oversized[0]).toEqual({
      status: 413,
      body: { error: "Request body too large", code: "PAYLOAD_TOO_LARGE", committed: false },
    });
  });

  it.each([
    {
      name: "malformed JSON",
      rawBody: "{",
      expected: {
        status: 400,
        body: { error: "Invalid JSON in request body", code: "INVALID_JSON", committed: false },
      },
    },
    {
      name: "oversized JSON",
      rawBody: `{"title":"${"x".repeat(DEFAULT_JSON_BODY_LIMIT_BYTES + 1)}"}`,
      expected: {
        status: 413,
        body: { error: "Request body too large", code: "PAYLOAD_TOO_LARGE", committed: false },
      },
    },
  ])("parses task $name before invalid idempotency metadata", async ({ rawBody, expected }) => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks",
      rawBody,
      idempotencyKey: "legacy-invalid-key",
      direct: () => Promise.resolve(undefined),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const responses = await Promise.all([
      createHonoRequest(honoServices)(request),
      createViteRequest(viteServices)(request),
    ]);
    expect(responses).toEqual([expected, expected]);
    expect(honoServices.taskService.create).not.toHaveBeenCalled();
    expect(viteServices.taskService.create).not.toHaveBeenCalled();
  });

  it("enforces task body limits before invalid idempotency metadata on bodyless mutations", async () => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/task-1/complete",
      rawBody: "x".repeat(DEFAULT_JSON_BODY_LIMIT_BYTES + 1),
      idempotencyKey: "legacy-invalid-key",
      direct: () => Promise.resolve(undefined),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const responses = await Promise.all([
      createHonoRequest(honoServices)(request),
      createViteRequest(viteServices)(request),
    ]);
    const expected = {
      status: 413,
      body: { error: "Request body too large", code: "PAYLOAD_TOO_LARGE", committed: false },
    };
    expect(responses).toEqual([expected, expected]);
    expect(honoServices.taskService.complete).not.toHaveBeenCalled();
    expect(viteServices.taskService.complete).not.toHaveBeenCalled();
  });

  it("decodes Hono/Vite AI route identifiers exactly once", async () => {
    const request: ContractRequest = {
      method: "POST",
      path: "/api/ai/sessions/session%2525literal/switch",
      direct: () => Promise.resolve(undefined),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const responses = await Promise.all([
      createHonoRequest(honoServices)(request),
      createViteRequest(viteServices)(request),
    ]);

    expect(responses[1]).toEqual(responses[0]);
    expect(honoServices.aiChatService.switch).toHaveBeenCalledWith("session%25literal");
    expect(viteServices.aiChatService.switch).toHaveBeenCalledWith("session%25literal");
  });

  it("maps Vite service bootstrap failures through the canonical response", async () => {
    const services = createServices();
    const response = await createViteRequest(services, async () => {
      throw new Error("migration bootstrap failed");
    })({
      method: "GET",
      path: "/api/tasks",
      direct: (operations) => operations.tasks.list(),
    });

    expect(response).toEqual({
      status: 500,
      body: { error: "Internal server error", code: "INTERNAL_ERROR" },
    });
  });

  it("binds import idempotency keys and replays them in direct, Hono, and Vite transports", async () => {
    const identity = generateOperationIdentity();
    const imported = {
      title: "Imported once",
      description: null,
      status: "pending",
      priority: null,
      dueDate: null,
      dueTime: false,
      projectName: null,
      tagNames: [],
      recurrence: null,
    };
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/import",
      body: { tasks: [imported] },
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.import({ tasks: [imported] }, { idempotencyKey: identity }),
    };
    const honoServices = createServices();
    const viteServices = createServices();
    const directServices = createServices();
    const honoRequest = createHonoRequest(honoServices);
    const viteRequest = createViteRequest(viteServices);

    const responses = await Promise.all([
      honoRequest(request),
      honoRequest(request),
      viteRequest(request),
      viteRequest(request),
      directRequest(directServices, request),
      directRequest(directServices, request),
    ]);

    for (const response of responses) {
      expect(response).toEqual({ status: 200, body: { imported: 1, errors: [] } });
    }
    const changed = { ...imported, title: "Changed import" };
    const changedRequest: ContractRequest = {
      ...request,
      body: { tasks: [changed] },
      direct: (operations) =>
        operations.tasks.import({ tasks: [changed] }, { idempotencyKey: identity }),
    };
    const conflicts = await Promise.all([
      honoRequest(changedRequest),
      viteRequest(changedRequest),
      directRequest(directServices, changedRequest),
    ]);
    expect(conflicts).toEqual([
      expect.objectContaining({ status: 409, body: expect.objectContaining({ code: "CONFLICT" }) }),
      expect.objectContaining({ status: 409, body: expect.objectContaining({ code: "CONFLICT" }) }),
      expect.objectContaining({ status: 409, body: expect.objectContaining({ code: "CONFLICT" }) }),
    ]);
    for (const services of [honoServices, viteServices, directServices]) {
      expect(services.storage.importedTasks).toHaveLength(1);
      expect(services.storage.importedTasks[0]?.creationIdentity).toBe(
        `tasks.import\u0000${identity}\u00000`,
      );
    }
  });

  it("rejects an undo-oversized completion before dispatch in Hono, Vite, and direct mode", async () => {
    const tasks = oversizedCompletionUndoTasks();
    const identity = generateOperationIdentity();
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/oversized-root/complete",
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.complete("oversized-root", { idempotencyKey: identity }),
    };
    const services = [createServices(), createServices(), createServices()];
    for (const runtime of services) runtime.taskService.list.mockResolvedValue(tasks);

    const responses = await Promise.all([
      createHonoRequest(services[0]!)(request),
      createViteRequest(services[1]!)(request),
      directRequest(services[2]!, request),
    ]);

    for (const response of responses) {
      expect(response).toMatchObject({
        status: 503,
        body: {
          code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
          committed: false,
          retryable: false,
        },
      });
    }
    for (const runtime of services) {
      expect(runtime.taskService.complete).not.toHaveBeenCalled();
      expect(runtime.storage.listOperationReceipts()).toEqual([]);
    }
  });

  it("rejects a 15,001-task completion consistently without dispatch or a retained claim", async () => {
    const tasks = overLimitCompletionTasks();
    const identity = generateOperationIdentity();
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/over-limit-root/complete",
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.complete("over-limit-root", { idempotencyKey: identity }),
    };
    const services = [createServices(), createServices(), createServices()];
    for (const runtime of services) runtime.taskService.list.mockResolvedValue(tasks);

    const responses = await Promise.all([
      createHonoRequest(services[0]!)(request),
      createViteRequest(services[1]!)(request),
      directRequest(services[2]!, request),
    ]);

    for (const response of responses) {
      expect(response).toMatchObject({
        status: 503,
        body: {
          code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
          committed: false,
          retryable: false,
          details: { maximum: 15_000, actual: 15_001 },
        },
      });
    }
    for (const runtime of services) {
      expect(runtime.taskService.complete).not.toHaveBeenCalled();
      expect(runtime.storage.listOperationReceipts()).toEqual([]);
    }
  });

  it("dispatches a 24 MiB update receipt when its exact undo result fits", async () => {
    const timestamp = "2026-07-14T12:00:00.000Z";
    const beforeTasks = Array.from({ length: 500 }, (_, index) => ({
      id: `large-update-${index}`,
      title: "Before",
      description: "b".repeat(10_000),
      status: "pending" as const,
      priority: null,
      dueDate: null,
      dueTime: false,
      completedAt: null,
      projectId: null,
      recurrence: null,
      recurrenceSourceId: null,
      parentId: null,
      remindAt: null,
      estimatedMinutes: null,
      actualMinutes: null,
      deadline: null,
      isSomeday: false,
      sectionId: null,
      dreadLevel: null,
      tags: [],
      sortOrder: index,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const delta = {
      changedTasks: beforeTasks.map((before) => ({
        id: before.id,
        before,
        after: {
          ...before,
          description: "a".repeat(38_000),
          updatedAt: "2026-07-14T12:01:00.000Z",
        },
      })),
      reminderOccurrences: [],
    };
    const body = { delta };
    const bodyBytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
    expect(bodyBytes).toBeGreaterThan(23 * 1024 * 1024);
    expect(bodyBytes).toBeLessThan(25 * 1024 * 1024);
    const identity = generateOperationIdentity();
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/update/undo",
      body,
      idempotencyKey: identity,
      direct: (operations) => operations.tasks.undoUpdate(body, { idempotencyKey: identity }),
    };
    const services = [createServices(), createServices(), createServices()];
    for (const runtime of services) {
      runtime.taskService.previewUndoUpdate.mockResolvedValue(beforeTasks);
      runtime.taskService.undoUpdate.mockResolvedValue(beforeTasks);
    }

    const responses = [
      await createHonoRequest(services[0]!)(request),
      await createViteRequest(services[1]!)(request),
      await directRequest(services[2]!, request),
    ];

    for (const [index, response] of responses.entries()) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual(beforeTasks);
      expect(services[index]!.taskService.previewUndoUpdate).toHaveBeenCalledOnce();
      expect(services[index]!.taskService.undoUpdate).toHaveBeenCalledOnce();
      expect(services[index]!.storage.listOperationReceipts()[0]).toMatchObject({
        state: "committed",
      });
    }
  }, 30_000);

  it("returns an empty same-state update delta through every transport", async () => {
    const identity = generateOperationIdentity();
    const { response, directServices } = await expectParity({
      method: "PATCH",
      path: "/api/tasks/task-1",
      body: { title: "Parity task" },
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.update("task-1", { title: "Parity task" }, { idempotencyKey: identity }),
    });

    expect(response).toEqual({
      status: 200,
      body: {
        id: "task-1",
        title: "Parity task",
        status: "pending",
        updateDelta: { changedTasks: [], reminderOccurrences: [] },
      },
    });
    expect(directServices.taskService.update).toHaveBeenCalledOnce();
  });

  it("accepts legacy persisted task tags in update undo through every transport", async () => {
    const before = {
      ...maximalTransportTask(),
      tags: Array.from({ length: 101 }, (_, index) => ({
        id: `legacy-${index}`,
        name: index === 0 ? "x".repeat(101) : `legacy-${index}`,
        color: "#6b7280",
      })),
    };
    const after = { ...before, title: "Updated legacy task" };
    const delta = {
      changedTasks: [{ id: before.id, before, after }],
      reminderOccurrences: [],
    };
    const identity = generateOperationIdentity();
    const { response, directServices } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks/update/undo",
        body: { delta },
        idempotencyKey: identity,
        direct: (operations) =>
          operations.tasks.undoUpdate({ delta }, { idempotencyKey: identity }),
      },
      (services) => {
        services.taskService.previewUndoUpdate.mockResolvedValue([before]);
        services.taskService.undoUpdate.mockResolvedValue([before]);
      },
    );

    expect(response).toEqual({ status: 200, body: [before] });
    expect(directServices.taskService.undoUpdate).toHaveBeenCalledOnce();
  });

  it("rejects a 15,001-task delete candidate before dispatch in every transport", async () => {
    const receipt = overLimitDeleteReceipt();
    const identity = generateOperationIdentity();
    const request: ContractRequest = {
      method: "DELETE",
      path: "/api/tasks/over-limit-delete-root",
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.delete("over-limit-delete-root", { idempotencyKey: identity }),
    };
    const services = [createServices(), createServices(), createServices()];
    for (const runtime of services) {
      runtime.taskService.previewDelete.mockResolvedValue(receipt);
      runtime.taskService.delete.mockImplementation(async (_id, validate) => {
        validate?.(receipt);
        return receipt;
      });
    }

    const responses = await Promise.all([
      createHonoRequest(services[0]!)(request),
      createViteRequest(services[1]!)(request),
      directRequest(services[2]!, request),
    ]);

    for (const response of responses) {
      expect(response).toMatchObject({
        status: 400,
        body: { code: "VALIDATION_ERROR", committed: false, retryable: false },
      });
    }
    for (const runtime of services) {
      expect(runtime.taskService.delete).not.toHaveBeenCalled();
      expect(runtime.storage.listOperationReceipts()).toEqual([]);
    }
  });

  it.each([
    {
      path: "/api/tasks/bulk/complete",
      body: { ids: ["task-1"] },
      service: "completeMany" as const,
      serviceValue: [
        {
          id: "task-1",
          title: "Parity task",
          status: "completed",
          completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
        },
      ],
      expected: {
        results: [{ id: "task-1", title: "Parity task", status: "completed" }],
        completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
      },
    },
    {
      path: "/api/tasks/bulk/update",
      body: { ids: ["task-1"], changes: { title: "Updated" } },
      service: "updateMany" as const,
      serviceValue: [
        {
          id: "task-1",
          title: "Updated",
          status: "pending",
          updateDelta: { changedTasks: [], reminderOccurrences: [] },
        },
      ],
      expected: {
        results: [{ id: "task-1", title: "Updated", status: "pending" }],
        updateDelta: { changedTasks: [], reminderOccurrences: [] },
      },
    },
    {
      path: "/api/tasks/bulk/delete",
      body: { ids: ["task-1"] },
      service: "deleteMany" as const,
      serviceValue: {
        tasks: [{ id: "task-1", title: "Parity task", status: "pending" }],
        deleteDelta: {
          taskRows: [],
          tags: [],
          taskTags: [],
          comments: [],
          activity: [],
          relations: [],
          reminderOccurrences: [],
        },
      },
      expected: {
        results: [{ id: "task-1", title: "Parity task", status: "pending" }],
        deleteDelta: {
          taskRows: [],
          tags: [],
          taskTags: [],
          comments: [],
          activity: [],
          relations: [],
          reminderOccurrences: [],
        },
      },
    },
  ])(
    "returns the compact shared-delta envelope for $service in Hono and Vite",
    async ({ path, body, service, serviceValue, expected }) => {
      const request: ContractRequest = {
        method: "POST",
        path,
        body,
        idempotencyKey: generateOperationIdentity(),
        direct: () => Promise.resolve(undefined),
      };
      const honoServices = createServices();
      const viteServices = createServices();
      for (const services of [honoServices, viteServices]) {
        services.taskService[service].mockResolvedValue(serviceValue);
      }

      const responses = await Promise.all([
        createHonoRequest(honoServices)(request),
        createViteRequest(viteServices)(request),
      ]);
      expect(responses).toEqual([
        { status: 200, body: expected },
        { status: 200, body: expected },
      ]);
    },
  );

  it("rejects completion deltas that omit reminder authority in every transport", async () => {
    const delta = {
      changedTasks: [
        {
          id: "task-1",
          before: {
            status: "pending",
            completedAt: null,
            updatedAt: "2026-07-14T12:00:00.000Z",
          },
          after: {
            status: "completed",
            completedAt: "2026-07-14T12:01:00.000Z",
            updatedAt: "2026-07-14T12:01:00.000Z",
          },
        },
      ],
      createdOccurrences: [],
    };
    const identity = generateOperationIdentity();
    const { response, directServices } = await expectParity({
      method: "POST",
      path: "/api/tasks/completion/undo",
      body: { delta },
      idempotencyKey: identity,
      direct: (operations) =>
        operations.tasks.undoCompletion({ delta }, { idempotencyKey: identity }),
    });

    expect(response).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", committed: false, retryable: false },
    });
    expect(directServices.taskService.undoCompletion).not.toHaveBeenCalled();
    expect(directServices.storage.listOperationReceipts()).toEqual([]);
  });

  it("serves exact delete undo with transport parity", async () => {
    const delta = {
      taskRows: [],
      tags: [],
      taskTags: [],
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    };
    const request: ContractRequest = {
      method: "POST",
      path: "/api/tasks/delete/undo",
      body: { delta },
      idempotencyKey: generateOperationIdentity(),
      direct: () => Promise.resolve(undefined),
    };
    const responses = await Promise.all([
      createHonoRequest(createServices())(request),
      createViteRequest(createServices())(request),
    ]);

    expect(responses).toEqual([
      {
        status: 200,
        body: [{ id: "task-1", title: "Parity task", status: "pending" }],
      },
      {
        status: 200,
        body: [{ id: "task-1", title: "Parity task", status: "pending" }],
      },
    ]);
  });

  it.each([
    {
      name: "update",
      method: "PATCH",
      path: "/api/tasks/task-1",
      body: { title: "Updated" },
      service: "update" as const,
      committedValue: {
        id: "task-1",
        title: "Updated",
        status: "pending",
        updateDelta: {
          changedTasks: [{ id: "task-1", before: {}, after: {} }],
          reminderOccurrences: [],
        },
      },
    },
    {
      name: "complete",
      method: "POST",
      path: "/api/tasks/task-1/complete",
      service: "complete" as const,
      committedValue: {
        id: "task-1",
        title: "Parity task",
        status: "completed",
        completionDelta: {
          changedTasks: [{ id: "task-1", before: {}, after: {} }],
          createdOccurrences: [],
          reminderOccurrences: [],
        },
      },
    },
    {
      name: "delete",
      method: "DELETE",
      path: "/api/tasks/task-1",
      service: "delete" as const,
      committedValue: {
        tasks: [{ id: "task-1", title: "Parity task", status: "pending" }],
        deleteDelta: {
          taskRows: [],
          tags: [],
          taskTags: [],
          comments: [],
          activity: [],
          relations: [],
          reminderOccurrences: [],
        },
      },
    },
  ])(
    "carries the exact $name undo receipt in Hono and Vite persistence-pending responses",
    async ({ method, path, body, service, committedValue }) => {
      const request: ContractRequest = {
        method,
        path,
        ...(body === undefined ? {} : { body }),
        idempotencyKey: generateOperationIdentity(),
        direct: () => Promise.resolve(undefined),
      };
      const honoServices = createServices();
      const viteServices = createServices();
      for (const services of [honoServices, viteServices]) {
        services.taskService[service].mockRejectedValue(
          new PostCommitDurabilityError(new Error("save pending"), undefined, committedValue),
        );
      }

      const responses = await Promise.all([
        createHonoRequest(honoServices)(request),
        createViteRequest(viteServices)(request),
      ]);
      const expected = {
        status: 503,
        body: {
          error:
            "Your change is pending because Junban could not save it to disk: save pending. Check free disk space and file permissions, then retry; retrying will not duplicate the change.",
          code: "POST_COMMIT_DURABILITY_FAILED",
          committed: true,
          retryable: true,
          hasCommittedValue: true,
          committedValue,
        },
      };
      expect(responses).toEqual([expected, expected]);
      expect(honoServices.taskService[service]).toHaveBeenCalledOnce();
      expect(viteServices.taskService[service]).toHaveBeenCalledOnce();
    },
  );

  it("preserves an exact void task result in persistence-pending responses", async () => {
    const identity = generateOperationIdentity();
    const { response } = await expectParity(
      {
        method: "DELETE",
        path: "/api/tasks/task-1/relations/task-2",
        idempotencyKey: identity,
        direct: (operations) =>
          operations.tasks.removeRelation("task-1", "task-2", { idempotencyKey: identity }),
      },
      (services) => {
        services.taskService.removeRelation.mockRejectedValue(
          new PostCommitDurabilityError(new Error("save pending"), undefined, undefined),
        );
      },
    );

    expect(response).toEqual({
      status: 503,
      body: {
        error:
          "Your change is pending because Junban could not save it to disk: save pending. Check free disk space and file permissions, then retry; retrying will not duplicate the change.",
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
        hasCommittedValue: true,
      },
    });
  });

  it("preserves task post-commit durability metadata across all transports", async () => {
    const identity = generateOperationIdentity();
    const { response } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks",
        body: { title: "Parity task" },
        idempotencyKey: identity,
        successStatus: 201,
        direct: (operations) =>
          operations.tasks.create({ title: "Parity task" }, { idempotencyKey: identity }),
      },
      (services) => {
        services.taskService.create.mockRejectedValue(
          new PostCommitDurabilityError(new Error("save pending"), undefined, {
            id: "task-1",
            title: "Parity task",
            status: "pending",
          }),
        );
      },
    );

    expect(response).toEqual({
      status: 503,
      body: {
        error:
          "Your change is pending because Junban could not save it to disk: save pending. Check free disk space and file permissions, then retry; retrying will not duplicate the change.",
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
        hasCommittedValue: true,
        committedValue: { id: "task-1", title: "Parity task", status: "pending" },
      },
    });
  });

  it("surfaces retained direct results while persistence is pending", async () => {
    const identity = generateOperationIdentity();
    const services = createServices();
    services.flush.mockRejectedValue(new Error("disk unavailable"));
    const response = await directRequest(services, {
      method: "POST",
      path: "/api/tasks",
      body: { title: "Parity task" },
      successStatus: 201,
      direct: (operations) =>
        operations.tasks.create({ title: "Parity task" }, { idempotencyKey: identity }),
    });

    expect(services.taskService.create).toHaveBeenCalledOnce();
    expect(services.flush).toHaveBeenCalledOnce();
    expect(response).toEqual({
      status: 503,
      body: {
        error:
          "Your change is pending because Junban could not save it to disk: disk unavailable. Check free disk space and file permissions, then retry; retrying will not duplicate the change.",
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
        hasCommittedValue: true,
        committedValue: { id: "task-1", title: "Parity task", status: "pending" },
      },
    });
  });

  it("distinguishes a committed persistence failure from a pre-commit failure", async () => {
    const gateway = createDirectMutationGateway(vi.fn().mockRejectedValue(new Error("disk full")));
    const committed = await gateway.execute({
      identity: "mutation-1",
      operation: "tasks.create",
      fingerprint: "create-task-1",
      execute: vi.fn().mockResolvedValue({ id: "task-1" }),
    });
    const rejected = await gateway.execute({
      identity: "mutation-2",
      operation: "tasks.create",
      fingerprint: "create-task-2",
      execute: vi.fn().mockRejectedValue(new Error("insert failed")),
    });

    expect(committed).toMatchObject({
      state: "committed-persistence-pending",
      identity: "mutation-1",
      value: { id: "task-1" },
    });
    expect(rejected).toMatchObject({
      state: "pre-commit-failure",
      identity: "mutation-2",
      error: expect.objectContaining({ message: "insert failed" }),
    });
  });

  it("retries only persistence and returns the preserved result for an idempotent retry", async () => {
    const services = createServices();
    services.flush
      .mockRejectedValueOnce(new Error("disk unavailable"))
      .mockResolvedValueOnce(undefined);
    const operations = createDirectApplicationOperations(services as never);
    const mutation = { idempotencyKey: generateOperationIdentity() };

    await expect(operations.tasks.create({ title: "Parity task" }, mutation)).rejects.toMatchObject(
      { committed: true, retryable: true },
    );
    const retry = await operations.tasks.create({ title: "Parity task" }, mutation);

    expect(retry).toEqual({ id: "task-1", title: "Parity task", status: "pending" });
    expect(services.taskService.create).toHaveBeenCalledOnce();
    expect(services.flush).toHaveBeenCalledTimes(2);
  });

  it("converges conflicts without running post-commit work", async () => {
    const { response, directServices } = await expectParity(
      {
        method: "POST",
        path: "/api/tasks/task-1/relations",
        body: { relatedTaskId: "task-2", type: "blocks" },
        successStatus: 201,
        direct: (operations) =>
          operations.tasks.addRelation("task-1", {
            relatedTaskId: "task-2",
            type: "blocks",
          }),
      },
      (services) => {
        services.taskService.addRelation.mockRejectedValue(
          new ConflictError("Cannot create relation: would create a cycle"),
        );
      },
    );
    expect(response).toEqual({
      status: 409,
      body: {
        error: "Cannot create relation: would create a cycle",
        code: "CONFLICT",
        committed: false,
      },
    });
    expect(directServices.flush).not.toHaveBeenCalled();
  });
});
