import { useId } from "react";
import type { SettingDefinitionInfo } from "../../api/index.js";
import { usePluginSettingsState, type PluginSettingWriteState } from "./plugin-settings-state.js";

// ── Plugin Settings ──────────────────────────────────

export function PluginSettings({
  pluginId,
  definitions,
  disabled = false,
}: {
  pluginId: string;
  definitions: SettingDefinitionInfo[];
  disabled?: boolean;
}) {
  const { snapshot, reload, write, retry } = usePluginSettingsState(pluginId);
  const { values, loadState, writeStates } = snapshot;

  if (loadState.status === "loading") {
    return (
      <p className="text-xs text-on-surface-muted" role="status">
        Loading settings...
      </p>
    );
  }

  if (loadState.status === "error") {
    return (
      <div role="alert" className="rounded-md border border-error/30 bg-error/5 p-2 text-xs">
        <p className="text-error">
          Plugin settings could not be loaded.{loadState.error ? ` ${loadState.error}` : ""}
        </p>
        <button
          type="button"
          className="mt-2 rounded border border-border px-2 py-1 font-medium text-on-surface-secondary hover:bg-surface-secondary"
          onClick={() => void reload()}
        >
          Retry settings
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {definitions.map((def) => (
        <SettingField
          key={def.id}
          definition={def}
          value={values[def.id] ?? def.default}
          writeState={writeStates[def.id]}
          disabled={disabled}
          onChange={(value) => write(def.id, value)}
          onRetry={() => retry(def.id)}
        />
      ))}
    </div>
  );
}

function SettingField({
  definition,
  value,
  writeState,
  onChange,
  onRetry,
  disabled,
}: {
  definition: SettingDefinitionInfo;
  value: unknown;
  writeState: PluginSettingWriteState | undefined;
  onChange: (value: unknown) => void;
  onRetry: () => void;
  disabled: boolean;
}) {
  const inputId = useId();
  const pending = writeState?.status === "pending";
  const fieldDisabled = disabled || pending;

  return (
    <div aria-busy={pending || undefined}>
      <label htmlFor={inputId} className="block text-xs font-medium text-on-surface-secondary mb-1">
        {definition.name}
        {definition.description && (
          <span className="font-normal text-on-surface-muted ml-1">— {definition.description}</span>
        )}
      </label>
      {definition.type === "text" && (
        <input
          id={inputId}
          type="text"
          aria-label={definition.name}
          value={String(value ?? "")}
          disabled={fieldDisabled}
          placeholder={definition.placeholder}
          onChange={(event) => onChange(event.target.value)}
          className="w-full px-2 py-1 text-sm border border-border rounded bg-surface text-on-surface"
        />
      )}
      {definition.type === "number" && (
        <input
          id={inputId}
          type="number"
          aria-label={definition.name}
          value={Number(value ?? 0)}
          disabled={fieldDisabled}
          min={definition.min}
          max={definition.max}
          onChange={(event) => onChange(Number(event.target.value))}
          className="w-24 px-2 py-1 text-sm border border-border rounded bg-surface text-on-surface"
        />
      )}
      {definition.type === "boolean" && (
        <label
          htmlFor={inputId}
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus-within:outline-2 focus-within:outline-solid focus-within:outline-offset-2 focus-within:outline-focus focus-within:ring-2 focus-within:ring-focus focus-within:ring-offset-2 ${
            fieldDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
          } ${value ? "bg-accent-action" : "bg-surface-tertiary"}`}
        >
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(value)}
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
              value ? "translate-x-4.5" : "translate-x-0.5"
            }`}
          />
        </label>
      )}
      {definition.type === "select" && (
        <select
          id={inputId}
          value={String(value ?? "")}
          disabled={fieldDisabled}
          onChange={(event) => onChange(event.target.value)}
          className="px-2 py-1 text-sm border border-border rounded bg-surface text-on-surface"
        >
          {definition.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      )}
      {writeState?.status === "pending" && (
        <p className="mt-1 text-xs text-on-surface-muted" role="status">
          Saving {definition.name}...
        </p>
      )}
      {writeState?.status === "error" && (
        <div className="mt-1 text-xs text-error" role="alert">
          <p>
            {definition.name} is not saved. Your draft is retained. {writeState.error}
          </p>
          <button
            type="button"
            className="mt-1 rounded border border-current px-2 py-1 font-medium hover:bg-error/10"
            disabled={disabled}
            onClick={onRetry}
          >
            Retry {definition.name}
          </button>
        </div>
      )}
    </div>
  );
}
