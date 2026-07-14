import type { ReactNode } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary.js";
import { TaskProvider } from "../context/TaskContext.js";
import { PluginProvider } from "../context/PluginContext.js";
import { UndoProvider } from "../context/UndoContext.js";
import { SettingsProvider } from "../context/SettingsContext.js";
import { ApplicationLifecycleProvider } from "../context/ApplicationLifecycleContext.js";
import { RecoveryNoticeProvider } from "../context/RecoveryNoticeContext.js";
import { UpdaterProvider } from "../context/UpdaterContext.js";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary>
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <UpdaterProvider>
            <SettingsProvider>
              <TaskProvider>
                <PluginProvider>
                  <UndoProvider>{children}</UndoProvider>
                </PluginProvider>
              </TaskProvider>
            </SettingsProvider>
          </UpdaterProvider>
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>
    </ErrorBoundary>
  );
}
