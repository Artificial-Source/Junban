/**
 * @vitest-environment node
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN_EVENT_TYPES, PLUGIN_EVENT_TYPES } from "../../src/ui/api/events";

const contract = JSON.parse(
  readFileSync(join(process.cwd(), "openapi/junban-v1.json"), "utf8"),
) as { components: { schemas: { CommittedEventTypeDto: { enum: string[] } } } };
const emitted = [...contract.components.schemas.CommittedEventTypeDto.enum].sort();

describe("committed event types", () => {
  it("knows every event type the server contract lists, and no others", () => {
    expect([...KNOWN_EVENT_TYPES].sort()).toEqual(emitted);
  });

  it("lists every plugin event the server contract lists", () => {
    expect([...PLUGIN_EVENT_TYPES].sort()).toEqual(
      emitted.filter((eventType) => eventType.startsWith("plugin.")),
    );
  });
});
