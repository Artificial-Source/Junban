interface TaskMutationFeedbackProps {
  message: string | null;
  id?: string;
  className?: string;
}

/** Small, action-owned error surface for task mutation failures. */
export function TaskMutationFeedback({
  message,
  id,
  className = "mt-2 text-xs text-error",
}: TaskMutationFeedbackProps) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className={className}>
      {message}
    </p>
  );
}

export function taskMutationThrownMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
