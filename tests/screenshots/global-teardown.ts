import { readdirSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * Best-effort cleanup after the capture run.
 *
 * The built-in plugin loader (shared with the ordinary E2E suite) stages
 * activated extensions under `.junban-builtin-<id>-<random>/` in the working
 * directory during dev runs and does not remove them. They are disposable runtime
 * artifacts. This teardown removes any left in the repo root so the screenshot
 * workflow leaves a clean working tree. It never throws — housekeeping must not
 * fail an otherwise-successful capture.
 */
export default async function globalTeardown(): Promise<void> {
  const root = process.cwd();
  try {
    for (const entry of readdirSync(root)) {
      if (entry.startsWith(".junban-builtin-")) {
        rmSync(path.join(root, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // best-effort only
  }
}
