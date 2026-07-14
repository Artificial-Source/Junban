import { Hono, type Context } from "hono";
import type { AppServices } from "../bootstrap.js";
import { CommentContentInput } from "../core/types.js";
import { createTaskComment } from "../core/task-comments.js";
import { PostCommitDurabilityError, postCommitDurabilityErrorBody } from "../core/errors.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
  operationIdFromUrl,
  type ApplicationMutationOptions,
} from "../application/operations.js";
import {
  operationJsonBody,
  operationResponse as canonicalOperationResponse,
} from "./operation-response.js";

function taskOperationResponse<T>(
  c: Context,
  operation: () => Promise<T>,
  successStatus: Parameters<typeof canonicalOperationResponse>[2] = 200,
): Promise<Response> {
  return canonicalOperationResponse(c, operation, successStatus, {
    includeCommittedValue: true,
  });
}

function mutationOptions(c: Context): ApplicationMutationOptions | undefined {
  return applicationMutationOptionsFromIdempotencyKey(c.req.header("Idempotency-Key"));
}

export function taskRoutes(services: AppServices): Hono {
  const app = new Hono();
  const operations = createApplicationOperations(services, {
    mutationGateway: createApplicationMutationReplayGateway(),
    surfaceCommittedPersistencePending: true,
  });

  app.get("/", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.list({
        ...(c.req.query("search") ? { search: c.req.query("search") } : {}),
        ...(c.req.query("projectId") ? { projectId: c.req.query("projectId") } : {}),
        ...(c.req.query("status") ? { status: c.req.query("status") } : {}),
      }),
    ),
  );

  app.post("/", (c) =>
    taskOperationResponse(
      c,
      async () => operations.tasks.create(await operationJsonBody(c), mutationOptions(c)),
      201,
    ),
  );
  app.get("/relations", (c) => taskOperationResponse(c, () => operations.tasks.listRelations()));
  app.get("/reminders/due", (c) => taskOperationResponse(c, () => operations.tasks.dueReminders()));
  app.get("/tree", (c) => taskOperationResponse(c, () => operations.tasks.tree()));

  app.post("/bulk/complete", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.bulkComplete(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/completion/undo", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.undoCompletion(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/update/undo", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.undoUpdate(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/delete/undo", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.undoDelete(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/bulk/delete", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.bulkDelete(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/bulk/update", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.bulkUpdate(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/reorder", (c) =>
    taskOperationResponse(c, async () => {
      await operations.tasks.reorder(await operationJsonBody(c), mutationOptions(c));
      return { ok: true };
    }),
  );
  app.post("/import", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.import(await operationJsonBody(c), mutationOptions(c)),
    ),
  );
  app.post("/restore", (c) =>
    taskOperationResponse(
      c,
      async () => operations.tasks.restore(await operationJsonBody(c), mutationOptions(c)),
      201,
    ),
  );

  app.get("/:id", (c) =>
    taskOperationResponse(c, () => operations.tasks.get(operationIdFromUrl(c.req.url))),
  );
  app.post("/:id/complete", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.complete(operationIdFromUrl(c.req.url, 1), mutationOptions(c)),
    ),
  );
  app.post("/:id/uncomplete", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.uncomplete(operationIdFromUrl(c.req.url, 1), mutationOptions(c)),
    ),
  );
  app.post("/:id/indent", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.indent(operationIdFromUrl(c.req.url, 1), mutationOptions(c)),
    ),
  );
  app.post("/:id/outdent", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.outdent(operationIdFromUrl(c.req.url, 1), mutationOptions(c)),
    ),
  );
  app.get("/:id/children", (c) =>
    taskOperationResponse(c, () => operations.tasks.children(operationIdFromUrl(c.req.url, 1))),
  );
  app.get("/:id/relations", (c) =>
    taskOperationResponse(c, () => operations.tasks.getRelations(operationIdFromUrl(c.req.url, 1))),
  );
  app.post("/:id/relations", (c) =>
    taskOperationResponse(
      c,
      async () => {
        await operations.tasks.addRelation(
          operationIdFromUrl(c.req.url, 1),
          await operationJsonBody(c),
          mutationOptions(c),
        );
        return { ok: true };
      },
      201,
    ),
  );
  app.delete("/:id/relations/:relatedId", (c) =>
    taskOperationResponse(
      c,
      () =>
        operations.tasks.removeRelation(
          operationIdFromUrl(c.req.url, 2),
          operationIdFromUrl(c.req.url),
          mutationOptions(c),
        ),
      204,
    ),
  );

  // Comments and activity retain their independently owned Milestone 2 behavior.
  app.get("/:id/comments", async (c) => {
    const taskId = operationIdFromUrl(c.req.url, 1);
    return c.json(services.storage.listTaskComments(taskId));
  });
  app.post("/:id/comments", async (c) => {
    const taskId = operationIdFromUrl(c.req.url, 1);
    const task = await services.taskService.get(taskId);
    if (!task) return c.json({ error: `Task not found: ${taskId}` }, 404);
    const parsed = CommentContentInput.safeParse(await operationJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
    }
    try {
      return c.json(await createTaskComment(services, taskId, parsed.data.content), 201);
    } catch (error) {
      if (error instanceof PostCommitDurabilityError) {
        return c.json(postCommitDurabilityErrorBody(error), 503);
      }
      throw error;
    }
  });
  app.get("/:id/activity", async (c) => {
    const taskId = operationIdFromUrl(c.req.url, 1);
    return c.json(services.storage.listTaskActivity(taskId));
  });

  app.patch("/:id", (c) =>
    taskOperationResponse(c, async () =>
      operations.tasks.update(
        operationIdFromUrl(c.req.url),
        await operationJsonBody(c),
        mutationOptions(c),
      ),
    ),
  );
  app.delete("/:id", (c) =>
    taskOperationResponse(c, () =>
      operations.tasks.delete(operationIdFromUrl(c.req.url), mutationOptions(c)),
    ),
  );

  return app;
}
