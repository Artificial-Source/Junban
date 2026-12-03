import { useState } from "react";
import { SettingsStatusBanner } from "../views/settings/settingsComponents";
import { primaryButtonClass } from "../views/settings/settingsHelpers";
import { desktop } from "./bridge";

export function DesktopRestart({ reason }: { reason: string }) {
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restart() {
    setRestarting(true);
    setError(null);
    try {
      await desktop.restart();
    } catch (err) {
      setRestarting(false);
      setError(err instanceof Error ? err.message : "Could not restart Junban. Try again.");
    }
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto max-w-lg space-y-4 p-6 text-on-surface"
    >
      <h1 className="text-lg font-semibold">Restart required</h1>
      <p className="text-sm text-on-surface-muted">{reason}</p>
      {error && <SettingsStatusBanner kind="error">{error}</SettingsStatusBanner>}
      <button
        type="button"
        className={primaryButtonClass(restarting)}
        disabled={restarting}
        onClick={() => void restart()}
      >
        {restarting ? "Restarting Junban…" : "Restart Junban"}
      </button>
    </main>
  );
}
