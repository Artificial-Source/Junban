import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api } from "../../api/index.js";
import { sanitizeUrlsInTextForLogging } from "../../../utils/url-sanitizer.js";

export type PluginSettingWriteState =
  | { status: "pending"; value: unknown }
  | { status: "error"; value: unknown; error: string };

export interface PluginSettingsSnapshot {
  values: Record<string, unknown>;
  loadState: {
    status: "loading" | "ready" | "error";
    error: string | null;
  };
  writeStates: Record<string, PluginSettingWriteState>;
}

interface PluginSettingsRecord {
  snapshot: PluginSettingsSnapshot;
  listeners: Set<() => void>;
  loadPromise: Promise<void> | null;
  loadSequence: number;
  revision: number;
  keyRevisions: Map<string, number>;
  writeSequence: number;
  latestKeyWrites: Map<string, number>;
  writeTails: Map<string, Promise<void>>;
}

const records = new Map<string, PluginSettingsRecord>();

function createRecord(): PluginSettingsRecord {
  return {
    snapshot: {
      values: {},
      loadState: { status: "loading", error: null },
      writeStates: {},
    },
    listeners: new Set(),
    loadPromise: null,
    loadSequence: 0,
    revision: 0,
    keyRevisions: new Map(),
    writeSequence: 0,
    latestKeyWrites: new Map(),
    writeTails: new Map(),
  };
}

function getRecord(pluginId: string): PluginSettingsRecord {
  let record = records.get(pluginId);
  if (!record) {
    record = createRecord();
    records.set(pluginId, record);
  }
  return record;
}

function publish(
  record: PluginSettingsRecord,
  update: (current: PluginSettingsSnapshot) => PluginSettingsSnapshot,
): void {
  record.snapshot = update(record.snapshot);
  for (const listener of record.listeners) listener();
}

function safeMessage(error: unknown, fallback: string): string {
  return sanitizeUrlsInTextForLogging(error instanceof Error ? error.message : fallback);
}

function loadSettings(pluginId: string, force: boolean): Promise<void> {
  const record = getRecord(pluginId);
  if (record.loadPromise) return record.loadPromise;
  if (!force && record.snapshot.loadState.status === "ready") return Promise.resolve();

  const sequence = ++record.loadSequence;
  const startingRevision = record.revision;
  publish(record, (current) => ({
    ...current,
    loadState: { status: "loading", error: null },
  }));

  const load = (async () => {
    try {
      const data = await api.getPluginSettings(pluginId);
      if (record.loadSequence !== sequence) return;

      const values = { ...data };
      for (const [key, revision] of record.keyRevisions) {
        if (revision > startingRevision) values[key] = record.snapshot.values[key];
      }
      publish(record, (current) => ({
        ...current,
        values,
        loadState: { status: "ready", error: null },
      }));
    } catch (error) {
      if (record.loadSequence !== sequence) return;
      publish(record, (current) => ({
        ...current,
        loadState: {
          status: "error",
          error: safeMessage(error, "Plugin settings are temporarily unavailable"),
        },
      }));
    }
  })();

  record.loadPromise = load;
  void load.finally(() => {
    if (record.loadPromise === load) record.loadPromise = null;
  });
  return load;
}

function writeSetting(pluginId: string, key: string, value: unknown): void {
  const record = getRecord(pluginId);
  const sequence = ++record.writeSequence;
  record.latestKeyWrites.set(key, sequence);
  record.revision += 1;
  record.keyRevisions.set(key, record.revision);
  publish(record, (current) => ({
    ...current,
    values: { ...current.values, [key]: value },
    writeStates: {
      ...current.writeStates,
      [key]: { status: "pending", value },
    },
  }));

  const prior = record.writeTails.get(key) ?? Promise.resolve();
  const persisted = prior.then(() => api.updatePluginSetting(pluginId, key, value));
  const tail = persisted.catch(() => undefined);
  record.writeTails.set(key, tail);

  void persisted.then(
    () => {
      if (record.latestKeyWrites.get(key) !== sequence) return;
      publish(record, (current) => {
        const writeStates = { ...current.writeStates };
        delete writeStates[key];
        return { ...current, writeStates };
      });
    },
    (error: unknown) => {
      if (record.latestKeyWrites.get(key) !== sequence) return;
      publish(record, (current) => ({
        ...current,
        writeStates: {
          ...current.writeStates,
          [key]: {
            status: "error",
            value,
            error: safeMessage(error, "This setting could not be saved"),
          },
        },
      }));
    },
  );
  void tail.finally(() => {
    if (record.writeTails.get(key) === tail) record.writeTails.delete(key);
  });
}

export function usePluginSettingsState(pluginId: string): {
  snapshot: PluginSettingsSnapshot;
  reload: () => Promise<void>;
  write: (key: string, value: unknown) => void;
  retry: (key: string) => void;
} {
  const subscribe = useCallback(
    (listener: () => void) => {
      const record = getRecord(pluginId);
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
    [pluginId],
  );
  const getSnapshot = useCallback(() => getRecord(pluginId).snapshot, [pluginId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    const record = getRecord(pluginId);
    const hasUnresolvedWrite =
      Object.keys(record.snapshot.writeStates).length > 0 || record.writeTails.size > 0;
    // Revisit an idle record from the backend so uninstall/reinstall or another
    // surface cannot leave a process-lifetime cache stale. Pending/error drafts
    // instead keep their exact state and join the existing per-key tail.
    const refreshIdleRecord = record.snapshot.loadState.status === "ready" && !hasUnresolvedWrite;
    void loadSettings(pluginId, refreshIdleRecord);
  }, [pluginId]);

  const reload = useCallback(() => loadSettings(pluginId, true), [pluginId]);
  const write = useCallback(
    (key: string, value: unknown) => writeSetting(pluginId, key, value),
    [pluginId],
  );
  const retry = useCallback(
    (key: string) => {
      const failed = getRecord(pluginId).snapshot.writeStates[key];
      if (failed?.status === "error") writeSetting(pluginId, key, failed.value);
    },
    [pluginId],
  );

  return { snapshot, reload, write, retry };
}

/** Clear process-lifetime state between isolated UI tests. */
export function resetPluginSettingsPanelStateForTests(): void {
  for (const record of records.values()) record.listeners.clear();
  records.clear();
}
