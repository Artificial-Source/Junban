import { Bot } from "lucide-react";
import { memo } from "react";

interface TypingIndicatorProps {
  mode?: "panel" | "view";
}

export const TypingIndicator = memo(function TypingIndicator({
  mode = "panel",
}: TypingIndicatorProps) {
  const isView = mode === "view";
  const avatarSize = isView ? 28 : 24;
  const iconSize = isView ? 14 : 12;

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="flex items-start gap-2">
      <span className="sr-only">AI is preparing a response.</span>
      <div
        aria-hidden="true"
        className="shrink-0 rounded-full bg-accent-action/10 text-accent-foreground flex items-center justify-center animate-pulse"
        style={{ width: avatarSize, height: avatarSize }}
      >
        <Bot size={iconSize} />
      </div>
      <div
        aria-hidden="true"
        className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-surface-tertiary"
      >
        <div className="typing-shimmer w-20 h-1 rounded-full" />
      </div>
    </div>
  );
});
