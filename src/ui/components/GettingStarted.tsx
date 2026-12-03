import { SettingsStatusBanner } from "../views/settings/settingsComponents";
import { useSettingsSave } from "../views/settings/useSettingsSave";
import { WorkspaceSetup } from "./WorkspaceSetup";

const EXAMPLES = ["Return library books tomorrow p2", "Water herbs every:weekly"];

interface GettingStartedProps {
  onChooseExample: (text: string) => void;
  canChooseExample: boolean;
  onDismiss: () => void;
  onOpenAiSettings: () => void;
}

export function GettingStarted({
  onChooseExample,
  canChooseExample,
  onDismiss,
  onOpenAiSettings,
}: GettingStartedProps) {
  const state = useSettingsSave();
  return (
    <section className="mb-3 animate-fade-in rounded-lg border border-border bg-surface-secondary p-4 motion-reduce:animate-none">
      <h2 className="text-sm font-semibold text-on-surface">Start with one task</h2>
      <p className="mt-1 text-sm text-on-surface-secondary">
        Your tasks are saved on the computer running Junban. No account needed.
      </p>
      <div className="mt-2 flex flex-col gap-2 md:flex-row md:flex-wrap">
        {EXAMPLES.map((text) => (
          <button
            key={text}
            type="button"
            disabled={!canChooseExample}
            onClick={() => onChooseExample(text)}
            className="min-h-11 rounded-md border border-border px-3 py-1.5 text-left font-mono text-xs text-on-surface-secondary hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:text-on-surface-muted disabled:hover:bg-transparent md:min-h-8"
          >
            {text}
          </button>
        ))}
        <button
          type="button"
          disabled={state.savingKey !== null}
          onClick={onDismiss}
          className="min-h-11 self-start rounded-md px-2 text-sm text-on-surface-muted underline hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
        >
          Not now
        </button>
      </div>
      {state.error && <SettingsStatusBanner kind="error">{state.error}</SettingsStatusBanner>}
      <WorkspaceSetup state={state} onFinish={onDismiss} onOpenAiSettings={onOpenAiSettings} />
    </section>
  );
}
