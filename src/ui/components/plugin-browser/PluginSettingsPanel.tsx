import { useState, useEffect, useCallback, useId, useLayoutEffect, useRef } from "react";
import { api, type SettingDefinitionInfo } from "../../api/index.js";
import { sanitizeUrlsInTextForLogging } from "../../../utils/url-sanitizer.js";

// ── Plugin Settings ──────────────────────────────────

type PluginSettingWriteState =
  | { status: "pending"; value: unknown }
  | { status: "error"; value: unknown; error: string };

export function PluginSettings({
  pluginId,
  definitions,
  disabled = false,
}: {
  pluginId: string;
  definitions: SettingDefinitionInfo[];
  disabled?: boolean;
}) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [loadState, setLoadState] = useState<{
    status: "loading" | "ready" | "error";
    error: string | null;
  }>({ status: "loading", error: null });
  const [writeStates, setWriteStates] = useState<Record<string, PluginSettingWriteState>>({});
  const mountedRef = useRef(false);
  const currentPluginIdRef = useRef<string | null>(null);
  const pluginVisitSequenceRef = useRef(0);
  const loadSequenceRef = useRef(0);
  const writeSequenceRef = useRef(0);
  const latestKeyWriteRef = useRef<Record<string, number>>({});
  const writeTailsRef = useRef(new Map<string, Promise<void>>());
  const writeStatesRef = useRef(writeStates);

  const updateWriteStates = useCallback(
    (
      updater: (
        current: Record<string, PluginSettingWriteState>,
      ) => Record<string, PluginSettingWriteState>,
    ) => {
      setWriteStates((current) => {
        const next = updater(current);
        writeStatesRef.current = next;
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
    };
  }, []);

  useLayoutEffect(() => {
    currentPluginIdRef.current = pluginId;
    pluginVisitSequenceRef.current += 1;
  }, [pluginId]);

  const loadSettings = useCallback(async () => {
    const loadSequence = ++loadSequenceRef.current;
    const pluginVisitSequence = pluginVisitSequenceRef.current;
    const requestedPluginId = pluginId;
    setLoadState({ status: "loading", error: null });
    try {
      const data = await api.getPluginSettings(requestedPluginId);
      if (
        !mountedRef.current ||
        loadSequence !== loadSequenceRef.current ||
        currentPluginIdRef.current !== requestedPluginId ||
        pluginVisitSequenceRef.current !== pluginVisitSequence
      )
        return;
      setValues(data);
      setWriteStates({});
      writeStatesRef.current = {};
      setLoadState({ status: "ready", error: null });
    } catch (error) {
      if (
        !mountedRef.current ||
        loadSequence !== loadSequenceRef.current ||
        currentPluginIdRef.current !== requestedPluginId ||
        pluginVisitSequenceRef.current !== pluginVisitSequence
      )
        return;
      const message = sanitizeUrlsInTextForLogging(
        error instanceof Error ? error.message : "Plugin settings are temporarily unavailable",
      );
      setLoadState({ status: "error", error: message });
    }
  }, [pluginId]);

  useEffect(() => {
    setValues({});
    setWriteStates({});
    writeStatesRef.current = {};
    void loadSettings();
  }, [loadSettings]);

  const writeSetting = useCallback(
    (key: string, value: unknown) => {
      const writeSequence = ++writeSequenceRef.current;
      const pluginVisitSequence = pluginVisitSequenceRef.current;
      const queueKey = `${pluginId}:${key}`;
      latestKeyWriteRef.current[queueKey] = writeSequence;
      updateWriteStates((current) => ({
        ...current,
        [key]: { status: "pending", value },
      }));

      const prior = writeTailsRef.current.get(queueKey);
      const persisted = prior
        ? prior.then(() => api.updatePluginSetting(pluginId, key, value))
        : api.updatePluginSetting(pluginId, key, value);
      const settled = persisted.catch(() => undefined);
      writeTailsRef.current.set(queueKey, settled);
      void settled.finally(() => {
        if (writeTailsRef.current.get(queueKey) === settled) {
          writeTailsRef.current.delete(queueKey);
        }
      });

      void persisted.then(
        () => {
          if (
            !mountedRef.current ||
            currentPluginIdRef.current !== pluginId ||
            pluginVisitSequenceRef.current !== pluginVisitSequence ||
            latestKeyWriteRef.current[queueKey] !== writeSequence
          )
            return;
          updateWriteStates((current) => {
            const next = { ...current };
            delete next[key];
            return next;
          });
        },
        (error: unknown) => {
          if (
            !mountedRef.current ||
            currentPluginIdRef.current !== pluginId ||
            pluginVisitSequenceRef.current !== pluginVisitSequence ||
            latestKeyWriteRef.current[queueKey] !== writeSequence
          )
            return;
          const message = sanitizeUrlsInTextForLogging(
            error instanceof Error ? error.message : "This setting could not be saved",
          );
          updateWriteStates((current) => ({
            ...current,
            [key]: { status: "error", value, error: message },
          }));
        },
      );
    },
    [pluginId, updateWriteStates],
  );

  const handleChange = useCallback(
    (key: string, value: unknown) => {
      setValues((current) => ({ ...current, [key]: value }));
      writeSetting(key, value);
    },
    [writeSetting],
  );

  const retryWrite = useCallback(
    (key: string) => {
      const failed = writeStatesRef.current[key];
      if (!failed || failed.status !== "error") return;
      writeSetting(key, failed.value);
    },
    [writeSetting],
  );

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
          onClick={() => void loadSettings()}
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
          onChange={(value) => handleChange(def.id, value)}
          onRetry={() => retryWrite(def.id)}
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

  return (
    <div>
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
          disabled={disabled}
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
          disabled={disabled}
          min={definition.min}
          max={definition.max}
          onChange={(event) => onChange(Number(event.target.value))}
          className="w-24 px-2 py-1 text-sm border border-border rounded bg-surface text-on-surface"
        />
      )}
      {definition.type === "boolean" && (
        <label
          htmlFor={inputId}
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-2 ${
            disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
          } ${value ? "bg-accent" : "bg-surface-tertiary"}`}
        >
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(value)}
            disabled={disabled}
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
          disabled={disabled}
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
