// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { _resetAudioContext, playSound } from "./sounds";

afterEach(() => {
  _resetAudioContext();
  vi.unstubAllGlobals();
});

it("stops waiting for desktop audio on blur and never schedules it after a late resume", async () => {
  let finishResume!: () => void;
  const createOscillator = vi.fn();
  const resume = vi.fn();
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "suspended";
      createOscillator = createOscillator;
      resume = resume.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishResume = () => {
              this.state = "running";
              resolve();
            };
          }),
      );
    },
  );

  const foreground = new AbortController();
  const attempt = playSound("reminder", 50, foreground.signal);
  expect(resume).toHaveBeenCalledOnce();
  foreground.abort();
  await expect(attempt).resolves.toBe(false);
  finishResume();
  await Promise.resolve();
  expect(createOscillator).not.toHaveBeenCalled();
});
