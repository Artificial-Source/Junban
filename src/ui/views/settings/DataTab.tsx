import { useFormDraft, useWorkspace } from "../../context/WorkspaceContext";
import { BackupSection } from "./data/BackupSection";
import { ExportSection } from "./data/ExportSection";
import { ImportSection } from "./data/ImportSection";
import { RestoreSection } from "./data/RestoreSection";
import type { DataAction } from "./data/shared";

export function DataTab() {
  const { restartRequired } = useWorkspace();
  const [busy, setBusy] = useFormDraft<DataAction | null>(
    "data.busy",
    null,
    (action) => action !== null,
  );
  const section = { busy, setBusy, disabled: busy !== null || restartRequired };

  return (
    <div className="space-y-8">
      <div className="max-w-2xl">
        <h2 className="text-lg font-semibold text-on-surface">Data</h2>
        <p className="mt-1 text-sm text-on-surface-muted">Back up, import, or export your tasks.</p>
      </div>

      <BackupSection {...section} />
      <ImportSection {...section} />
      <ExportSection {...section} />
      <RestoreSection {...section} />
    </div>
  );
}
