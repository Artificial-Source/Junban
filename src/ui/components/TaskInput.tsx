import { useGeneralSettings } from "../context/SettingsContext.js";
import { TaskInputCore, type TaskInputCoreProps } from "./TaskInputCore.js";

export type TaskInputProps = Omit<TaskInputCoreProps, "defaultPriority">;

/** Application input wired to the persisted general-settings defaults. */
export function TaskInput(props: TaskInputProps) {
  const { settings } = useGeneralSettings();
  return <TaskInputCore {...props} defaultPriority={settings.default_priority} />;
}
