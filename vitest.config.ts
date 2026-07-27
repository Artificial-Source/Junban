import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const alias = { "@": path.resolve(__dirname, "src") };

export default defineConfig({
  resolve: { alias },
  test: {
    globals: true,
    restoreMocks: true,
    setupFiles: ["tests/ui/setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "coverage",
      thresholds: {
        lines: 55,
        functions: 55,
        branches: 50,
        statements: 55,
        "vite-api-routes/**/*.ts": {
          lines: 30,
          functions: 80,
          branches: 30,
          statements: 30,
        },
      },
      exclude: [
        "coverage/**",
        "dist/**",
        "dist-node/**",
        "src-tauri/**",
        "tests/**",
        "vite.config.ts",
        "vitest.config.ts",
      ],
    },
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
          exclude: [
            "tests/ui/**",
            "tests/**/components/**/*.test.tsx",
            "tests/cli/executable.test.ts",
            "tests/cli/tool-executable.test.ts",
          ],
          globals: true,
          restoreMocks: true,
        },
      },
      {
        resolve: { alias },
        test: {
          name: "ui",
          include: ["tests/ui/**/*.test.ts", "tests/ui/**/*.test.tsx"],
          environment: "jsdom",
          globals: true,
          restoreMocks: true,
          setupFiles: ["tests/ui/setup.ts"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "plugin-ui",
          include: ["tests/**/components/**/*.test.tsx"],
          exclude: ["tests/ui/**"],
          environment: "jsdom",
          globals: true,
          restoreMocks: true,
          setupFiles: ["tests/ui/setup.ts"],
        },
      },
    ],
  },
});
