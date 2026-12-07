import { ApiError, captureTask, generateOperationId, NetworkError } from "../api/client";

export type CaptureSubmission = {
  save: () => Promise<void>;
  mustRetry: (error: unknown) => boolean;
};

function isUnconfirmed(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && (error.retryable || error.status >= 500))
  );
}

/** One logical submission, retained in the capture document until its receipt arrives. */
export function captureSubmission(input: string): CaptureSubmission {
  const operation = generateOperationId();
  let unconfirmed = false;

  return {
    async save() {
      try {
        const receipt = await captureTask(input, operation);
        if (
          receipt?.event?.operation_id !== operation ||
          receipt.event.snapshot?.resource_type !== "task" ||
          !receipt.event.snapshot.task?.id
        ) {
          throw new NetworkError("The task receipt could not be verified.");
        }
      } catch (error) {
        unconfirmed ||= isUnconfirmed(error);
        throw error;
      }
    },
    mustRetry() {
      return unconfirmed;
    },
  };
}
