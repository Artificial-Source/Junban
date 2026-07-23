import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beginNamedPerfSpan, markPerf } from "../utils/perf.js";
import { App } from "./App.js";
import { installGlobalErrorHandlers } from "./errors/error-log.js";
import { installNativeLifecycleEarly } from "./native-lifecycle.js";
import "./index.css";
import "./themes/manager.js";

export function startApplication(): () => void {
  beginNamedPerfSpan("junban:startup");
  markPerf("junban:main-entry");
  installGlobalErrorHandlers();
  installNativeLifecycleEarly();

  const root = createRoot(document.getElementById("root")!);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return () => root.unmount();
}
