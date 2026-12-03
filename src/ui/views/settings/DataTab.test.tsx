/**
 * Backup checks and restores go through separate controls and report distinct outcomes.
 *
 * @vitest-environment jsdom
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError, applyImport, previewImport } from "../../api/client";
import { useMutations } from "../../hooks/useMutations";
import { DataTab } from "./DataTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let restartReason: string | null;
const enterRestartRequired = vi.fn();
const showToast = vi.fn();
const refreshCatalog = vi.fn();
const restoreBackup = vi.fn();
const validateBackup = vi.fn();
const createBackup = vi.fn();
const getHealth = vi.fn();
const isDesktop = vi.fn();
const finishDownload = vi.fn();

vi.mock("../../desktop/bridge", () => ({
  isDesktop: () => isDesktop(),
  desktop: {
    prepareDownload: async () => {},
    bindDownload: async () => true,
    finishDownload: (url: string) => finishDownload(url),
  },
}));

vi.mock("../../context/WorkspaceContext", () => ({
  useFormDraft: <T,>(_key: string, initial: T) => useState(initial),
  useWorkspace: () => {
    const mutations = useMutations(() => ({ accepting: true, credential: 1, epoch: null }));
    return {
      mutationOperations: mutations.operations,
      submitMutation: mutations.run,
      retryMutation: mutations.retry,
      restartReason,
      restartRequired: restartReason !== null,
      showToast,
      refreshCatalog,
      enterRestartRequired,
    };
  },
}));

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    restoreBackup: (body: Blob) => restoreBackup(body),
    validateBackup: (file: File) => validateBackup(file),
    getHealth: () => getHealth(),
    previewImport: vi.fn(),
    applyImport: vi.fn(),
    exportTasks: vi.fn(),
    createBackup: () => createBackup(),
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  restartReason = null;
  enterRestartRequired.mockReset().mockImplementation((reason: string) => {
    restartReason = reason;
  });
  showToast.mockReset();
  refreshCatalog.mockReset();
  restoreBackup.mockReset();
  validateBackup.mockReset();
  createBackup.mockReset();
  getHealth.mockReset().mockResolvedValue({ restart_required: false });
  isDesktop.mockReset().mockReturnValue(false);
  finishDownload.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  act(() => {
    root.render(createElement(DataTab));
  });
}

function button(label: string): HTMLButtonElement {
  const matched = [...container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  expect(matched, label).toBeDefined();
  return matched!;
}

async function selectBackup(action: "check" | "restore", name = "profile.junban-backup") {
  const input = container.querySelector<HTMLInputElement>(
    `input[aria-label="Backup file to ${action}"]`,
  )!;
  const file = new File([new Uint8Array([1, 2, 3])], name, { type: "application/octet-stream" });
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return file;
}

async function stageAndConfirmRestore() {
  await selectBackup("restore");
  await act(async () => {
    button("Replace tasks and settings").click();
  });
}

describe("DataTab backup check", () => {
  it("checks the selected file without opening restore or reporting a restart", async () => {
    let confirmCheck!: () => void;
    const pending = new Promise<void>((resolve) => {
      confirmCheck = resolve;
    });
    validateBackup.mockReturnValue(pending);
    mount();

    const file = await selectBackup("check");
    expect(validateBackup).toHaveBeenCalledExactlyOnceWith(file);
    expect(container.textContent).toContain("Checking profile.junban-backup…");
    expect(button("Restore a backup…").disabled).toBe(true);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(restoreBackup).not.toHaveBeenCalled();

    await act(async () => confirmCheck());
    expect(container.textContent).toContain(
      "Backup checked. You can restore from “profile.junban-backup”",
    );
    expect(container.textContent).toContain("Your tasks haven’t changed.");
    expect(button("Restore a backup…").disabled).toBe(false);
    expect(enterRestartRequired).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("offers another file for a rejected backup, without calling restore", async () => {
    validateBackup.mockRejectedValue(
      new ApiError("internal validation detail", {
        status: 422,
        code: "validation_error",
        retryable: false,
        requestId: "req-check",
      }),
    );
    mount();
    await selectBackup("check", "broken.junban-backup");

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("This version of Junban can’t restore this file.");
    expect(alert?.textContent).toContain("The file is invalid or unsupported.");
    expect(alert?.textContent).not.toContain("internal validation detail");
    expect(button("Choose another file").disabled).toBe(false);
    expect(restoreBackup).not.toHaveBeenCalled();
  });

  it("reports an interrupted check separately from an unreadable backup", async () => {
    validateBackup.mockRejectedValue(new Error("network disconnected"));
    mount();
    await selectBackup("check");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn’t finish checking. Try again.",
    );
    expect(enterRestartRequired).not.toHaveBeenCalled();
  });
});

describe("DataTab creates a backup", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:backup";
        static revokeObjectURL = () => {};
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    createBackup.mockResolvedValue({
      filename: "browser.junban-backup",
      blob: new Blob(["backup"]),
    });
  });

  it("only reports that the browser began the download with its suggested basename", async () => {
    mount();
    await act(async () => button("Create backup").click());
    expect(container.textContent).toContain(
      "Download started: browser.junban-backup. Find it in your browser’s downloads.",
    );
    expect(container.textContent).not.toContain("Saved to Downloads");
  });

  it("waits for the native download result and reports the final basename", async () => {
    isDesktop.mockReturnValue(true);
    let finish!: (name: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    finishDownload.mockReturnValue(pending);
    mount();
    await act(async () => button("Create backup").click());
    expect(container.textContent).toContain("Creating backup…");
    expect(container.textContent).not.toContain("Saved to Downloads");

    await act(async () => finish("junban (1).junban-backup"));
    expect(container.textContent).toContain("Saved to Downloads: junban (1).junban-backup");
  });

  it.each([
    ["Download was cancelled", "Download cancelled."],
    ["The download did not complete", "Couldn’t create the backup. Try again."],
  ])("reports native failure %s without claiming the file was saved", async (error, message) => {
    isDesktop.mockReturnValue(true);
    finishDownload.mockRejectedValue(new Error(error));
    mount();
    await act(async () => button("Create backup").click());
    expect(container.textContent).toContain(message);
    expect(container.textContent).not.toContain("Saved to Downloads");
  });
});

it("keeps the import file editable when the lost reply cannot be retried", async () => {
  vi.mocked(previewImport).mockResolvedValue({
    format: "markdown",
    content_fingerprint: "fingerprint",
    drafts: [{ line: 1, title: "Walk the dog", tag_names: [] }],
    project_names: [],
    tag_names: [],
    warnings: [],
  });
  vi.mocked(applyImport).mockRejectedValue(new NetworkError("Reply lost", false));
  mount();
  const input = container.querySelector<HTMLInputElement>('input[type="file"]:not([hidden])')!;
  const format = container.querySelector<HTMLSelectElement>("select")!;
  const file = new File(["- [ ] Walk the dog"], "tasks.md");
  await act(async () => {
    format.value = "markdown";
    format.dispatchEvent(new Event("change", { bubbles: true }));
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  await act(async () => button("Apply import").click());

  expect(container.textContent).toContain("Check your list before applying again.");
  expect(container.textContent).toContain("Selected: tasks.md");
  expect(input.disabled).toBe(false);
  expect(button("Apply import").disabled).toBe(false);
  await act(async () => button("Apply import").click());
  const keys = vi.mocked(applyImport).mock.calls.map(([, id]) => id);
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
});

describe("DataTab restore restart-required", () => {
  it.each(["Cancel", "Escape"])(
    "focuses Cancel, and %s never uploads or leaves focus behind",
    async (action) => {
      mount();
      const opener = button("Restore a backup…");
      await selectBackup("restore");
      expect(document.activeElement).toBe(button("Cancel"));
      expect(restoreBackup).not.toHaveBeenCalled();
      expect(validateBackup).not.toHaveBeenCalled();

      await act(async () => {
        if (action === "Cancel") button("Cancel").click();
        else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(container.querySelector('[role="alertdialog"]')).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(restoreBackup).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Restore cancelled.");
    },
  );

  it("shows restart instructions after a successful restore", async () => {
    restoreBackup.mockResolvedValue({ restart_required: true });
    mount();

    expect(enterRestartRequired).not.toHaveBeenCalled();
    await stageAndConfirmRestore();

    expect(restoreBackup).toHaveBeenCalledTimes(1);
    expect(enterRestartRequired).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Restore complete. Restart Junban to continue.");
    expect(showToast).not.toHaveBeenCalled();
  });

  it("keeps Data available after the owner refuses an invalid backup", async () => {
    restoreBackup.mockRejectedValue(
      new ApiError("Restore rejected", {
        status: 422,
        code: "validation_error",
        retryable: false,
        requestId: "req-restore-fail",
      }),
    );
    mount();

    await stageAndConfirmRestore();

    expect(restoreBackup).toHaveBeenCalledTimes(1);
    expect(enterRestartRequired).not.toHaveBeenCalled();
    expect(container.textContent).toContain("This version of Junban can’t restore this file.");
    expect(container.textContent).not.toContain("Restore complete");
  });

  it("keeps rollback instructions and Data actions locked when Data is reopened", async () => {
    restoreBackup.mockRejectedValue(
      new ApiError("Rolled back", {
        status: 503,
        code: "restore_rolled_back",
        retryable: false,
        requestId: "req-rollback",
      }),
    );
    mount();
    await stageAndConfirmRestore();

    expect(container.textContent).toContain("Your original tasks and settings are back.");
    expect(container.textContent).toContain("Restart Junban before trying again.");
    expect(container.textContent).not.toContain("Restore complete");
    act(() => root.render(null));
    mount();
    expect(container.textContent).toContain("Your original tasks and settings are back.");
    expect(container.textContent).toContain("Stop and start Junban on the computer running it");
    expect(button("Create backup").disabled).toBe(true);
    expect(button("Export").disabled).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('input[type="file"]:not([hidden])')?.disabled,
    ).toBe(true);
    expect(button("Restore a backup…").disabled).toBe(true);
  });

  it.each([true, false])(
    "does not infer success from health restart_required=%s after a lost reply",
    async (restartRequired) => {
      restoreBackup.mockRejectedValue(new Error("connection interrupted"));
      getHealth.mockResolvedValue({ restart_required: restartRequired });
      mount();
      await stageAndConfirmRestore();

      expect(getHealth).toHaveBeenCalledTimes(1);
      expect(restoreBackup).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("Couldn’t confirm the restore.");
      expect(container.textContent).not.toContain("Restore complete");
      expect(container.textContent).not.toContain("Your original tasks and settings are back.");
      expect(enterRestartRequired).toHaveBeenCalledTimes(restartRequired ? 1 : 0);
      expect(button("Restore a backup…").disabled).toBe(restartRequired);
    },
  );

  it("does not suppress SSE before the restore response arrives", async () => {
    let resolveRestore: ((value: { restart_required: boolean }) => void) | undefined;
    restoreBackup.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRestore = resolve;
        }),
    );
    mount();

    await selectBackup("restore");
    act(() => button("Replace tasks and settings").click());
    expect(button("Restoring…").disabled).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });

    expect(restoreBackup).toHaveBeenCalledTimes(1);
    expect(enterRestartRequired).not.toHaveBeenCalled();

    await act(async () => {
      resolveRestore?.({ restart_required: true });
      await Promise.resolve();
    });

    expect(enterRestartRequired).toHaveBeenCalledTimes(1);
  });
});
