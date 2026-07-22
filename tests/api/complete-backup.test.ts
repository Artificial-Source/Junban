import { Readable } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it, vi } from "vitest";
import type { AppServices } from "../../src/bootstrap.js";
import { CompleteBackupRuntimeBarrier } from "../../src/application/complete-backup-runtime.js";
import {
  CompleteBackupApplicationService,
  type CompleteBackupRestoreResult,
} from "../../src/application/complete-backup.js";
import { completeBackupRoutes } from "../../src/api/complete-backup.js";
import { operationErrorEnvelope } from "../../src/api/operation-error.js";
import { RequestBodyTooLargeError } from "../../src/application/operations.js";
import {
  COMPLETE_BACKUP_MAX_UTF8_BYTES,
  CompleteBackupError,
  createCompleteBackupEnvelope,
  isCompleteBackupRestoreReadySnapshot,
  serializeCompleteBackup,
} from "../../src/storage/complete-backup.js";
import type { IStorage } from "../../src/storage/interface.js";
import {
  cloneStorageSnapshot,
  type StorageMigrationSnapshot,
} from "../../src/storage/storage-snapshot.js";
import { registerCompleteBackupRoutes } from "../../vite-api-routes/complete-backup.js";

type ResponseContract = {
  status: number;
  body: string;
  headers: Record<string, string>;
};

const ARTIFACT = '{"format":"junban-complete-backup","version":1}';
const IDENTITY = `junban-1.${Date.now().toString(36)}.${"A".repeat(21)}`;
const RESULT: CompleteBackupRestoreResult = {
  status: "applied",
  restartRequired: true,
  result: {
    format: "junban-complete-backup-restore-result",
    version: 1,
    operation: "complete-backup-restore",
    identity: IDENTITY,
    artifactChecksum: "a".repeat(64),
    inventory: {
      tasks: 0,
      projects: 0,
      tags: 0,
      taskTags: 0,
      pluginSettings: 0,
      appSettings: 0,
      chatSessions: 0,
      chatMessages: 0,
      templates: 0,
      sections: 0,
      taskComments: 0,
      taskActivity: 0,
      taskRelations: 0,
      dailyStats: 0,
      aiMemories: 0,
      reminderOccurrences: 0,
      operationReceipts: 0,
      operationReceiptAuthorities: 1,
    },
    committedAt: "2026-07-22T12:00:00.000Z",
  },
};

function createServices() {
  return {
    completeBackupRuntime: new CompleteBackupRuntimeBarrier(),
    completeBackupService: {
      exportArtifact: vi.fn(async () => ARTIFACT),
      restoreArtifact: vi.fn(async () => RESULT),
    },
  } as unknown as AppServices;
}

function responseHeaders(response: Response): Record<string, string> {
  return Object.fromEntries(
    [
      "cache-control",
      "pragma",
      "x-content-type-options",
      "content-type",
      "content-disposition",
    ].flatMap((name) => {
      const value = response.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

function createHonoAdapter(services: AppServices) {
  const app = new Hono();
  app.use("*", bodyLimit({ maxSize: COMPLETE_BACKUP_MAX_UTF8_BYTES }));
  app.onError((error, c) => {
    const mapped = operationErrorEnvelope(
      error instanceof HTTPException && error.status === 413
        ? new RequestBodyTooLargeError()
        : error,
    );
    return c.json(mapped.body, mapped.status);
  });
  app.route("/api/backup/complete", completeBackupRoutes(services));

  return async (
    method: "GET" | "POST",
    options: {
      body?: string | Uint8Array;
      contentType?: string;
      contentLength?: string;
      identity?: string;
    } = {},
  ): Promise<ResponseContract> => {
    const response = await app.request("http://localhost/api/backup/complete", {
      method,
      headers: {
        ...(method === "POST" ? { "Idempotency-Key": options.identity ?? IDENTITY } : {}),
        ...(options.contentType ? { "Content-Type": options.contentType } : {}),
        ...(options.contentLength ? { "Content-Length": options.contentLength } : {}),
      },
      ...(options.body === undefined ? {} : { body: options.body }),
    });
    return {
      status: response.status,
      body: await response.text(),
      headers: responseHeaders(response),
    };
  };
}

function createViteAdapter(services: AppServices) {
  type Handler = (
    req: Record<string, unknown>,
    res: Record<string, unknown>,
    next: (error?: unknown) => void,
  ) => unknown;
  const handlers: Handler[] = [];
  registerCompleteBackupRoutes(
    { middlewares: { use: (handler: Handler) => handlers.push(handler) } } as never,
    async () => services,
  );

  return async (
    method: "GET" | "POST",
    options: {
      body?: string | Uint8Array;
      contentType?: string;
      contentLength?: string;
      identity?: string;
    } = {},
  ): Promise<ResponseContract> => {
    const req = Readable.from(
      options.body === undefined ? [] : [Buffer.from(options.body)],
    ) as Record<string, unknown>;
    req.method = method;
    req.url = "/api/backup/complete";
    req.headers = {
      host: "localhost",
      ...(method === "POST" ? { "idempotency-key": options.identity ?? IDENTITY } : {}),
      ...(options.contentType ? { "content-type": options.contentType } : {}),
      ...(options.contentLength ? { "content-length": options.contentLength } : {}),
    };

    let ended = false;
    let body = "";
    const headers = new Map<string, string>();
    const res = {
      statusCode: 200,
      writableEnded: false,
      headersSent: false,
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), String(value));
      },
      end(chunk?: string) {
        ended = true;
        this.writableEnded = true;
        if (chunk) body += chunk;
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
      body,
      headers: Object.fromEntries(headers),
    };
  };
}

function emptySnapshot(): StorageMigrationSnapshot {
  return {
    tasks: [],
    projects: [],
    tags: [],
    taskTags: [],
    pluginSettings: [],
    appSettings: [],
    chatMessages: [],
    pluginPermissions: [],
    templates: [],
    sections: [],
    taskComments: [],
    taskActivity: [],
    taskRelations: [],
    dailyStats: [],
    aiMemories: [],
    reminderOccurrences: [],
    reminderDeliveryLease: null,
    operationReceipts: [],
    operationReceiptAuthority: {
      scope: "task-mutations",
      prunedThroughIssuedAt: 0,
      updatedAt: new Date(0).toISOString(),
    },
    emptyChatSessions: [],
  };
}

function createRealApplicationServices(occupied = false): AppServices {
  let snapshot = emptySnapshot();
  if (occupied) {
    snapshot.appSettings.push({
      key: "font_size",
      value: "18",
      updatedAt: "2026-07-22T12:00:00.000Z",
    });
  }
  const storage = {
    captureCompleteBackupSnapshot: () => cloneStorageSnapshot(snapshot),
    isCompleteBackupRestoreReady: () => isCompleteBackupRestoreReadySnapshot(snapshot),
    getAppSetting: (key: string) => snapshot.appSettings.find((row) => row.key === key),
    restoreCompleteBackupSnapshot: (
      restored: StorageMigrationSnapshot,
      options?: Parameters<IStorage["restoreCompleteBackupSnapshot"]>[1],
    ) => {
      if (!isCompleteBackupRestoreReadySnapshot(snapshot)) {
        throw new CompleteBackupError(
          "Complete backup restore target is not empty",
          "BACKUP_TARGET_NOT_EMPTY",
        );
      }
      snapshot = cloneStorageSnapshot(restored);
      if (options?.restoreAuthority) snapshot.appSettings.push({ ...options.restoreAuthority });
      return { changes: 1 };
    },
  } as unknown as IStorage;
  const runtime = new CompleteBackupRuntimeBarrier();
  return {
    completeBackupRuntime: runtime,
    completeBackupService: new CompleteBackupApplicationService(storage, {
      runtime,
      now: () => "2026-07-22T12:00:00.000Z",
    }),
  } as unknown as AppServices;
}

async function directApplicationResponse(
  services: AppServices,
  artifact: string | Uint8Array,
  identity: string,
): Promise<{ status: number; body: unknown }> {
  try {
    return {
      status: 200,
      body: await services.completeBackupService.restoreArtifact(artifact, identity),
    };
  } catch (error) {
    const mapped = operationErrorEnvelope(error);
    return { status: mapped.status, body: mapped.body };
  }
}

function comparable(response: ResponseContract): ResponseContract {
  return {
    ...response,
    headers: Object.fromEntries(
      Object.entries(response.headers).filter(([name]) =>
        [
          "cache-control",
          "pragma",
          "x-content-type-options",
          "content-type",
          "content-disposition",
        ].includes(name),
      ),
    ),
  };
}

describe("complete backup HTTP transport parity", () => {
  it("downloads the exact artifact with sensitive attachment headers", async () => {
    const honoServices = createServices();
    const viteServices = createServices();
    const hono = await createHonoAdapter(honoServices)("GET");
    const vite = await createViteAdapter(viteServices)("GET");

    expect(comparable(vite)).toEqual(comparable(hono));
    expect(hono).toMatchObject({
      status: 200,
      body: ARTIFACT,
      headers: {
        "cache-control": "no-store",
        pragma: "no-cache",
        "x-content-type-options": "nosniff",
        "content-type": "application/json; charset=utf-8",
        "content-disposition": 'attachment; filename="junban-complete-backup.json"',
      },
    });
  });

  it("posts the raw artifact and returns one strict applied/replayed result shape", async () => {
    const honoServices = createServices();
    const viteServices = createServices();
    const options = { body: ARTIFACT, contentType: "application/json; charset=utf-8" };
    const hono = await createHonoAdapter(honoServices)("POST", options);
    const vite = await createViteAdapter(viteServices)("POST", options);

    expect(comparable(vite)).toEqual(comparable(hono));
    expect(hono.status).toBe(200);
    expect(JSON.parse(hono.body)).toEqual(RESULT);
    expect(hono.headers).toMatchObject({
      "cache-control": "no-store",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "content-type": "application/json",
    });
    expect(honoServices.completeBackupService.restoreArtifact).toHaveBeenCalledWith(
      new TextEncoder().encode(ARTIFACT),
      IDENTITY,
    );
    expect(viteServices.completeBackupService.restoreArtifact).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      IDENTITY,
    );
    expect(
      new TextDecoder().decode(
        vi.mocked(viteServices.completeBackupService.restoreArtifact).mock
          .calls[0]![0] as Uint8Array,
      ),
    ).toBe(ARTIFACT);
  });

  it("keeps Hono, Vite, and direct validation errors equivalent", async () => {
    const envelope = await createCompleteBackupEnvelope(emptySnapshot(), {
      createdAt: "2026-07-22T12:00:00.000Z",
    });
    const validArtifact = serializeCompleteBackup(envelope);
    const checksumTamper = JSON.stringify({ ...envelope, checksum: "f".repeat(64) });
    const cases = [
      { artifact: "{", identity: "invalid", occupied: false },
      { artifact: validArtifact, identity: "invalid", occupied: false },
      { artifact: checksumTamper, identity: IDENTITY, occupied: false },
      { artifact: validArtifact, identity: IDENTITY, occupied: true },
    ];

    for (const testCase of cases) {
      const options = {
        body: testCase.artifact,
        contentType: "application/json",
        identity: testCase.identity,
      };
      const honoServices = createRealApplicationServices(testCase.occupied);
      const viteServices = createRealApplicationServices(testCase.occupied);
      const directServices = createRealApplicationServices(testCase.occupied);
      const hono = await createHonoAdapter(honoServices)("POST", options);
      const vite = await createViteAdapter(viteServices)("POST", options);
      const direct = await directApplicationResponse(
        directServices,
        testCase.artifact,
        testCase.identity,
      );
      expect({ status: vite.status, body: JSON.parse(vite.body) }).toEqual({
        status: hono.status,
        body: JSON.parse(hono.body),
      });
      expect(direct).toEqual({ status: hono.status, body: JSON.parse(hono.body) });
    }
  });

  it("rejects malformed UTF-8 identically before any restore mutation", async () => {
    const malformed = Uint8Array.from([0xff]);
    const options = {
      body: malformed,
      contentType: "application/json",
      identity: IDENTITY,
    };
    const honoServices = createRealApplicationServices();
    const viteServices = createRealApplicationServices();
    const directServices = createRealApplicationServices();
    const hono = await createHonoAdapter(honoServices)("POST", options);
    const vite = await createViteAdapter(viteServices)("POST", options);
    const direct = await directApplicationResponse(directServices, malformed, IDENTITY);

    expect({ status: vite.status, body: JSON.parse(vite.body) }).toEqual({
      status: hono.status,
      body: JSON.parse(hono.body),
    });
    expect(direct).toEqual({ status: hono.status, body: JSON.parse(hono.body) });
    expect(direct.body).toMatchObject({ code: "BACKUP_UTF8_INVALID", committed: false });
  });

  it("rejects wrong content types and oversized bodies with equivalent status and envelopes", async () => {
    for (const options of [
      { body: ARTIFACT, contentType: "text/plain" },
      { body: ARTIFACT, contentType: "application/json; charset=iso-8859-1" },
      {
        body: "{}",
        contentType: "application/json",
        contentLength: String(COMPLETE_BACKUP_MAX_UTF8_BYTES + 1),
        identity: "invalid",
      },
    ]) {
      const hono = await createHonoAdapter(createServices())("POST", options);
      const vite = await createViteAdapter(createServices())("POST", options);
      expect({ status: vite.status, body: JSON.parse(vite.body) }).toEqual({
        status: hono.status,
        body: JSON.parse(hono.body),
      });
    }
  });
});
