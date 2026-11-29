import { Fragment, useEffect, useState, type ReactNode } from "react";
import { bootstrapFragmentToken, hasStoredToken, onStoredTokenInvalidated } from "./ui/api/client";
import { initTheme, applyDefaultAccentColor } from "./ui/themes/manager";
import { WorkspaceProvider } from "./ui/context/WorkspaceContext";
import { PluginProvider } from "./ui/plugins/PluginProvider";
import { AppLayout } from "./ui/app/AppLayout";
import { ConnectionScreen } from "./ui/components/ConnectionScreen";

export default function App({ children }: { children?: ReactNode }) {
  const [auth, setAuth] = useState({ connected: false, rejected: false, generation: 0 });

  // Initialize the theme and accept connection links on first load or same-page navigation.
  useEffect(() => {
    initTheme();
    applyDefaultAccentColor();

    const authenticateFromLocation = () => {
      const replaced = bootstrapFragmentToken();
      if (replaced || hasStoredToken()) {
        setAuth((previous) => ({
          connected: true,
          rejected: false,
          generation: previous.generation + (replaced ? 1 : 0),
        }));
      }
    };

    const unsubscribe = onStoredTokenInvalidated(() => {
      setAuth((previous) => ({ ...previous, connected: false, rejected: true }));
    });
    authenticateFromLocation();
    window.addEventListener("hashchange", authenticateFromLocation);
    return () => {
      unsubscribe();
      window.removeEventListener("hashchange", authenticateFromLocation);
    };
  }, []);

  if (!auth.connected) {
    return <ConnectionScreen rejected={auth.rejected} />;
  }

  // The QA acceptance entry shares the same token lifecycle without starting the workspace.
  if (children !== undefined) return <Fragment key={auth.generation}>{children}</Fragment>;

  return (
    <WorkspaceProvider key={auth.generation}>
      <PluginProvider>
        <AppLayout />
      </PluginProvider>
    </WorkspaceProvider>
  );
}
