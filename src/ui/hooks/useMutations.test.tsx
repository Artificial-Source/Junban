import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, NetworkError, type MutationResponse } from "../api/client";
import {
  BUSY_NOT_SAVED,
  UNCONFIRMED_SAVE,
  formatMutationError,
  isOutcomeUnknown,
  useMutations,
} from "./useMutations";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const authority = { credential: 1, epoch: "epoch-1", accepting: true, streamOpened: true };
let live: ReturnType<typeof useMutations>;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function Probe() {
    live = useMutations(() => authority);
    return null;
  }
  act(() => root.render(<Probe />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const apiError = (status: number, code: string, retryable = true) =>
  new ApiError("failed", { status, code, retryable, requestId: "req-1" });
const busy = () => apiError(503, "storage_busy");

function receipt(operationId: string): MutationResponse {
  return {
    event: {
      revision: 2,
      operation_id: operationId,
      event_type: "task.updated",
      occurred_at: "2026-07-23T10:00:00Z",
      affected: { task_ids: [] },
      resync: { tasks: false, catalog: false, settings: false },
    },
  } as MutationResponse;
}

it("treats a busy refusal as rejected: nothing was saved, so it says so and keeps no receipt", async () => {
  let outcome!: Awaited<ReturnType<typeof live.run>>;
  await act(async () => {
    outcome = await live.run(async () => Promise.reject(busy()), { replay: true });
  });
  expect(outcome.status).toBe("rejected");
  expect(live.operations).toEqual({});
  const message = formatMutationError(busy());
  expect(message).toBe(BUSY_NOT_SAVED);
  expect(message).toMatch(/nothing was saved/i);
  expect(message).not.toMatch(/may have gone through/i);
  expect(isOutcomeUnknown(busy())).toBe(false);
});

it.each([
  ["a server fault", apiError(500, "internal_error", false)],
  ["a storage worker that failed mid-command", apiError(503, "storage_unavailable")],
  ["a 503 that is not the busy signal", apiError(503, "recovery_required", false)],
  ["a lost connection", new NetworkError("Lost reply")],
])("keeps %s ambiguous: the save may have gone through", async (_name, error) => {
  let outcome!: Awaited<ReturnType<typeof live.run>>;
  await act(async () => {
    outcome = await live.run(async () => Promise.reject(error), { replay: true });
  });
  expect(outcome.status).toBe("outcome-unknown");
  expect(Object.values(live.operations)).toEqual([{ status: "outcome-unknown", canRetry: true }]);
  expect(isOutcomeUnknown(error)).toBe(true);
  expect(UNCONFIRMED_SAVE).toMatch(/may have gone through/);
});

it("keeps an unconfirmed save retryable when its replay is refused as busy", async () => {
  const execute = vi
    .fn<(operationId: string) => Promise<MutationResponse>>()
    .mockRejectedValueOnce(new NetworkError("Lost reply"))
    .mockRejectedValueOnce(busy())
    .mockImplementationOnce(async (operationId) => receipt(operationId));
  let outcome!: Awaited<ReturnType<typeof live.run>>;
  await act(async () => {
    outcome = await live.run(execute, { replay: true });
  });
  const { operationId } = outcome;
  expect(outcome.status).toBe("outcome-unknown");

  // The first attempt may have landed, so a busy answer to the replay proves nothing about it.
  await act(async () => {
    outcome = await live.retry(operationId);
  });
  expect(outcome.status).toBe("outcome-unknown");
  expect(live.operations[operationId]).toEqual({ status: "outcome-unknown", canRetry: true });

  await act(async () => {
    outcome = await live.retry(operationId);
  });
  expect(outcome.status).toBe("confirmed");
  expect(execute.mock.calls.map(([id]) => id)).toEqual([operationId, operationId, operationId]);
});
