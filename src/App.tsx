// Establish the browser or desktop session before mounting workspace data consumers.

import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  bootstrapFragmentToken,
  hasStoredToken,
  onStoredTokenInvalidated,
  setDesktopToken,
} from "./ui/api/client";
import { initTheme, applyDefaultAccentColor } from "./ui/themes/manager";
import { WorkspaceProvider } from "./ui/context/WorkspaceContext";
import { PluginProvider } from "./ui/plugins/PluginProvider";
import { AppLayout } from "./ui/app/AppLayout";
import { ConnectionScreen } from "./ui/components/ConnectionScreen";
import { desktop, isDesktop } from "./ui/desktop/bridge";
import { DesktopStatusProvider } from "./ui/desktop/DesktopStatus";
import { DesktopWindowFrame } from "./ui/desktop/DesktopWindowFrame";

// Ask for the desktop session while React renders, instead of after its first commit.
// A retry, or a remount after this answer is taken, asks again.
let launchBootstrap = isDesktop() ? desktop.bootstrap() : null;
// The effect attaches the real handlers; this keeps an early failure from counting as unhandled.
launchBootstrap?.catch(() => {});

export default function App({ children }: { children?: ReactNode }) {
  const [auth, setAuth] = useState({ connected: false, rejected: false, generation: 0 });
  const native = isDesktop();
  const [attempt, setAttempt] = useState(0);

  // Initialize the theme and accept connection links on first load or same-page navigation.
  useEffect(() => {
    initTheme();
    applyDefaultAccentColor();

    if (native) {
      let active = true;
      const reject = () => {
        if (active) setAuth((previous) => ({ ...previous, connected: false, rejected: true }));
      };
      const unsubscribe = onStoredTokenInvalidated(reject);
      const request = launchBootstrap ?? desktop.bootstrap();
      launchBootstrap = null;
      void request
        .then((token) => {
          if (!active) return;
          setDesktopToken(token);
          setAuth((previous) => ({
            connected: true,
            rejected: false,
            generation: previous.generation + 1,
          }));
        })
        .catch(reject);
      return () => {
        active = false;
        unsubscribe();
      };
    }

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
  }, [attempt, native]);

  if (!native && !auth.connected) return <ConnectionScreen rejected={auth.rejected} />;
  // The QA acceptance entry shares the same token lifecycle without starting the workspace.
  if (auth.connected && children !== undefined) {
    return <Fragment key={auth.generation}>{children}</Fragment>;
  }

  return (
    <DesktopStatusProvider>
      <DesktopWindowFrame showSkipLink={auth.connected}>
        {auth.connected ? (
          <WorkspaceProvider key={auth.generation}>
            <PluginProvider>
              <AppLayout />
            </PluginProvider>
          </WorkspaceProvider>
        ) : (
          <main className="space-y-3 p-6 text-sm text-on-surface">
            <p role="status">
              {auth.rejected
                ? "Could not connect to the Junban desktop session."
                : "Connecting to Junban…"}
            </p>
            {auth.rejected && (
              <button
                type="button"
                className="rounded-lg border border-border px-3 py-2 focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => {
                  setAuth((previous) => ({ ...previous, rejected: false }));
                  setAttempt((value) => value + 1);
                }}
              >
                Retry connection
              </button>
            )}
          </main>
        )}
      </DesktopWindowFrame>
    </DesktopStatusProvider>
  );
}
