import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { setDefaultLogLevel } from "../../src/utils/logger.js";

setDefaultLogLevel("error");
const [, , source, privateValue] = process.argv;
if (!source || !privateValue) throw new Error("Expected source vault path and private mode");

try {
  const storage = new MarkdownBackend(source, privateValue === "true");
  storage.initialize();
  storage.setAppSetting("migration-race", "must-not-commit");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 73;
}
