import { useState } from "react";
import { ApiError, exportTasks } from "../../../api/client";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { isDesktop } from "../../../desktop/bridge";
import { downloadDesktopArtifact } from "../../../desktop/download";
import { SettingsStatusBanner } from "../settingsComponents";
import { downloadBlob, primaryButtonClass } from "../settingsHelpers";
import type { DataSectionProps } from "./shared";

const EXPORT_FORMATS: { value: "json" | "csv" | "markdown"; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
];

export function ExportSection({ busy, setBusy, disabled }: DataSectionProps) {
  const { showToast } = useWorkspace();
  const native = isDesktop();
  const [exportFormat, setExportFormat] = useState<"json" | "csv" | "markdown">("json");
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const handleExport = async () => {
    setBusy("export");
    setExportMessage(null);
    try {
      if (native) {
        const extension = exportFormat === "markdown" ? "md" : exportFormat;
        const saved = await downloadDesktopArtifact(`junban-tasks.${extension}`, () =>
          exportTasks({ format: exportFormat }),
        );
        showToast("success", `Saved ${saved} to Downloads`);
        return;
      }
      downloadBlob(await exportTasks({ format: exportFormat }));
      showToast("success", "Export downloaded");
    } catch (error) {
      setExportMessage(
        error instanceof Error && (native || error instanceof ApiError)
          ? error.message
          : "Export failed.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold text-on-surface">Export</h3>
      <label className="block max-w-md space-y-1.5">
        <span className="text-sm text-on-surface">Format</span>
        <select
          disabled={disabled}
          value={exportFormat}
          onChange={(event) => setExportFormat(event.target.value as "json" | "csv" | "markdown")}
          className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-on-surface"
        >
          {EXPORT_FORMATS.map((format) => (
            <option key={format.value} value={format.value}>
              {format.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        data-desktop-download={native || undefined}
        disabled={disabled}
        onClick={() => void handleExport()}
        className={primaryButtonClass(disabled)}
      >
        {busy === "export" ? "Exporting…" : "Export"}
      </button>
      {exportMessage && <SettingsStatusBanner kind="error">{exportMessage}</SettingsStatusBanner>}
    </section>
  );
}
