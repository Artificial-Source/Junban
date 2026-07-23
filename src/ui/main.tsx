import {
  isPackagedDesktopRenderer,
  listenForPackagedDesktopRuntimeFailure,
  loadPackagedDesktopRuntimeConfig,
  loadPackagedQuickCaptureRuntimeConfig,
  normalizeDesktopRuntimeError,
  restorePackagedDesktopPreCutoverBackup,
  retryPackagedDesktopRuntimeConfig,
  setPackagedDesktopRuntimePort,
  type DesktopRuntimeStartupError,
} from "./desktop-runtime-config.js";

let applicationGraphStarted = false;
let disposeApplicationGraph: (() => void) | null = null;
let runtimeFailureListenerInstalled = false;
let runtimeFailureGeneration = 0;

async function ensureRuntimeFailureListener(): Promise<void> {
  if (runtimeFailureListenerInstalled) return;
  await listenForPackagedDesktopRuntimeFailure((error) => {
    runtimeFailureGeneration += 1;
    renderDesktopRecovery(error);
  });
  runtimeFailureListenerInstalled = true;
}

async function installMainNativeLifecycle(): Promise<void> {
  // This bridge is deliberately loaded before packaged runtime admission. It
  // contains no application or storage graph imports, so recovery can still
  // acknowledge native Quit when the sidecar never becomes ready.
  const { installNativeLifecycleEarly } = await import("./native-lifecycle.js");
  await installNativeLifecycleEarly();
}

async function startApplicationGraph(expectedGeneration = runtimeFailureGeneration): Promise<void> {
  const { startApplication } = await import("./start-application.js");
  if (expectedGeneration !== runtimeFailureGeneration) return;
  disposeApplicationGraph = startApplication();
  applicationGraphStarted = true;
}

async function startQuickCaptureGraph(): Promise<void> {
  const { startQuickCapture } = await import("./start-quick-capture.js");
  startQuickCapture();
}

function renderQuickCaptureDesktopFailure(): void {
  const root = document.getElementById("root");
  if (!root) return;
  root.replaceChildren();

  const main = document.createElement("main");
  main.setAttribute("aria-labelledby", "quick-capture-startup-title");
  main.style.cssText =
    "max-width:32rem;margin:10vh auto;padding:2rem;font:16px/1.5 system-ui,sans-serif;color:#202124;background:#fff";
  const heading = document.createElement("h1");
  heading.id = "quick-capture-startup-title";
  heading.tabIndex = -1;
  heading.textContent = "Quick Capture is unavailable";
  const alert = document.createElement("p");
  alert.setAttribute("role", "alert");
  alert.textContent =
    "Junban could not safely connect Quick Capture to desktop storage. Open the main Junban window to review startup recovery, then reopen Quick Capture.";
  main.append(heading, alert);
  root.append(main);
  heading.focus();
}

function renderDesktopRecovery(initialError: unknown): void {
  const root = document.getElementById("root");
  if (!root) return;
  if (applicationGraphStarted) {
    disposeApplicationGraph?.();
    disposeApplicationGraph = null;
    applicationGraphStarted = false;
  }
  root.replaceChildren();

  const main = document.createElement("main");
  main.setAttribute("aria-labelledby", "desktop-recovery-title");
  main.style.cssText =
    "max-width:42rem;margin:10vh auto;padding:2rem;font:16px/1.5 system-ui,sans-serif;color:#202124";
  const heading = document.createElement("h1");
  heading.id = "desktop-recovery-title";
  heading.textContent = "Junban could not open desktop storage";
  const alert = document.createElement("div");
  alert.setAttribute("role", "alert");
  alert.setAttribute("aria-live", "polite");
  const code = document.createElement("p");
  const message = document.createElement("p");
  const log = document.createElement("p");
  const actions = document.createElement("div");
  actions.style.cssText =
    "display:flex;gap:.75rem;flex-wrap:wrap;align-items:end;margin-top:1.5rem";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  const portLabel = document.createElement("label");
  portLabel.textContent = "Loopback port ";
  const port = document.createElement("input");
  port.type = "number";
  port.min = "1";
  port.max = "65535";
  port.step = "1";
  port.value = "4822";
  port.inputMode = "numeric";
  portLabel.append(port);
  const resetPort = document.createElement("button");
  resetPort.type = "button";
  resetPort.textContent = "Save port and repair runtime config";
  const recoveryLabel = document.createElement("label");
  const acceptDataLoss = document.createElement("input");
  acceptDataLoss.type = "checkbox";
  recoveryLabel.append(
    acceptDataLoss,
    " I understand that restoring the pre-cutover backup permanently discards later desktop changes",
  );
  const restoreBackup = document.createElement("button");
  restoreBackup.type = "button";
  restoreBackup.textContent = "Restore verified pre-cutover backup";
  restoreBackup.disabled = true;
  const explanation = document.createElement("p");
  explanation.textContent =
    "Junban will not open the legacy browser database or fall back to direct storage. Choose another local port only if the configured port is unavailable. Pre-cutover restore is manual and permanently loses every change made after server authority began.";

  function setError(value: unknown): void {
    const error: DesktopRuntimeStartupError = normalizeDesktopRuntimeError(value);
    code.textContent = `Error code: ${error.code}`;
    message.textContent = error.message;
    log.textContent = `Redacted diagnostics: ${error.logLocation}`;
  }

  async function recover(operation: () => Promise<unknown>): Promise<void> {
    retry.disabled = true;
    resetPort.disabled = true;
    restoreBackup.disabled = true;
    acceptDataLoss.disabled = true;
    port.disabled = true;
    alert.setAttribute("aria-busy", "true");
    try {
      // A failed readiness invoke may have reached native code but lost its
      // response. Retry it before sidecar admission; the retained bridge
      // listener is reused rather than installed again.
      await installMainNativeLifecycle();
      await ensureRuntimeFailureListener();
      const expectedGeneration = runtimeFailureGeneration;
      await operation();
      await startApplicationGraph(expectedGeneration);
    } catch (error) {
      setError(error);
      retry.disabled = false;
      resetPort.disabled = false;
      restoreBackup.disabled = !acceptDataLoss.checked;
      acceptDataLoss.disabled = false;
      port.disabled = false;
      alert.removeAttribute("aria-busy");
    }
  }

  retry.addEventListener("click", () => {
    void recover(retryPackagedDesktopRuntimeConfig);
  });
  resetPort.addEventListener("click", () => {
    const selectedPort = Number(port.value);
    void recover(() => setPackagedDesktopRuntimePort(selectedPort));
  });
  acceptDataLoss.addEventListener("change", () => {
    restoreBackup.disabled = !acceptDataLoss.checked;
  });
  restoreBackup.addEventListener("click", () => {
    if (!acceptDataLoss.checked) return;
    void recover(restorePackagedDesktopPreCutoverBackup);
  });

  setError(initialError);
  alert.append(code, message, log);
  actions.append(retry, portLabel, resetPort);
  main.append(heading, alert, explanation, actions, recoveryLabel, restoreBackup);
  root.append(main);
  retry.focus();
}

async function main(): Promise<void> {
  const quickCapture = window.location.pathname === "/quick-capture";
  const packagedDesktop = isPackagedDesktopRenderer();
  if (!quickCapture) {
    try {
      await installMainNativeLifecycle();
    } catch (error) {
      // Tauri development retains its existing app startup behavior. A
      // packaged renderer must not admit its sidecar or application graph
      // until native readiness has been positively confirmed.
      if (packagedDesktop) {
        renderDesktopRecovery(error);
        return;
      }
    }
  }

  if (!packagedDesktop) {
    await (quickCapture ? startQuickCaptureGraph() : startApplicationGraph());
    return;
  }

  if (quickCapture) {
    try {
      await loadPackagedQuickCaptureRuntimeConfig();
      await startQuickCaptureGraph();
    } catch {
      renderQuickCaptureDesktopFailure();
    }
    return;
  }

  try {
    await ensureRuntimeFailureListener();
    const expectedGeneration = runtimeFailureGeneration;
    await loadPackagedDesktopRuntimeConfig();
    await startApplicationGraph(expectedGeneration);
  } catch (error) {
    renderDesktopRecovery(error);
  }
}

void main();
