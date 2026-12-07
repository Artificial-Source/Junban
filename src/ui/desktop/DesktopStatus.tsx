import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { desktop, isDesktop, type DesktopStatus } from "./bridge";

type StatusContext = {
  status: DesktopStatus | null;
  error: string | null;
  refresh: () => Promise<void>;
  setAutostart: (enabled: boolean) => Promise<boolean>;
};

const DesktopContext = createContext<StatusContext | null>(null);

function MainStatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef({ revision: 0 });
  const refresh = useCallback(async () => {
    const current = ++request.current.revision;
    try {
      const value = await desktop.status();
      if (current !== request.current.revision) return;
      setStatus(value);
      setError(null);
    } catch (err) {
      if (current !== request.current.revision) return;
      setError(err instanceof Error ? err.message : "Could not read desktop status.");
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const generation = request.current;
    let unlisten: (() => void) | undefined;
    void desktop
      .onPluginWarning(() => void refresh())
      .then((stop) => {
        if (disposed) stop();
        else {
          unlisten = stop;
          void refresh();
        }
      })
      .catch(() => {
        if (!disposed) void refresh();
      });
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      generation.revision++;
      unlisten?.();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  async function setAutostart(enabled: boolean) {
    const confirmed = await desktop.setAutostart(enabled);
    request.current.revision++;
    setStatus((previous) => previous && { ...previous, autostart: confirmed });
    void refresh();
    return confirmed;
  }

  return (
    <DesktopContext value={{ status, error, refresh, setAutostart }}>{children}</DesktopContext>
  );
}

export function DesktopStatusProvider({ children }: { children: ReactNode }) {
  if (!isDesktop()) return children;
  return <MainStatusProvider>{children}</MainStatusProvider>;
}

export function useDesktopStatus() {
  return useContext(DesktopContext);
}

export function DesktopPluginWarning({ workspace = false }: { workspace?: boolean }) {
  const warning = useDesktopStatus()?.status?.plugin_warning;
  if (!warning) return null;
  return (
    <p
      role="status"
      className={
        workspace
          ? "border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-on-surface"
          : "mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-on-surface"
      }
    >
      {warning}
    </p>
  );
}
