import { describe, it, expect } from "vitest";
import { generateId, getNextOccurrenceId } from "../../src/utils/ids.js";

describe("generateId", () => {
  it("returns a string of length 21", () => {
    const id = generateId();
    expect(typeof id).toBe("string");
    expect(id).toHaveLength(21);
  });

  it("uses only URL-safe characters", () => {
    const id = generateId();
    expect(id).toMatch(/^[0-9A-Za-z_-]+$/);
  });

  it("generates unique IDs", () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateId()));
    expect(ids.size).toBe(100);
  });
});

describe("getNextOccurrenceId", () => {
  it("derives one stable URL-safe ID", () => {
    const source = "000000000000000000000";
    expect(getNextOccurrenceId(source)).toBe("000000000000000000001");
    expect(getNextOccurrenceId(source)).toBe(getNextOccurrenceId(source));
  });

  it("maps legacy IDs into the normal fixed-length identity space", () => {
    const id = getNextOccurrenceId("legacy task ID");
    expect(id).toHaveLength(21);
    expect(id).toMatch(/^[0-9A-Za-z_-]+$/);
    expect(getNextOccurrenceId(id)).not.toBe(id);
  });
});
