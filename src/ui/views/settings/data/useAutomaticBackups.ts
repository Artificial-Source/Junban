import { useCallback, useEffect, useState } from "react";
import {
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

  return { status, loadFailed, saving, saveFailed, setEnabled };
}

export function lastAutomaticBackup(status: AutomaticBackupsResponse): string {
  const latest = status.backups[0];
  if (!latest) return "No automatic backup yet.";
  return `Last automatic backup: ${formatRelativeDate(latest.date)} at ${formatTimestampTime(latest.created_at)}.`;
}
