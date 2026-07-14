import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App.js";
import "./index.css";
import "./themes/manager.js"; // Initialize theme before render
import { beginNamedPerfSpan, markPerf } from "../utils/perf.js";
import { installGlobalErrorHandlers } from "./errors/error-log.js";
import { installNativeLifecycleEarly, isMainApplicationRenderer } from "./native-lifecycle.js";

const QuickCapture = lazy(() =>
  import("./views/QuickCapture.js").then((module) => ({ default: module.QuickCapture })),
);

/** Render the isolated quick-capture view for its dedicated renderer path. */
const isQuickCapture = !isMainApplicationRenderer();

beginNamedPerfSpan("junban:startup");
markPerf("junban:main-entry");
installGlobalErrorHandlers();
// Only the main renderer owns tray/OS shutdown and runtime bootstrap. The
// Quick Capture renderer must remain an isolated, stateful event client.
if (isMainApplicationRenderer()) installNativeLifecycleEarly();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isQuickCapture ? (
      <Suspense fallback={null}>
        <QuickCapture />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
