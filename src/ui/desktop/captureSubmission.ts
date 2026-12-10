import { ApiError, captureTask, generateOperationId, NetworkError } from "../api/client";
import { isBusy } from "../hooks/useMutations";

export type CaptureSubmission = {
  save: () => Promise<void>;
  mustRetry: () => boolean;
};

function isUnconfirmed(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && !isBusy(error) && (error.retryable || error.status >= 500))
  );
}

/** One logical submission, retained in the capture document until its receipt arrives. */
export function captureSubmission(input: string): CaptureSubmission {
  const operation = generateOperationId();
  let unconfirmed = false;

  return {
    async save() {
      try {
        const receipt = await captureTask({ input }, operation);
        if (
          receipt?.event?.operation_id !== operation ||
          receipt.event.snapshot?.resource_type !== "task" ||
          !receipt.event.snapshot.task?.id
        ) {
          throw new NetworkError("The task receipt could not be verified.");
        }
      } catch (error) {
        // The owner looks for this operation's receipt before it reads the text. A definite
        // rejection of the same text therefore proves that no earlier attempt saved the task.
        if (error instanceof ApiError && [400, 413, 422].includes(error.status)) {
          unconfirmed = false;
        } else {
          unconfirmed ||= isUnconfirmed(error);
        }
        throw error;
      }
    },
    mustRetry() {
      return unconfirmed;
    },
  };
}
