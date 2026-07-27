/**
 * Shared ToolContext factory for CLI, MCP, and other tool hosts.
 */

import type { AppServices } from "../../bootstrap.js";
import type { ToolContext } from "./types.js";

/** Build a ToolContext from the bootstrapped AppServices. */
export function createToolContext(services: AppServices): ToolContext {
  return {
    taskService: services.taskService,
    projectService: services.projectService,
    tagService: services.tagService,
    statsService: services.statsService,
    storage: services.storage,
    aiMemoryService: services.aiMemoryService,
  };
}
