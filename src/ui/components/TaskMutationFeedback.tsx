/** Inline result for the submitting control. Its button owns pending feedback. */
import { AlertCircle } from "lucide-react";
import { UNCONFIRMED_SAVE } from "../hooks/useMutations";

export type MutationFeedbackState = "idle" | "pending" | "error" | "outcome-unknown";

interface TaskMutationFeedbackProps {
  state: MutationFeedbackState;
  message?: string | null;
  onRetry?: () => void;
  onRefresh?: () => void;
  className?: string;
}

export function TaskMutationFeedback({
  state,
  message,
  onRetry,
  onRefresh,
  className = "",
}: TaskMutationFeedbackProps) {
  if (state === "idle" || state === "pending") return null;

  if (state === "outcome-unknown") {
    return (
      <div
        role="alert"
        className={`rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-(color:--text-color-warning) ${className}`}
      >
        <p>{message ?? UNCONFIRMED_SAVE}</p>
        {(onRetry || onRefresh) && (
          <div className="mt-1 flex flex-wrap gap-2">
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="min-h-11 rounded-md px-2 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
              >
                Retry same change
              </button>
            )}
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="min-h-11 rounded-md px-2 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
              >
                Check the list
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={`flex items-start gap-1.5 rounded-md border border-error/30 bg-error/5 p-2 text-xs text-(color:--text-color-error) ${className}`}
    >
      <AlertCircle size={12} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
      <div className="flex-1">
        <p>{message ?? "Could not complete the action."}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-1 min-h-11 rounded-md px-2 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
