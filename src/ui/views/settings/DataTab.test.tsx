/**
 * Backup checks and restores go through separate controls and report distinct outcomes.
 *
 * @vitest-environment jsdom
 */
import { act, createContext, createElement, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  NetworkError,
  applyImport,
  previewImport,
  type CommittedEventDto,
} from "../../api/client";
import type { AutomaticBackupsResponse } from "../../api/types";
import { FormDraftProvider, useFormDraft } from "../../context/FormDrafts";
import type { WorkspaceContextValue } from "../../context/WorkspaceContext";
import { useMutations } from "../../hooks/useMutations";
import { DataTab } from "./DataTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let restartReason: string | null;
let epoch: string | null;
type Writes = Pick<
  WorkspaceContextValue,
  "mutationOperations" | "submitMutation" | "retryMutation" | "forgetMutation"
>;
const WriteContext = createContext<Writes | null>(null);
let commitEvent: (event: CommittedEventDto, epoch: string) => void;
const enterRestartRequired = vi.fn();
const showToast = vi.fn();
const restoreBackup = vi.fn();
const validateBackup = vi.fn();
const createBackup = vi.fn();
const getHealth = vi.fn();
const getAutomaticBackups = vi.fn();
const setAutomaticBackups = vi.fn();
const restoreAutomaticBackup = vi.fn();
const deleteAutomaticBackups = vi.fn();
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
  useFormDraft,
  useWorkspace: () => ({
    ...useContext(WriteContext),
    restartReason,
    restartRequired: restartReason !== null,
    showToast,
    enterRestartRequired,
  }),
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
    getAutomaticBackups: () => getAutomaticBackups(),
    setAutomaticBackups: (enabled: boolean, operationId: string) =>
      setAutomaticBackups(enabled, operationId),
    restoreAutomaticBackup: (date: string) => restoreAutomaticBackup(date),
    deleteAutomaticBackups: () => deleteAutomaticBackups(),
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  restartReason = null;
  epoch = "original-workspace";
  vi.mocked(applyImport).mockReset();
  vi.mocked(previewImport).mockReset();
  enterRestartRequired.mockReset().mockImplementation((reason: string) => {
    restartReason = reason;
  });
  showToast.mockReset();
  restoreBackup.mockReset();
  validateBackup.mockReset();
  // Unless a test loads them, automatic backups stay loading and never update the view.
  getAutomaticBackups.mockReset().mockReturnValue(new Promise(() => {}));
  setAutomaticBackups.mockReset();
  restoreAutomaticBackup.mockReset();
  deleteAutomaticBackups.mockReset();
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
  vi.useRealTimers();
});

function Workspace({ visible }: { visible: boolean }) {
  const tracker = useMutations(() => ({
    accepting: true,
    credential: 1,
    epoch,
    streamOpened: epoch !== null,
  }));
  const writes: Writes = {
    mutationOperations: tracker.operations,
    submitMutation: tracker.run,
    retryMutation: tracker.retry,
    forgetMutation: tracker.forget,
  };
  useEffect(() => {
    commitEvent = tracker.acceptCommit;
  }, [tracker.acceptCommit]);
  return (
    <WriteContext.Provider value={writes}>
      <FormDraftProvider>{visible && <DataTab />}</FormDraftProvider>
    </WriteContext.Provider>
  );
}

function mount(visible = true) {
  act(() => {
    root.render(createElement(Workspace, { visible }));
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

async function chooseImport(file: File) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]:not([hidden])')!;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return input;
}

async function previewFile() {
  vi.mocked(previewImport).mockResolvedValue({
    format: "markdown",
    content_fingerprint: "fingerprint",
    drafts: [{ line: 1, title: "Walk the dog", tag_names: [] }],
    project_names: [],
    tag_names: [],
    warnings: [],
  });
  mount();
  const format = container.querySelector<HTMLSelectElement>("select")!;
  await act(async () => {
    format.value = "markdown";
    format.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const input = await chooseImport(new File(["- [ ] Walk the dog"], "tasks.md"));
  await act(async () => button("Preview").click());
  return input;
}

it("keeps the preview ready to apply after a busy refusal", async () => {
  await previewFile();
  vi.mocked(applyImport).mockRejectedValue(
    new ApiError("refused", { status: 503, code: "storage_busy", retryable: true, requestId: "r" }),
  );
  await act(async () => button("Apply import").click());
  expect(container.textContent).toContain("nothing was imported. Try again");
  expect(container.textContent).not.toContain("Check your list before applying again");
  expect(button("Apply import").disabled).toBe(false);
});

async function loseImportReply() {
  const input = await previewFile();
  vi.mocked(applyImport).mockRejectedValue(new NetworkError("Reply lost", false));
  await act(async () => button("Apply import").click());
  return input;
}

it("does not offer an abandoned import preview when Data is reopened the next day", async () => {
  vi.useFakeTimers();
  await previewFile();
  expect(button("Apply import").disabled).toBe(false);
  mount(false);
  act(() => {
    vi.advanceTimersByTime(24 * 60 * 60_000);
  });
  mount();
  expect(container.textContent).not.toContain("tasks.md");
  expect(button("Apply import").disabled).toBe(true);
});

it("asks for the file again when import cannot be retried", async () => {
  epoch = null;
  const input = await loseImportReply();
  expect(container.textContent).toContain("Check your list before applying again.");
  expect(container.textContent).not.toContain("Selected: tasks.md");
  expect(input.disabled).toBe(false);
  expect(button("Apply import").disabled).toBe(true);
});

it.each(["confirmed", "expired"] as const)(
  "reopening Data cannot submit the previous file after an unmounted import is %s",
  async (outcome) => {
    vi.useFakeTimers();
    await loseImportReply();
    expect(button("Retry same import").disabled).toBe(false);
    mount(false);
    if (outcome === "confirmed") {
      const [, id] = vi.mocked(applyImport).mock.calls[0]!;
      act(() =>
        commitEvent(
          {
            revision: 1,
            operation_id: id,
            event_type: "import.applied",
            occurred_at: "2026-07-23T10:00:00Z",
            affected: {},
            resync: { tasks: true, catalog: true, settings: false },
          },
          epoch!,
        ),
      );
    }
    act(() => {
      vi.advanceTimersByTime(5 * 60_000 + 1);
    });
    mount();
    expect(container.textContent).not.toContain("tasks.md");
    expect(container.textContent).not.toContain("1 task ready");
    expect(button("Apply import").disabled).toBe(true);
    if (outcome === "expired") {
      expect(container.textContent).toContain("Check your list before applying again.");
    } else {
      expect(container.textContent).not.toContain("Check your list before applying again.");
    }
  },
);

it("clears an uncertain file without implying that the import was cancelled", async () => {
  await loseImportReply();
  await act(async () => button("Clear file").click());
  expect(container.textContent).toContain("Check your list before applying again.");
  mount(false);
  mount();
  expect(container.textContent).not.toContain("tasks.md");
  expect(button("Apply import").disabled).toBe(true);
});

it("rejects an oversized file before reading its contents", async () => {
  mount();
  const file = new File([], "archive.json");
  Object.defineProperty(file, "size", { value: 8 * 1024 * 1024 + 1 });
  const read = vi.spyOn(file, "text");
  await chooseImport(file);
  expect(container.textContent).toContain("Choose a file of 8 MiB or less.");
  expect(button("Preview").disabled).toBe(true);
  expect(read).not.toHaveBeenCalled();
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

  it("keeps restore available after a busy refusal before cutover", async () => {
    restoreBackup.mockRejectedValue(
      new ApiError("Busy", {
        status: 503,
        code: "storage_busy",
        retryable: true,
        requestId: "req-restore-busy",
      }),
    );
    mount();
    await stageAndConfirmRestore();

    expect(container.textContent).toContain("The backup wasn’t applied. Try again.");
    expect(enterRestartRequired).not.toHaveBeenCalled();
    expect(button("Restore a backup…").disabled).toBe(false);
  });

  it("requires restart without claiming replacement when plugins cannot stop", async () => {
    restoreBackup.mockRejectedValue(
      new ApiError("Plugins could not stop", {
        status: 503,
        code: "maintenance_plugin_unavailable",
        retryable: false,
        requestId: "req-drain",
      }),
    );
    mount();
    await stageAndConfirmRestore();

    expect(container.textContent).toContain("The restore stopped before replacing your tasks.");
    expect(container.textContent).toContain("Restart Junban before trying again.");
    expect(button("Restore a backup…").disabled).toBe(true);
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

describe("DataTab automatic backups", () => {
  const kept: AutomaticBackupsResponse = {
    enabled: true,
    backups: [
      {
        date: "2026-08-02",
        created_at: "2026-08-02T09:12:00Z",
        size_bytes: 2048,
        restorable: true,
      },
      {
        date: "2026-08-01",
        created_at: "2026-08-01T09:10:00Z",
        size_bytes: 2000,
        restorable: true,
      },
    ],
    last_failure_at: null,
  };

  async function mountLoaded(status: AutomaticBackupsResponse) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 7, 2, 12));
    getAutomaticBackups.mockResolvedValue(status);
    mount();
    await act(async () => {
      await Promise.resolve();
    });
  }

  function toggle(): HTMLInputElement {
    const label = [...container.querySelectorAll("label")].find(
      (item) => item.textContent === "Back up automatically every day",
    );
    return document.getElementById(label!.htmlFor) as HTMLInputElement;
  }

  it("shows the latest automatic backup and can turn daily backups off", async () => {
    setAutomaticBackups.mockResolvedValue({ ...kept, enabled: false });
    await mountLoaded(kept);
    expect(container.textContent).toContain("Last automatic backup: Today at");
    expect(toggle().checked).toBe(true);

    await act(async () => {
      toggle().click();
      await Promise.resolve();
    });
    expect(setAutomaticBackups).toHaveBeenCalledExactlyOnceWith(false, expect.any(String));
    expect(toggle().checked).toBe(false);
    expect(container.textContent).toContain(
      "Off. The backups already kept stay on the computer running Junban until you delete them.",
    );
  });

  it("restores a kept automatic backup through the same confirmation", async () => {
    restoreAutomaticBackup.mockResolvedValue({ restart_required: true });
    await mountLoaded(kept);

    const choose = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Restore the automatic backup from Yesterday"]',
    );
    act(() => choose!.click());
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "the automatic backup from yesterday? Changes you’ve made since then will be lost",
    );
    await act(async () => {
      button("Replace tasks and settings").click();
    });

    expect(restoreAutomaticBackup).toHaveBeenCalledExactlyOnceWith("2026-08-01");
    expect(restoreBackup).not.toHaveBeenCalled();
    expect(enterRestartRequired).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "confirms deletion with the backup schedule enabled=%s",
    async (enabled) => {
      deleteAutomaticBackups.mockResolvedValue({ ...kept, backups: [] });
      await mountLoaded({ ...kept, enabled });

      act(() => button("Delete automatic backups…").click());
      expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain(
        "Delete the 2 automatic backups",
      );
      expect(
        container
          .querySelector('[role="alertdialog"]')
          ?.textContent?.includes(
            "Junban will wait until tomorrow to make another automatic backup.",
          ),
      ).toBe(enabled);
      expect(deleteAutomaticBackups).not.toHaveBeenCalled();

      await act(async () => {
        button("Delete backups").click();
        await Promise.resolve();
      });
      expect(deleteAutomaticBackups).toHaveBeenCalledTimes(1);
      expect(container.textContent).not.toContain("Delete automatic backups…");
    },
  );

  it("does not offer a backup from another database version", async () => {
    await mountLoaded({
      ...kept,
      backups: [{ ...kept.backups[0], restorable: false }, kept.backups[1]],
    });
    expect(container.textContent).toContain("Last automatic backup: Yesterday at");
    expect(
      container.querySelector('button[aria-label="Restore the automatic backup from Today"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Restore the automatic backup from Yesterday"]'),
    ).not.toBeNull();
  });

  it("tells the owner when the last automatic backup failed", async () => {
    await mountLoaded({ ...kept, last_failure_at: "2026-08-02T09:00:00Z" });
    expect(container.textContent).toContain(
      "The last automatic backup didn’t finish. Junban will try again later.",
    );
  });
});
