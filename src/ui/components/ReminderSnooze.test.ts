import { expect, it } from "vitest";
import { snoozeAt } from "./ReminderSnooze";

it("snoozes one elapsed hour from the gesture, including across midnight", () => {
  const now = new Date(2027, 0, 31, 23, 30, 11, 12);
  expect(snoozeAt("hour", now).getTime() - now.getTime()).toBe(3_600_000);
  expect(snoozeAt("tomorrow", now)).toEqual(new Date(2027, 1, 1, 9));
});

it("offers 09:00 on the strictly next Monday from Sunday or Monday", () => {
  expect(snoozeAt("monday", new Date(2026, 10, 29, 18))).toEqual(new Date(2026, 10, 30, 9));
  expect(snoozeAt("monday", new Date(2026, 10, 30, 8))).toEqual(new Date(2026, 11, 7, 9));
});
