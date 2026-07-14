import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/index.js";
import {
  StructuredContentRenderer,
  type StructuredContent,
} from "../components/StructuredContentRenderer.js";
import { PluginErrorBoundary } from "../components/sidebar/PluginErrorBoundary.js";
import type { ViewInfo } from "../api/plugins.js";
import { resolveBuiltinComponent, type BuiltinPluginComponent } from "../context/builtin-views.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";

interface PluginViewProps {
  viewId: string;
  viewInfo?: ViewInfo;
}

type PluginViewLoadStatus = "initial" | "loading" | "ready" | "refreshing" | "error";

interface PluginViewLoadState {
  status: PluginViewLoadStatus;
  hasData: boolean;
  error: string | null;
}

const INITIAL_LOAD_STATE: PluginViewLoadState = {
  status: "initial",
  hasData: false,
  error: null,
};

function pluginViewError(error: unknown, fallback: string): string {
  return sanitizeUrlsInTextForLogging(error instanceof Error ? error.message : fallback);
}

export function PluginView({ viewId, viewInfo }: PluginViewProps) {
  const isStructured = viewInfo?.contentType === "structured";
  const isReact = viewInfo?.contentType === "react";
  const contentIdentity = `${viewId}:${isStructured ? "structured" : "text"}`;
  const componentIdentity = `${viewId}:${viewInfo?.pluginId ?? "unknown"}`;

  const [content, setContent] = useState<string | null>(null);
  const [contentLoadState, setContentLoadState] = useState<PluginViewLoadState>(INITIAL_LOAD_STATE);
  const contentRef = useRef<string | null>(null);
  const contentIdentityRef = useRef(contentIdentity);
  const contentRequestSequenceRef = useRef(0);
  const pollingPausedRef = useRef(false);
  const activeContentRequestRef = useRef<{
    identity: string;
    promise: Promise<void>;
  } | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      contentRequestSequenceRef.current += 1;
      activeContentRequestRef.current = null;
    };
  }, []);

  const loadContent = useCallback(async (): Promise<void> => {
    if (isReact) return;
    if (activeContentRequestRef.current?.identity === contentIdentity) {
      return activeContentRequestRef.current.promise;
    }

    const requestSequence = ++contentRequestSequenceRef.current;
    const hasData = contentIdentityRef.current === contentIdentity && contentRef.current !== null;
    setContentLoadState({
      status: hasData ? "refreshing" : "loading",
      hasData,
      error: null,
    });

    const request = (async () => {
      try {
        const text = await api.getPluginViewContent(viewId);
        if (isStructured) {
          try {
            JSON.parse(text);
          } catch {
            throw new Error("Plugin view returned invalid structured content");
          }
        }
        if (
          !mountedRef.current ||
          requestSequence !== contentRequestSequenceRef.current ||
          contentIdentityRef.current !== contentIdentity
        )
          return;
        contentRef.current = text;
        pollingPausedRef.current = false;
        setContent(text);
        setContentLoadState({ status: "ready", hasData: true, error: null });
      } catch (error) {
        if (
          !mountedRef.current ||
          requestSequence !== contentRequestSequenceRef.current ||
          contentIdentityRef.current !== contentIdentity
        )
          return;
        const message = pluginViewError(error, "Plugin view content is temporarily unavailable");
        pollingPausedRef.current = true;
        setContentLoadState({ status: "error", hasData, error: message });
        recordDiagnostic(
          "plugin-view",
          hasData
            ? "Plugin view refresh failed; last-known content was retained"
            : "Plugin view content could not be loaded",
          { viewId, error: message },
          "warn",
        );
      }
    })();

    activeContentRequestRef.current = { identity: contentIdentity, promise: request };
    await request.finally(() => {
      if (activeContentRequestRef.current?.promise === request) {
        activeContentRequestRef.current = null;
      }
    });
  }, [contentIdentity, isReact, isStructured, viewId]);

  useEffect(() => {
    if (isReact) return;
    contentRequestSequenceRef.current += 1;
    activeContentRequestRef.current = null;
    contentIdentityRef.current = contentIdentity;
    contentRef.current = null;
    pollingPausedRef.current = false;
    setContent(null);
    setContentLoadState(INITIAL_LOAD_STATE);
    void loadContent();

    const interval = globalThis.setInterval(
      () => {
        if (!pollingPausedRef.current) void loadContent();
      },
      isStructured ? 500 : 1000,
    );
    return () => {
      globalThis.clearInterval(interval);
      contentRequestSequenceRef.current += 1;
      activeContentRequestRef.current = null;
    };
  }, [contentIdentity, isReact, isStructured, loadContent]);

  const [resolvedComponent, setResolvedComponent] = useState<BuiltinPluginComponent | null>(null);
  const [componentLoadState, setComponentLoadState] =
    useState<PluginViewLoadState>(INITIAL_LOAD_STATE);
  const [componentRetrySequence, setComponentRetrySequence] = useState(0);
  const componentRequestSequenceRef = useRef(0);

  useEffect(() => {
    if (!isReact) return;
    const directComponent = viewInfo?.component ?? null;
    if (directComponent) {
      setResolvedComponent(() => directComponent);
      setComponentLoadState({ status: "ready", hasData: true, error: null });
      return;
    }

    const pluginId = viewInfo?.pluginId;
    const requestSequence = ++componentRequestSequenceRef.current;
    let cancelled = false;
    let retryTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    let finishRetryWait: (() => void) | null = null;
    setResolvedComponent(null);
    setComponentLoadState({ status: "loading", hasData: false, error: null });

    const wait = (delay: number) =>
      new Promise<void>((resolve) => {
        const finish = () => {
          retryTimer = null;
          finishRetryWait = null;
          resolve();
        };
        finishRetryWait = finish;
        retryTimer = globalThis.setTimeout(finish, delay);
      });

    void (async () => {
      if (!pluginId) throw new Error("Plugin view is missing its plugin identity");
      let latestError: unknown = new Error(`Plugin "${pluginId}" component is not ready`);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const component = await resolveBuiltinComponent(pluginId);
          if (cancelled || requestSequence !== componentRequestSequenceRef.current) return;
          if (component) {
            setResolvedComponent(() => component);
            setComponentLoadState({ status: "ready", hasData: true, error: null });
            return;
          }
        } catch (error) {
          if (cancelled || requestSequence !== componentRequestSequenceRef.current) return;
          latestError = error;
        }
        if (attempt < 2) {
          await wait(250 * 2 ** attempt);
          if (cancelled || requestSequence !== componentRequestSequenceRef.current) return;
        }
      }
      throw latestError;
    })().catch((error: unknown) => {
      if (cancelled || requestSequence !== componentRequestSequenceRef.current) return;
      const message = pluginViewError(error, "Plugin component could not be loaded");
      setComponentLoadState({ status: "error", hasData: false, error: message });
      recordDiagnostic(
        "plugin-view",
        "Plugin component could not be resolved",
        { viewId, pluginId, error: message },
        "warn",
      );
    });

    return () => {
      cancelled = true;
      componentRequestSequenceRef.current += 1;
      if (retryTimer !== null) globalThis.clearTimeout(retryTimer);
      finishRetryWait?.();
    };
  }, [componentIdentity, componentRetrySequence, isReact, viewId, viewInfo]);

  const handleCommand = useCallback(async (commandId: string) => {
    await api.executePluginCommand(commandId);
  }, []);

  const structuredContent = useMemo(() => {
    if (!isStructured || content === null) return null;
    return JSON.parse(content) as StructuredContent;
  }, [content, isStructured]);

  if (isReact) {
    if (resolvedComponent) {
      const PluginComponent = resolvedComponent;
      return (
        <PluginErrorBoundary pluginId={viewInfo?.pluginId ?? "unknown"}>
          <PluginComponent />
        </PluginErrorBoundary>
      );
    }
    if (componentLoadState.status === "error") {
      return (
        <div className="p-6 text-sm" role="alert">
          <p className="text-error">
            Plugin view could not be loaded.
            {componentLoadState.error ? ` ${componentLoadState.error}` : ""}
          </p>
          <button
            type="button"
            className="mt-2 rounded border border-border px-3 py-1.5 font-medium text-on-surface-secondary hover:bg-surface-secondary"
            onClick={() => setComponentRetrySequence((current) => current + 1)}
          >
            Retry plugin view
          </button>
        </div>
      );
    }
    return (
      <div className="p-6 text-on-surface-muted text-sm" role="status">
        Loading plugin view...
      </div>
    );
  }

  const recovery = contentLoadState.status === "error" && (
    <div className="mb-4 rounded-lg border border-error/30 bg-error/5 p-3" role="alert">
      <p className="text-sm text-error">
        {contentLoadState.hasData
          ? "Plugin view could not be refreshed. Showing the last known content."
          : "Plugin view could not be loaded."}
        {contentLoadState.error ? ` ${contentLoadState.error}` : ""}
      </p>
      <button
        type="button"
        className="mt-2 rounded border border-border px-3 py-1.5 text-sm font-medium text-on-surface-secondary hover:bg-surface-secondary"
        onClick={() => void loadContent()}
      >
        Retry plugin view
      </button>
    </div>
  );

  if (!contentLoadState.hasData && contentLoadState.status !== "error") {
    return (
      <div className="p-6 text-on-surface-muted text-sm" role="status">
        Loading plugin view...
      </div>
    );
  }

  if (!contentLoadState.hasData) return <div className="p-6">{recovery}</div>;

  return (
    <div className={isStructured ? "p-6 max-w-lg mx-auto" : undefined}>
      {recovery}
      {contentLoadState.status === "refreshing" && (
        <p className="mb-2 text-xs text-on-surface-muted" role="status">
          Refreshing plugin view...
        </p>
      )}
      {isStructured && structuredContent ? (
        <StructuredContentRenderer content={structuredContent} onCommand={handleCommand} />
      ) : (
        <pre className="whitespace-pre-wrap text-sm text-on-surface-secondary font-mono">
          {content}
        </pre>
      )}
    </div>
  );
}

export { PluginErrorBoundary };
