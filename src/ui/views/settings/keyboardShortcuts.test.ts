import { describe, expect, it } from "vitest";
import {
  canonicalizeChord,
  DEFAULT_KEYBOARD_SHORTCUTS,
  mergeShortcutRows,
  rebindShortcut,
  recordShortcutKeydown,
  resetShortcutToDefault,
  validateShortcutBinding,
} from "./keyboardShortcuts";

describe("keyboard shortcut helpers", () => {
  it("canonicalizes modifier bindings and two-key chords", () => {
    expect(canonicalizeChord("Cmd+K")).toBe("cmd+k");
    expect(canonicalizeChord("Control + Shift + P")).toBe("cmd+shift+p");
    expect(canonicalizeChord("G T")).toBe("g t");
    expect(canonicalizeChord("cmd++k")).toBeNull();
    expect(canonicalizeChord("alt+k")).toBeNull();
  });

  it("records keydown events and cancels on Escape", () => {
    expect(
      recordShortcutKeydown({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ kind: "chord", chord: "cmd+k" });
    expect(
      recordShortcutKeydown({
        key: "Escape",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ kind: "cancel" });
    expect(
      recordShortcutKeydown({
        key: "Shift",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toEqual({ kind: "ignore" });
  });

  it("rejects reserved, conflicting, and prefix-ambiguous bindings", () => {
    const current = mergeShortcutRows(
      DEFAULT_KEYBOARD_SHORTCUTS.map(({ action, chord }) => ({ action, chord })),
    );
    expect(validateShortcutBinding("search", "cmd+t", current).ok).toBe(false);
    expect(validateShortcutBinding("search", "cmd+a", current)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect(validateShortcutBinding("today", "g", current)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect(validateShortcutBinding("search", "cmd+shift+k", current)).toEqual({
      ok: true,
      chord: "cmd+shift+k",
    });
  });

  it("rebinds and resets to domain defaults", () => {
    const current = DEFAULT_KEYBOARD_SHORTCUTS.map(({ action, chord }) => ({ action, chord }));
    const rebound = rebindShortcut(current, "search", "cmd+shift+k");
    expect(rebound.ok).toBe(true);
    if (!rebound.ok || !rebound.next) throw new Error("expected rebind");
    expect(rebound.next.find((row) => row.action === "search")?.chord).toBe("cmd+shift+k");

    const reset = resetShortcutToDefault(rebound.next, "search");
    expect(reset.ok).toBe(true);
    if (!reset.ok || !reset.next) throw new Error("expected reset");
    expect(reset.next.find((row) => row.action === "search")?.chord).toBe("cmd+k");
  });
});
