import { defineConfig } from "vitest/config";
import { sharedViteConfig } from "./vite.config.ts";

export default defineConfig({
  // Reuse Vite aliases (same-origin ORT asset paths) and browser resolve conditions.
  ...sharedViteConfig,
  define: { __JUNBAN_QA__: "true" },
  resolve: {
    ...sharedViteConfig.resolve,
    conditions: ["browser", "module", "import"],
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "tests/unit/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    // Vitest 5 clears mock history between tests without resetting implementations.
    clearMocks: true,
  },
});
