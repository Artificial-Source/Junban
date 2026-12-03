export type DataAction = "backup" | "check" | "read" | "preview" | "apply" | "export" | "restore";

export interface DataSectionProps {
  busy: DataAction | null;
  setBusy: (action: DataAction | null) => void;
  disabled: boolean;
}

export type BackupMessage = {
  kind: "success" | "error" | "warning";
  text: string;
  chooseAnother?: boolean;
};

export const stagedOperationBusy =
  "Another backup, restore, or export is in progress. Try again when it finishes.";
