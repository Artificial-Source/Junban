import { describe, expect, it } from "vitest";
import {
  extractQuickCaptureRequestId,
  parseQuickCaptureAck,
  parseQuickCaptureRequest,
  QUICK_CAPTURE_ACK_EVENT,
  QUICK_CAPTURE_PROTOCOL_VERSION,
  QUICK_CAPTURE_REQUEST_EVENT,
  type QuickCaptureRequestPayload,
} from "../../src/ui/quick-capture-protocol.js";

const validRequest: QuickCaptureRequestPayload = {
  requestId: "junban-1.1.123456789012345678901",
  task: {
    title: "Buy milk",
    priority: 1,
    tags: ["groceries"],
    project: "Home",
    dueDate: "2026-07-14T10:30:00.000Z",
    dueTime: true,
    recurrence: null,
    estimatedMinutes: 15,
    deadline: null,
    isSomeday: false,
    dreadLevel: null,
  },
};

describe("quick capture protocol", () => {
  it("uses canonical versioned event names and accepts a bounded request", () => {
    expect(QUICK_CAPTURE_PROTOCOL_VERSION).toBe(1);
    expect(QUICK_CAPTURE_REQUEST_EVENT).toBe("junban://quick-capture/v1/request");
    expect(QUICK_CAPTURE_ACK_EVENT).toBe("junban://quick-capture/v1/ack");
    expect(parseQuickCaptureRequest(validRequest)).toEqual(validRequest);
  });

  it("rejects unknown fields at every request level", () => {
    expect(parseQuickCaptureRequest({ ...validRequest, extra: true })).toBeNull();
    expect(
      parseQuickCaptureRequest({
        ...validRequest,
        task: { ...validRequest.task, description: "not in the protocol" },
      }),
    ).toBeNull();
  });

  it("rejects malformed and unbounded request values", () => {
    expect(parseQuickCaptureRequest({ ...validRequest, requestId: "bad id" })).toBeNull();
    expect(
      parseQuickCaptureRequest({
        ...validRequest,
        task: { ...validRequest.task, title: "x".repeat(501) },
      }),
    ).toBeNull();
    expect(
      parseQuickCaptureRequest({
        ...validRequest,
        task: { ...validRequest.task, tags: ["x".repeat(101)] },
      }),
    ).toBeNull();
    expect(
      parseQuickCaptureRequest({
        ...validRequest,
        task: { ...validRequest.task, dueDate: "tomorrow" },
      }),
    ).toBeNull();
  });

  it("extracts only a valid correlation ID from malformed requests", () => {
    expect(
      extractQuickCaptureRequestId({ requestId: "junban-1.1.123456789012345678901", task: null }),
    ).toBe("junban-1.1.123456789012345678901");
    expect(extractQuickCaptureRequestId({ requestId: "bad id" })).toBeNull();
    expect(extractQuickCaptureRequestId("junban-1.1.123456789012345678901")).toBeNull();
  });

  it("accepts each strict acknowledgement state", () => {
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "durably-acknowledged",
      }),
    ).toEqual({ requestId: "junban-1.1.123456789012345678901", state: "durably-acknowledged" });
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "committed-persistence-pending",
        message: "Saving is still finishing.",
        retryable: false,
      }),
    ).not.toBeNull();
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "failed",
        commitState: "unknown",
        message: "Confirmation was unavailable.",
        retryable: true,
      }),
    ).not.toBeNull();
  });

  it("rejects malformed, unsafe, or extended acknowledgements", () => {
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "durably-acknowledged",
        message: "unexpected",
      }),
    ).toBeNull();
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "committed-persistence-pending",
        message: "Saving",
        retryable: true,
      }),
    ).toBeNull();
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "failed",
        commitState: "maybe",
        message: "No",
        retryable: true,
      }),
    ).toBeNull();
    expect(
      parseQuickCaptureAck({
        requestId: "junban-1.1.123456789012345678901",
        state: "failed",
        commitState: "unknown",
        message: "x".repeat(501),
        retryable: true,
      }),
    ).toBeNull();
  });
});
