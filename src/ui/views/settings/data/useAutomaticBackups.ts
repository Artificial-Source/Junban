import { useCallback, useEffect, useState } from "react";
import {
  deleteAutomaticBackups,
  generateOperationId,
  getAutomaticBackups,
  setAutomaticBackups,
} from "../../../api/client";
import type { AutomaticBackupsResponse } from "../../../api/types";
import { formatRelativeDate, formatTimestampTime } from "../../../lib/dates";

export type AutomaticBackups = {
  /** `null` until loaded, or when the status could not be read. */
  status: AutomaticBackupsResponse | null;
  loadFailed: boolean;
  saving: boolean;
  saveFailed: boolean;
  setEnabled: (enabled: boolean) => void;
  /** Remove every kept copy. */
  deleteAll: () => void;
};

export function useAutomaticBackups(): AutomaticBackups {
  const [status, setStatus] = useState<AutomaticBackupsResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    let live = true;
    getAutomaticBackups().then(
      (loaded) => {
        if (live) setStatus(loaded);
      },
      () => {
        if (live) setLoadFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    setSaving(true);
    setSaveFailed(false);
    setAutomaticBackups(enabled, generateOperationId())
      .then(setStatus, () => setSaveFailed(true))
      .finally(() => setSaving(false));
  }, []);

  const deleteAll = useCallback(() => {
    setSaving(true);
    setSaveFailed(false);
    deleteAutomaticBackups()
      .then(setStatus, () => setSaveFailed(true))
      .finally(() => setSaving(false));
  }, []);

  return { status, loadFailed, saving, saveFailed, setEnabled, deleteAll };
}

export function lastAutomaticBackup(status: AutomaticBackupsResponse): string {
  // A copy left over from before an upgrade can't be restored, so it isn't "the last one".
  const latest = status.backups.find((backup) => backup.restorable);
  if (!latest) {
    return status.backups.length > 0
      ? "No automatic backup that can be restored yet."
      : "No automatic backup yet.";
  }
  return `Last automatic backup: ${formatRelativeDate(latest.date)} at ${formatTimestampTime(latest.created_at)}.`;
}
