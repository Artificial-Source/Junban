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
    include: ["tests/cli/executable.test.ts", "tests/cli/tool-executable.test.ts"],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
