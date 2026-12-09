// Quick Capture is its own document: opening it need not mount the main workspace.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CaptureWindow } from "./ui/desktop/CaptureWindow";
import { applyDefaultAccentColor, initTheme } from "./ui/themes/manager";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

initTheme();
applyDefaultAccentColor();
createRoot(root).render(
  <StrictMode>
    <CaptureWindow />
  </StrictMode>,
);
