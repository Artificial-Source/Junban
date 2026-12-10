import { useFormDraft, useWorkspace } from "../../context/WorkspaceContext";
import { BackupSection } from "./data/BackupSection";
import { ExportSection } from "./data/ExportSection";
import { ImportSection } from "./data/ImportSection";
import { RestoreSection } from "./data/RestoreSection";
import type { DataAction } from "./data/shared";
import { useAutomaticBackups } from "./data/useAutomaticBackups";

export function DataTab() {
  const { restartRequired } = useWorkspace();
  const [busy, setBusy] = useFormDraft<DataAction | null>(
    "data.busy",
    null,
    (action) => action !== null,
  );
  const section = { busy, setBusy, disabled: busy !== null || restartRequired };
  const automatic = useAutomaticBackups();

  return (
    <div className="space-y-8">
      <div className="max-w-2xl">
        <h2 className="text-lg font-semibold text-on-surface">Data</h2>
        <p className="mt-1 text-sm text-on-surface-muted">Back up, import, or export your tasks.</p>
      </div>

      <BackupSection {...section} automatic={automatic} />
      <ImportSection {...section} />
      <ExportSection {...section} />
      <RestoreSection {...section} automatic={automatic} />
    </div>
  );
}
