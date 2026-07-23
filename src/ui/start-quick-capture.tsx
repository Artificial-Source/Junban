import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QuickCapture } from "./views/QuickCapture.js";
import "./index.css";

export function startQuickCapture(): void {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QuickCapture />
    </StrictMode>,
  );
}
