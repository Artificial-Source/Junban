// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bootstrapFragmentToken,
  clearStoredToken,
  getStoredToken,
  setDesktopToken,
  storeToken,
} from "../api/client";
import { MicrophoneSelector } from "../views/settings/voice/MicrophoneSelector";
import { desktop } from "./bridge";
import { downloadDesktopArtifact } from "./download";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.fn();
const getUserMedia = vi.fn();
const stop = vi.fn();
let node: HTMLDivElement;
let root: Root | null;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  invoke.mockReset().mockResolvedValue(undefined);
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop }] });
  stop.mockReset();
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: async () => [
        { deviceId: "recording-input", kind: "audioinput", label: "Desk microphone" },
      ],
    },
  });
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  node.remove();
  clearStoredToken();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  Reflect.deleteProperty(navigator, "mediaDevices");
  history.replaceState({}, "", "/");
});

it.each([true, false])(
  "completes the desktop export without duplicating a native-started download (%s)",
  async (nativeStarted) => {
    const filename = "junban.junban-backup";
    const url = "blob:http://127.0.0.1:4219/backup";
    const browserUrl = URL;
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends browserUrl {
        static createObjectURL = () => url;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    invoke.mockImplementation(async (command: string) => {
      if (command === "desktop_bind_download") return nativeStarted;
      if (command === "desktop_finish_download") {
        expect(revokeObjectURL).not.toHaveBeenCalled();
        return "Junban (1).junban-backup";
      }
    });
    try {
      await expect(
        downloadDesktopArtifact(filename, async () => ({
          blob: new Blob(["exported bytes"]),
          filename,
          contentType: "application/octet-stream",
        })),
      ).resolves.toBe("Junban (1).junban-backup");
      expect(click).toHaveBeenCalledTimes(nativeStarted ? 0 : 1);
      expect(invoke.mock.calls).toEqual([
        ["desktop_prepare_download", { filename }, undefined],
        ["desktop_bind_download", { filename, url }, undefined],
        ["desktop_finish_download", { url }, undefined],
      ]);
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(url);
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

it("starts the native download only after the webview can read the blob back", async () => {
  const filename = "junban.junban-backup";
  const blob = new Blob(["exported bytes"]);
  let finishRead = () => {};
  const read = new Promise<ArrayBuffer>((resolve) => {
    finishRead = () => resolve(new ArrayBuffer(1));
  });
  const slice = vi.spyOn(blob, "slice").mockReturnValue({ arrayBuffer: () => read } as Blob);
  const browserUrl = URL;
  vi.stubGlobal(
    "URL",
    class extends browserUrl {
      static createObjectURL = () => "blob:http://127.0.0.1:4219/backup";
      static revokeObjectURL = () => {};
    },
  );
  try {
    const saved = downloadDesktopArtifact(filename, async () => ({
      blob,
      filename,
      contentType: "application/octet-stream",
    }));
    await vi.waitFor(() => expect(slice).toHaveBeenCalledExactlyOnceWith(0, 1));
    await new Promise((resolve) => setTimeout(resolve));
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["desktop_prepare_download"]);
    finishRead();
    await saved;
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "desktop_prepare_download",
      "desktop_bind_download",
      "desktop_finish_download",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

function microphoneButton() {
  const button = node.querySelector<HTMLButtonElement>("button[data-desktop-voice]");
  if (!button) throw new Error("Missing microphone permission button");
  return button;
}

it("keeps the desktop bearer out of browser storage and ignores browser fragments", async () => {
  sessionStorage.setItem("junban-access-token", "synthetic-hosted-token");
  history.replaceState({}, "", "/#access_token=synthetic-fragment");
  expect(bootstrapFragmentToken()).toBe(false);
  expect(getStoredToken()).toBeNull();
  invoke.mockResolvedValueOnce("synthetic-launch-token");
  setDesktopToken(await desktop.bootstrap());
  expect(getStoredToken()).toBe("synthetic-launch-token");
  storeToken("not-a-desktop-bearer");
  expect(getStoredToken()).toBe("synthetic-launch-token");
  clearStoredToken();
  expect(getStoredToken()).toBeNull();
  expect(sessionStorage.getItem("junban-access-token")).toBe("synthetic-hosted-token");
  expect(localStorage.getItem("junban-access-token")).toBeNull();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  await expect(desktop.copyToken()).rejects.toThrow("only available in Junban desktop");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("opens an explicit desktop mic grant before capture, then stops the track and closes the grant", async () => {
  await act(async () => root?.render(<MicrophoneSelector />));
  expect(invoke).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
  await act(async () => microphoneButton().click());
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
  expect(invoke.mock.invocationCallOrder[0]).toBeLessThan(getUserMedia.mock.invocationCallOrder[0]);
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[1]);
  expect(invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([
    ["desktop_voice_session", { active: true }],
    ["desktop_voice_session", { active: false }],
  ]);
  expect(node.textContent).toContain("Desk microphone");
});

it("shows system settings guidance on mic denial and still closes the grant", async () => {
  getUserMedia.mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
  await act(async () => root?.render(<MicrophoneSelector />));
  await act(async () => microphoneButton().click());
  expect(node.textContent).toContain("Allow Junban to use the microphone in system settings");
  expect(invoke.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "desktop_voice_session",
    { active: false },
  ]);
  expect(microphoneButton().disabled).toBe(false);
});

it("revokes a late native grant without opening the microphone after Settings closes", async () => {
  let confirmPermission!: () => void;
  invoke.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      confirmPermission = resolve;
    }),
  );
  await act(async () => root?.render(<MicrophoneSelector />));
  await act(async () => microphoneButton().click());
  await act(async () => root?.unmount());
  root = null;
  await act(async () => confirmPermission());
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(invoke.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "desktop_voice_session",
    { active: false },
  ]);
});
