export type LiveUpdatesState = "connected" | "paused" | "reconnecting";

export function LiveUpdatesBanner({
  state,
  onReconnect,
}: {
  state: LiveUpdatesState;
  onReconnect: () => void;
}) {
  return (
    <div role="status">
      {state !== "connected" && (
        <div className="flex flex-wrap items-center gap-x-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-(color:--text-color-warning)">
          <span>Live updates paused. This view may be out of date.</span>
          <button
            type="button"
            onClick={onReconnect}
            aria-disabled={state === "reconnecting"}
            className="min-h-11 rounded-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-0"
          >
            {state === "reconnecting" ? "Reconnecting…" : "Reconnect"}
          </button>
        </div>
      )}
    </div>
  );
}
