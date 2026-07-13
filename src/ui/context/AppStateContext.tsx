import { createContext, useContext, type ReactNode } from "react";
import type { Task, Project as ProjectType, Section } from "../../core/types.js";
import type { ViewInfo } from "../api/plugins.js";
import type { View } from "../hooks/useRouting.js";
import type { GeneralSettings } from "./SettingsContext.js";

export interface DataLoadState {
  status: "loading" | "ready" | "error";
  hasData: boolean;
  error: string | null;
}

export interface ScopedDataLoadState extends DataLoadState {
  scopeId: string | null;
}

/** Read-only app state shared across views via context. */
export interface AppState {
  currentView: View;
  projects: ProjectType[];
  projectLoadState: DataLoadState;
  retryProjects: () => void;
  selectedProjectId: string | null;
  selectedRouteTaskId: string | null;
  selectedPluginViewId: string | null;
  selectedFilterId: string | null;
  selectedTaskId: string | null;
  multiSelectedIds: Set<string>;
  featureSettings: GeneralSettings;
  pluginViews: ViewInfo[];
  sections: Section[];
  sectionLoadState: ScopedDataLoadState;
  retrySections: () => void;
  availableTags: string[];
  tagLoadState: DataLoadState;
  retryTags: () => void;
  tasks: Task[];
}

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ value, children }: { value: AppState; children: ReactNode }) {
  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState(): AppState {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error("useAppState must be used within AppStateProvider");
  return ctx;
}
