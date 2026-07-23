import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beginNamedPerfSpan, markPerf } from "../utils/perf.js";
import { installGlobalErrorHandlers } from "./errors/error-log.js";
import { QuickCapture } from "./views/QuickCapture.js";
import "./index.css";
import "./themes/manager.js";

export function startQuickCapture(): void {
  beginNamedPerfSpan("junban:startup");
  markPerf("junban:main-entry");
  installGlobalErrorHandlers();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QuickCapture />
    </StrictMode>,
  );
}
