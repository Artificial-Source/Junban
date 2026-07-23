import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installNativeLifecycleEarly } from "./native-lifecycle.js";
import "./index.css";

export function startApplication(): void {
  installNativeLifecycleEarly();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
