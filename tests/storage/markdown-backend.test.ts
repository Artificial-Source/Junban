import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import {
  legacyTaskFilename,
  metadataFilename,
  projectDirectoryName,
  taskFilename,
} from "../../src/storage/markdown-utils.js";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
  StorageError,
} from "../../src/core/errors.js";
import { canonicalizeMarkdownVaultPath } from "../../src/storage/markdown/vault-path.js";
import { reminderOccurrenceId } from "../../src/storage/interface.js";
import type { TaskRow, ProjectRow, TagRow, TemplateRow } from "../../src/storage/interface.js";
import { MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES } from "../../src/storage/operation-receipt-retention.js";

const now = "2025-01-01T00:00:00.000Z";
const crashOperations = [
  "create",
  "update",
  "delete",
  "rename",
  "metadata",
  "rmdir",
  ...(process.platform === "win32" ? [] : (["symlink"] as const)),
] as const;
const recoveryTransactionId = "a".repeat(64);
const recoveryPromotionId = "b".repeat(64);

function recoveryStateRoot(): string {
  const stateHome =
    process.platform === "win32" ? process.env.LOCALAPPDATA! : process.env.XDG_STATE_HOME!;
  return path.join(stateHome, "junban", "markdown-recovery");
}

function recoveryVaultPath(basePath: string, caseInsensitive?: boolean): string {
  const vault = canonicalizeMarkdownVaultPath(basePath, caseInsensitive);
  const vaultId = createHash("sha256").update(vault.identityPath).digest("hex");
  return path.join(recoveryStateRoot(), vaultId);
}

function lexicalRecoveryVaultPath(basePath: string): string {
  const vaultId = createHash("sha256").update(path.resolve(basePath)).digest("hex");
  return path.join(recoveryStateRoot(), vaultId);
}

async function waitForPath(targetPath: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(targetPath)) {
    if (child.exitCode !== null) {
      throw new Error(`lock holder exited before becoming ready (${child.exitCode})`);
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${targetPath}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function stopLockHolder(
  child: ChildProcess,
  releasePath: string,
): Promise<{ code: number | null; stderr: string }> {
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  fs.writeFileSync(releasePath, "release");
  const code =
    child.exitCode ?? (await new Promise<number | null>((resolve) => child.once("exit", resolve)));
  return { code, stderr };
}

function startLockHolder(
  vaultPath: string,
  privateFiles: boolean,
  readyPath: string,
  releasePath: string,
  caseInsensitive = false,
): ChildProcess {
  return spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      path.resolve("tests/storage/fixtures/markdown-lock-holder.ts"),
      vaultPath,
      String(privateFiles),
      readyPath,
      releasePath,
      String(caseInsensitive),
    ],
    { env: process.env, stdio: ["ignore", "ignore", "pipe"] },
  );
}

function plantAuthenticatedRecovery(
  basePath: string,
  backupSource: string,
): {
  transactionPath: string;
  markerPath: string;
  backupPath: string;
  restorePath: string;
  failedPath: string;
} {
  const vaultPath = recoveryVaultPath(basePath);
  const transactionPath = path.join(vaultPath, `transaction-${recoveryTransactionId}`);
  const markerPath = path.join(transactionPath, "marker.json");
  const backupPath = path.join(transactionPath, "backup");
  fs.mkdirSync(transactionPath, { recursive: true, mode: 0o700 });
  fs.cpSync(backupSource, backupPath, { recursive: true });
  if (process.platform !== "win32") fs.chmodSync(backupPath, 0o700);
  fs.writeFileSync(
    markerPath,
    JSON.stringify({
      version: 1,
      transactionId: recoveryTransactionId,
      promotionId: recoveryPromotionId,
      basePath: path.resolve(basePath),
      hadBasePath: true,
    }),
    { mode: 0o600 },
  );
  const parent = path.dirname(basePath);
  const baseName = path.basename(basePath);
  return {
    transactionPath,
    markerPath,
    backupPath,
    restorePath: path.join(parent, `.${baseName}.junban-restore-${recoveryPromotionId}`),
    failedPath: path.join(parent, `.${baseName}.junban-failed-${recoveryPromotionId}`),
  };
}

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: "task-abc123",
    title: "Buy groceries",
    description: "Milk and eggs",
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: "proj-1",
    name: "Work",
    color: "#3b82f6",
    icon: null,
    parentId: null,
    isFavorite: false,
    viewStyle: "list",
    sortOrder: 0,
    archived: false,
    createdAt: now,
    ...overrides,
  };
}

function makeTag(overrides: Partial<TagRow> = {}): TagRow {
  return {
    id: "tag-1",
    name: "urgent",
    color: "#ef4444",
    ...overrides,
  };
}

function transactionArtifacts(rootPath: string): string[] {
  const artifacts: string[] = [];
  const visit = (directoryPath: string): void => {
    for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
      const entryPath = path.join(directoryPath, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.name.includes(".junban-tmp-") || entry.name.includes(".junban-old-")) {
        artifacts.push(entryPath);
      }
    }
  };
  visit(rootPath);
  return artifacts;
}

function makeTemplate(overrides: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: "template-1",
    name: "Template",
    title: "Task from template",
    description: null,
    priority: null,
    tags: null,
    projectId: null,
    recurrence: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("MarkdownBackend", () => {
  let tmpDir: string;
  let recoveryStateDir: string;
  let backend: MarkdownBackend;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-md-test-"));
    recoveryStateDir = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-recovery-state`);
    vi.stubEnv("XDG_STATE_HOME", recoveryStateDir);
    vi.stubEnv("LOCALAPPDATA", recoveryStateDir);
    backend = new MarkdownBackend(tmpDir);
    backend.initialize();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(recoveryStateDir, { recursive: true, force: true });
  });

  describe("capacity safeguard", () => {
    it("allows reads and export serialization for a pre-existing over-limit vault", () => {
      backend.insertTask(makeTask({ id: "capacity-1", title: "Capacity one" }));
      backend.insertTask(makeTask({ id: "capacity-2", title: "Capacity two" }));
      backend.insertTask(makeTask({ id: "capacity-3", title: "Capacity three" }));

      const limited = new MarkdownBackend(tmpDir, true, {
        recognizedFileCeilingForTests: 2,
      });
      limited.initialize();

      const tasks = limited.listTasks();
      expect(tasks).toHaveLength(3);
      expect(() =>
        JSON.stringify({
          tasks: tasks.map((task) => ({ ...task, tags: [] })),
          projects: limited.listProjects(),
          tags: limited.listTags(),
        }),
      ).not.toThrow();
      expect(limited.getCapacityInfo()).toMatchObject({
        recognizedFiles: 3,
        recognizedTaskFiles: 3,
        ceiling: 2,
        overLimit: true,
      });
    });

    it("counts projects, chat, and task metadata against the shared ceiling", () => {
      backend.insertProject(makeProject({ id: "capacity-project", name: "Capacity project" }));
      backend.insertTask(
        makeTask({
          id: "capacity-metadata-task",
          title: "Metadata task",
          projectId: "capacity-project",
        }),
      );
      backend.insertChatMessage({
        sessionId: "capacity-chat",
        role: "user",
        content: "Capacity chat",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });
      backend.insertTaskComment({
        id: "capacity-comment",
        taskId: "capacity-metadata-task",
        content: "Capacity comment",
        createdAt: now,
        updatedAt: now,
      });

      const limited = new MarkdownBackend(tmpDir, true, {
        recognizedFileCeilingForTests: 4,
      });
      limited.initialize();

      expect(limited.getCapacityInfo()).toMatchObject({
        recognizedFiles: 4,
        recognizedTaskFiles: 1,
        ceiling: 4,
        remainingFiles: 0,
        overLimit: false,
      });
    });

    it("permits non-growing writes at the ceiling and rejects growth without changing files", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask({ id: "capacity-threshold", title: "At threshold" }));
      const limited = new MarkdownBackend(tmpDir, true, {
        recognizedFileCeilingForTests: 2,
      });
      limited.initialize();

      expect(() =>
        limited.updateTask("capacity-threshold", { priority: 2, updatedAt: now }),
      ).not.toThrow();
      const before = fs.readdirSync(path.join(tmpDir, "inbox")).sort();

      let error: unknown;
      try {
        limited.insertTask(makeTask({ id: "capacity-over", title: "Must not be written" }));
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(MarkdownVaultCapacityError);
      expect(error).toMatchObject({
        code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
        recognizedFiles: 2,
        ceiling: 2,
        projectedRecognizedFiles: 3,
      });
      expect((error as Error).message).toMatch(/junban storage migrate.*SQLite/i);
      expect(fs.readdirSync(path.join(tmpDir, "inbox")).sort()).toEqual(before);
      expect(limited.getTask("capacity-over")).toHaveLength(0);
      expect(transactionArtifacts(tmpDir)).toEqual([]);
    });

    it("allows a non-writing transaction callback for a pre-existing over-limit vault", () => {
      backend.insertTask(makeTask({ id: "over-limit-1", title: "One" }));
      backend.insertTask(makeTask({ id: "over-limit-2", title: "Two" }));
      const limited = new MarkdownBackend(tmpDir, true, {
        recognizedFileCeilingForTests: 1,
      });
      limited.initialize();
      const operation = vi.fn(() => "read-only result");
      const before = fs
        .readdirSync(path.join(tmpDir, "inbox"))
        .map((name) => [name, fs.readFileSync(path.join(tmpDir, "inbox", name), "utf8")]);

      expect(limited.runInTransaction(operation)).toBe("read-only result");

      expect(operation).toHaveBeenCalledOnce();
      expect(
        fs
          .readdirSync(path.join(tmpDir, "inbox"))
          .map((name) => [name, fs.readFileSync(path.join(tmpDir, "inbox", name), "utf8")]),
      ).toEqual(before);
      expect(transactionArtifacts(tmpDir)).toEqual([]);
    });
  });

  describe("initialize", () => {
    it("creates directory structure on empty dir", () => {
      expect(fs.existsSync(path.join(tmpDir, "inbox"))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "projects"))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "_plugins"))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "_chat"))).toBe(true);
    });

    it("does not error on re-initialization", () => {
      expect(() => backend.initialize()).not.toThrow();
    });

    it("repairs existing Junban-owned directories and recognized files", () => {
      backend.insertTask(makeTask());
      const inboxPath = path.join(tmpDir, "inbox");
      const taskPath = path.join(
        inboxPath,
        fs.readdirSync(inboxPath).find((name) => name.endsWith(".md"))!,
      );
      if (process.platform !== "win32") {
        fs.chmodSync(tmpDir, 0o755);
        fs.chmodSync(inboxPath, 0o755);
        fs.chmodSync(taskPath, 0o644);
      }

      new MarkdownBackend(tmpDir).initialize();

      if (process.platform !== "win32") {
        expect(fs.statSync(tmpDir).mode & 0o777).toBe(0o700);
        expect(fs.statSync(inboxPath).mode & 0o777).toBe(0o700);
        expect(fs.statSync(taskPath).mode & 0o777).toBe(0o600);
      }
    });

    it.skipIf(process.platform === "win32")(
      "keeps umask-defined modes when private Markdown permissions are explicitly disabled",
      () => {
        const sharedPath = path.join(tmpDir, "shared-vault");
        const oldUmask = process.umask(0o022);
        try {
          const sharedBackend = new MarkdownBackend(sharedPath, false);
          sharedBackend.initialize();
          sharedBackend.insertTask(makeTask());
        } finally {
          process.umask(oldUmask);
        }

        const taskPath = path.join(
          sharedPath,
          "inbox",
          fs.readdirSync(path.join(sharedPath, "inbox")).find((name) => name.endsWith(".md"))!,
        );
        expect(fs.statSync(sharedPath).mode & 0o777).toBe(0o755);
        expect(fs.statSync(taskPath).mode & 0o777).toBe(0o644);
      },
    );

    it.skipIf(process.platform === "win32")(
      "canonicalizes a symlinked parent before creating a private Markdown root",
      () => {
        const parent = path.dirname(tmpDir);
        const external = path.join(parent, `${path.basename(tmpDir)}-external-root`);
        const linkedParent = path.join(parent, `${path.basename(tmpDir)}-linked-parent`);
        fs.mkdirSync(external, { mode: 0o700 });
        fs.symlinkSync(external, linkedParent, "dir");
        try {
          const aliased = new MarkdownBackend(path.join(linkedParent, "vault"));
          aliased.initialize();
          aliased.insertTask(makeTask({ id: "through-alias", title: "Through alias" }));
          expect(fs.existsSync(path.join(external, "vault", "inbox"))).toBe(true);
          expect(() =>
            new MarkdownBackend(path.join(external, "vault")).initialize(),
          ).not.toThrow();
        } finally {
          fs.rmSync(linkedParent, { force: true });
          fs.rmSync(external, { recursive: true, force: true });
        }
      },
    );

    it.skipIf(process.platform === "win32")(
      "rejects a private Markdown root below a non-sticky writable ancestor",
      () => {
        const writable = path.join(tmpDir, "writable-parent");
        const privateChild = path.join(writable, "private-child");
        fs.mkdirSync(privateChild, { recursive: true, mode: 0o700 });
        fs.chmodSync(writable, 0o777);

        expect(() => new MarkdownBackend(path.join(privateChild, "vault")).initialize()).toThrow(
          /group\/other-writable.*sticky/i,
        );
        expect(fs.existsSync(path.join(privateChild, "vault"))).toBe(false);
      },
    );

    it.skipIf(process.platform === "win32")(
      "rejects a symlinked private recovery-state ancestor",
      () => {
        const parent = path.dirname(tmpDir);
        const external = path.join(parent, `${path.basename(tmpDir)}-external-state`);
        const stateLink = path.join(parent, `${path.basename(tmpDir)}-state-link`);
        fs.mkdirSync(external, { mode: 0o700 });
        fs.symlinkSync(external, stateLink, "dir");
        vi.stubEnv("XDG_STATE_HOME", path.join(stateLink, "state"));
        try {
          expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
            /ancestor|real directory/i,
          );
          expect(fs.existsSync(path.join(external, "state", "junban"))).toBe(false);
        } finally {
          fs.rmSync(stateLink, { force: true });
          fs.rmSync(external, { recursive: true, force: true });
        }
      },
    );

    it.skipIf(process.platform === "win32")(
      "rejects non-sticky writable recovery-state ancestry",
      () => {
        const writable = path.join(tmpDir, "writable-state-parent");
        const stateHome = path.join(writable, "private-state-home");
        fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });
        fs.chmodSync(writable, 0o777);
        vi.stubEnv("XDG_STATE_HOME", stateHome);

        expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
          /group\/other-writable.*sticky/i,
        );
        expect(fs.existsSync(path.join(stateHome, "junban"))).toBe(false);
      },
    );

    it.skipIf(process.platform === "win32")(
      "rejects symlinked owned files without chmoding the target",
      () => {
        const externalPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-external`);
        fs.writeFileSync(externalPath, "settings: external", { mode: 0o644 });
        fs.symlinkSync(externalPath, path.join(tmpDir, "_settings.yaml"));
        fs.chmodSync(tmpDir, 0o755);
        try {
          expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/symbolic.link/i);
          expect(fs.statSync(tmpDir).mode & 0o777).toBe(0o755);
          expect(fs.statSync(externalPath).mode & 0o777).toBe(0o644);
        } finally {
          fs.rmSync(externalPath, { force: true });
        }
      },
    );
  });

  describe("physical vault identity", () => {
    describe.each([
      { label: "private", privateFiles: true },
      { label: "shared", privateFiles: false },
    ])("$label mode", ({ privateFiles }) => {
      it.skipIf(process.platform === "win32")(
        "uses one cross-process lock through a symlink alias",
        async () => {
          const physicalPath = path.join(tmpDir, `${privateFiles ? "private" : "shared"}-physical`);
          const aliasPath = path.join(tmpDir, `${privateFiles ? "private" : "shared"}-alias`);
          const physical = new MarkdownBackend(physicalPath, privateFiles);
          physical.initialize();
          fs.symlinkSync(physicalPath, aliasPath, "dir");
          const aliased = new MarkdownBackend(aliasPath, privateFiles);
          aliased.initialize();
          expect(recoveryVaultPath(aliasPath)).toBe(recoveryVaultPath(physicalPath));

          const readyPath = path.join(tmpDir, `holder-${privateFiles}-ready`);
          const releasePath = path.join(tmpDir, `holder-${privateFiles}-release`);
          const child = startLockHolder(aliasPath, privateFiles, readyPath, releasePath);
          await waitForPath(readyPath, child);
          expect(() =>
            physical.insertTask(
              makeTask({ id: `alias-blocked-${privateFiles}`, title: "Must not run" }),
            ),
          ).toThrow(/already locked/i);

          const stopped = await stopLockHolder(child, releasePath);
          expect(stopped.code, stopped.stderr).toBe(0);
          physical.insertTask(
            makeTask({
              id: `alias-committed-${privateFiles}`,
              title: "Committed after alias lock",
            }),
          );
          const reloaded = new MarkdownBackend(aliasPath, privateFiles);
          reloaded.initialize();
          expect(reloaded.getTask(`alias-committed-${privateFiles}`)).toHaveLength(1);
        },
      );

      it.skipIf(process.platform === "win32" && !privateFiles)(
        "simulates an insensitive filesystem and locks case aliases together",
        async () => {
          const physicalPath = path.join(tmpDir, `${privateFiles ? "Private" : "Shared"}CaseVault`);
          const caseAlias = path.join(tmpDir, `${privateFiles ? "private" : "shared"}casevault`);
          fs.mkdirSync(physicalPath, { mode: privateFiles ? 0o700 : 0o755 });
          const options = { caseInsensitivePaths: true } as const;
          const physical = new MarkdownBackend(physicalPath, privateFiles, options);
          physical.initialize();
          const aliased = new MarkdownBackend(caseAlias, privateFiles, options);
          aliased.initialize();
          expect(recoveryVaultPath(caseAlias, true)).toBe(recoveryVaultPath(physicalPath, true));

          const readyPath = path.join(tmpDir, `case-holder-${privateFiles}-ready`);
          const releasePath = path.join(tmpDir, `case-holder-${privateFiles}-release`);
          const child = startLockHolder(caseAlias, privateFiles, readyPath, releasePath, true);
          await waitForPath(readyPath, child);
          expect(() =>
            physical.insertTask(
              makeTask({ id: `case-blocked-${privateFiles}`, title: "Must not run" }),
            ),
          ).toThrow(/already locked/i);

          const stopped = await stopLockHolder(child, releasePath);
          expect(stopped.code, stopped.stderr).toBe(0);
          aliased.insertTask(
            makeTask({ id: `case-committed-${privateFiles}`, title: "Case alias commit" }),
          );
          expect(physical.runInTransaction(() => physical.listTasks())).toEqual([
            expect.objectContaining({ id: `case-committed-${privateFiles}` }),
          ]);
        },
      );

      it.skipIf(process.platform === "win32")(
        "locks an absent root before canonical creation through a parent alias",
        async () => {
          const physicalParent = path.join(
            tmpDir,
            `${privateFiles ? "private" : "shared"}-absent-parent`,
          );
          const aliasParent = path.join(
            tmpDir,
            `${privateFiles ? "private" : "shared"}-absent-parent-alias`,
          );
          fs.mkdirSync(physicalParent, { mode: 0o700 });
          fs.symlinkSync(physicalParent, aliasParent, "dir");
          const physicalPath = path.join(physicalParent, "vault");
          const aliasPath = path.join(aliasParent, "vault");
          const contender = new MarkdownBackend(physicalPath, privateFiles);

          const readyPath = path.join(tmpDir, `absent-holder-${privateFiles}-ready`);
          const releasePath = path.join(tmpDir, `absent-holder-${privateFiles}-release`);
          const child = startLockHolder(aliasPath, privateFiles, readyPath, releasePath);
          await waitForPath(readyPath, child);
          expect(() => contender.initialize()).toThrow(/already locked|manual reconciliation/i);
          expect(fs.existsSync(physicalPath)).toBe(false);

          const stopped = await stopLockHolder(child, releasePath);
          expect(stopped.code, stopped.stderr).toBe(0);
          contender.initialize();
          expect(fs.statSync(physicalPath).isDirectory()).toBe(true);
        },
      );

      it.skipIf(process.platform === "win32")(
        "routes an absent-root crash signal through the physical parent alias",
        () => {
          const physicalParent = path.join(
            tmpDir,
            `${privateFiles ? "private" : "shared"}-crash-parent`,
          );
          const aliasParent = path.join(
            tmpDir,
            `${privateFiles ? "private" : "shared"}-crash-parent-alias`,
          );
          fs.mkdirSync(physicalParent, { mode: 0o700 });
          fs.symlinkSync(physicalParent, aliasParent, "dir");
          const physicalPath = path.join(physicalParent, "vault");
          const aliasPath = path.join(aliasParent, "vault");
          const child = spawnSync(
            process.execPath,
            [
              "--import",
              "tsx",
              path.resolve("tests/storage/fixtures/markdown-crash-writer.ts"),
              aliasPath,
              "absent-create",
              String(privateFiles),
            ],
            { env: process.env, encoding: "utf-8" },
          );
          expect(child.status, child.stderr).toBe(86);
          expect(fs.statSync(physicalPath).isDirectory()).toBe(true);

          const recovered = new MarkdownBackend(physicalPath, privateFiles);
          if (privateFiles) {
            recovered.initialize();
            recovered.insertTask(
              makeTask({ id: "absent-crash-recovered", title: "Recovered physical vault" }),
            );
            const viaAlias = new MarkdownBackend(aliasPath, privateFiles);
            viaAlias.initialize();
            expect(viaAlias.getTask("absent-crash-recovered")).toHaveLength(1);
            expect(fs.existsSync(path.join(recoveryVaultPath(physicalPath), "write.lock"))).toBe(
              false,
            );
          } else {
            expect(() => recovered.initialize()).toThrow(/manual reconciliation/i);
          }
        },
      );
    });

    it.skipIf(process.platform !== "linux")(
      "migrates interrupted pre-canonical case-alias recovery state",
      async () => {
        const physicalPath = path.join(tmpDir, "LegacyCaseVault");
        fs.mkdirSync(physicalPath, { mode: 0o700 });
        const options = { caseInsensitivePaths: true } as const;
        new MarkdownBackend(physicalPath, true, options).initialize();

        const readyPath = path.join(tmpDir, "legacy-holder-ready");
        const releasePath = path.join(tmpDir, "legacy-holder-release");
        const child = startLockHolder(physicalPath, true, readyPath, releasePath, true);
        await waitForPath(readyPath, child);
        child.kill("SIGKILL");
        if (child.exitCode === null) {
          await new Promise((resolve) => child.once("exit", resolve));
        }

        const canonicalState = recoveryVaultPath(physicalPath, true);
        const legacyState = lexicalRecoveryVaultPath(physicalPath);
        expect(canonicalState).not.toBe(legacyState);
        fs.renameSync(canonicalState, legacyState);

        const recovered = new MarkdownBackend(physicalPath, true, options);
        recovered.initialize();
        expect(fs.existsSync(legacyState)).toBe(false);
        expect(fs.existsSync(path.join(canonicalState, "write.lock"))).toBe(false);
        recovered.insertTask(makeTask({ id: "legacy-state-recovered", title: "Recovered" }));
        expect(recovered.getTask("legacy-state-recovered")).toHaveLength(1);
      },
    );

    it.skipIf(process.platform !== "linux")(
      "does not conflate distinct case-sensitive Linux vaults by default",
      () => {
        const upper = new MarkdownBackend(path.join(tmpDir, "DistinctVault"));
        const lower = new MarkdownBackend(path.join(tmpDir, "distinctvault"));
        upper.initialize();
        lower.initialize();
        upper.insertTask(makeTask({ id: "upper-vault", title: "Upper vault" }));
        lower.insertTask(makeTask({ id: "lower-vault", title: "Lower vault" }));
        expect(upper.listTasks().map((task) => task.id)).toEqual(["upper-vault"]);
        expect(lower.listTasks().map((task) => task.id)).toEqual(["lower-vault"]);
      },
    );

    it.skipIf(process.platform === "win32")(
      "fails closed when an absent root appears during locked creation",
      () => {
        const physicalPath = path.join(tmpDir, "toctou-vault");
        const externalPath = path.join(tmpDir, "toctou-external");
        fs.mkdirSync(externalPath, { mode: 0o700 });
        fs.writeFileSync(path.join(externalPath, "keep.txt"), "keep");
        const selected = new MarkdownBackend(physicalPath);
        const originalMkdir = fs.mkdirSync;
        let injected = false;
        vi.spyOn(fs, "mkdirSync").mockImplementation((target, options) => {
          if (!injected && path.resolve(String(target)) === path.resolve(physicalPath)) {
            injected = true;
            fs.symlinkSync(externalPath, physicalPath, "dir");
          }
          return originalMkdir(target, options as never);
        });

        expect(() => selected.initialize()).toThrow(/appeared during locked creation/i);
        expect(fs.readFileSync(path.join(externalPath, "keep.txt"), "utf-8")).toBe("keep");
        expect(fs.lstatSync(physicalPath).isSymbolicLink()).toBe(true);
      },
    );

    it("fails closed when the selected physical root or absent parent is replaced", () => {
      const existingPath = path.join(tmpDir, "replace-existing");
      const existing = new MarkdownBackend(existingPath);
      existing.initialize();
      const staleExisting = new MarkdownBackend(existingPath);
      fs.renameSync(existingPath, `${existingPath}-moved`);
      fs.mkdirSync(existingPath, { mode: 0o700 });
      expect(() => staleExisting.initialize()).toThrow(/ancestor changed|identity changed/i);

      const parentPath = path.join(tmpDir, "replace-parent");
      fs.mkdirSync(parentPath, { mode: 0o700 });
      const staleAbsent = new MarkdownBackend(path.join(parentPath, "vault"));
      fs.renameSync(parentPath, `${parentPath}-moved`);
      fs.mkdirSync(parentPath, { mode: 0o700 });
      expect(() => staleAbsent.initialize()).toThrow(/ancestor changed/i);
    });
  });

  describe("Tasks", () => {
    it("inserts a task (no project) → file in inbox/", () => {
      const oldUmask = process.umask(0o022);
      try {
        backend.insertTask(makeTask());
      } finally {
        process.umask(oldUmask);
      }
      const tasks = backend.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe("Buy groceries");

      // Verify file on disk
      const inboxPath = path.join(tmpDir, "inbox");
      const inboxFiles = fs.readdirSync(inboxPath);
      const taskPath = path.join(
        inboxPath,
        inboxFiles.find((file) => file.endsWith(".md"))!,
      );
      expect(fs.existsSync(taskPath)).toBe(true);
      if (process.platform !== "win32") {
        expect(fs.statSync(inboxPath).mode & 0o777).toBe(0o700);
        expect(fs.statSync(taskPath).mode & 0o777).toBe(0o600);
      }
    });

    it("inserts a task with project → file in projects/<name>/", () => {
      backend.insertProject(makeProject());
      backend.insertTask(makeTask({ projectId: "proj-1" }));

      const tasks = backend.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].projectId).toBe("proj-1");

      // Verify file in project dir
      const projectDir = path.join(tmpDir, "projects", projectDirectoryName("Work", "proj-1"));
      const files = fs.readdirSync(projectDir).filter((f) => f.endsWith(".md"));
      expect(files).toHaveLength(1);
    });

    it("gets a task by ID", () => {
      backend.insertTask(makeTask());
      const rows = backend.getTask("task-abc123");
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe("task-abc123");
    });

    it("returns empty array for unknown task", () => {
      expect(backend.getTask("nonexistent")).toHaveLength(0);
    });

    it("updates a task title → file renamed", () => {
      backend.insertTask(makeTask());

      // Get original file path
      const inboxBefore = fs.readdirSync(path.join(tmpDir, "inbox"));
      expect(inboxBefore.some((f) => f.includes("buy-groceries"))).toBe(true);

      backend.updateTask("task-abc123", { title: "Buy vegetables" });

      const [task] = backend.getTask("task-abc123");
      expect(task.title).toBe("Buy vegetables");

      // Old file gone, new file created
      const inboxAfter = fs.readdirSync(path.join(tmpDir, "inbox"));
      expect(inboxAfter.some((f) => f.includes("buy-vegetables"))).toBe(true);
      expect(inboxAfter.some((f) => f.includes("buy-groceries"))).toBe(false);
    });

    it("does not delete old file when rename write fails", () => {
      backend.insertTask(makeTask());

      const writeSpy = vi.spyOn(fs, "writeSync").mockImplementationOnce(() => {
        throw new Error("disk full");
      });

      expect(() => backend.updateTask("task-abc123", { title: "Buy vegetables" })).toThrow(
        StorageError,
      );
      writeSpy.mockRestore();

      const [task] = backend.getTask("task-abc123");
      expect(task.title).toBe("Buy groceries");

      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      expect(inboxFiles.some((f) => f.includes("buy-groceries"))).toBe(true);
      expect(inboxFiles.some((f) => f.includes("buy-vegetables"))).toBe(false);
    });

    it("updates task project → file moves to new directory", () => {
      backend.insertProject(makeProject());
      backend.insertTask(makeTask());

      // Initially in inbox
      expect(fs.readdirSync(path.join(tmpDir, "inbox")).some((f) => f.endsWith(".md"))).toBe(true);

      backend.updateTask("task-abc123", { projectId: "proj-1" });

      // Now in project dir
      const projectFiles = fs
        .readdirSync(path.join(tmpDir, "projects", projectDirectoryName("Work", "proj-1")))
        .filter((f) => f.endsWith(".md"));
      expect(projectFiles).toHaveLength(1);

      // Gone from inbox
      const inboxMdFiles = fs
        .readdirSync(path.join(tmpDir, "inbox"))
        .filter((f) => f.endsWith(".md"));
      expect(inboxMdFiles).toHaveLength(0);
    });

    it("deletes a task → file removed", () => {
      backend.insertTask(makeTask());
      backend.deleteTask("task-abc123");

      expect(backend.listTasks()).toHaveLength(0);
      const inboxFiles = fs
        .readdirSync(path.join(tmpDir, "inbox"))
        .filter((f) => f.endsWith(".md"));
      expect(inboxFiles).toHaveLength(0);
    });

    it("deletes child tasks, comments, activity, relations, and tag joins like SQLite cascades", () => {
      backend.insertTask(makeTask({ id: "parent", title: "Parent" }));
      backend.insertTask(makeTask({ id: "child", title: "Child", parentId: "parent" }));
      backend.insertTask(makeTask({ id: "related", title: "Related" }));
      backend.insertTag(makeTag());
      backend.insertTaskTag("child", "tag-1");
      backend.insertTaskComment({
        id: "comment-1",
        taskId: "child",
        content: "note",
        createdAt: now,
        updatedAt: now,
      });
      backend.insertTaskActivity({
        id: "activity-1",
        taskId: "child",
        action: "created",
        field: null,
        oldValue: null,
        newValue: null,
        createdAt: now,
      });
      backend.insertTaskRelation({ taskId: "child", relatedTaskId: "related", type: "blocks" });

      backend.deleteTask("parent");

      expect(backend.getTask("parent")).toHaveLength(0);
      expect(backend.getTask("child")).toHaveLength(0);
      expect(backend.getTaskTags("child")).toHaveLength(0);
      expect(backend.listTaskComments("child")).toHaveLength(0);
      expect(backend.listTaskActivity("child")).toHaveLength(0);
      expect(backend.listTaskRelations()).toHaveLength(0);
      expect(backend.getTask("related")).toHaveLength(1);
      expect(fs.existsSync(path.join(tmpDir, "_task_meta", metadataFilename("child")))).toBe(false);

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.listTaskRelations()).toHaveLength(0);
      expect(reloaded.listTaskComments("child")).toHaveLength(0);
      expect(reloaded.listTaskActivity("child")).toHaveLength(0);
    });

    it("deleteManyTasks", () => {
      backend.insertTask(makeTask({ id: "t1", title: "Task 1" }));
      backend.insertTask(makeTask({ id: "t2", title: "Task 2" }));
      backend.insertTask(makeTask({ id: "t3", title: "Task 3" }));
      backend.deleteManyTasks(["t1", "t3"]);
      expect(backend.listTasks()).toHaveLength(1);
      expect(backend.listTasks()[0].id).toBe("t2");
    });

    it("updateManyTasks", () => {
      backend.insertTask(makeTask({ id: "t1", title: "Task 1" }));
      backend.insertTask(makeTask({ id: "t2", title: "Task 2" }));
      backend.updateManyTasks(["t1", "t2"], { priority: 1 });
      expect(backend.getTask("t1")[0].priority).toBe(1);
      expect(backend.getTask("t2")[0].priority).toBe(1);
    });

    it("stores description in file body", () => {
      backend.insertTask(makeTask({ description: "Detailed notes here" }));

      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      const mdFile = inboxFiles.find((f) => f.endsWith(".md"))!;
      const content = fs.readFileSync(path.join(tmpDir, "inbox", mdFile), "utf-8");

      expect(content).toContain("# Buy groceries");
      expect(content).toContain("Detailed notes here");
    });

    it("rejects duplicate task IDs like SQLite primary keys", () => {
      backend.insertTask(makeTask({ id: "dupe", title: "First" }));

      expect(() => backend.insertTask(makeTask({ id: "dupe", title: "Second" }))).toThrow(
        /already exists/,
      );
      expect(backend.getTask("dupe")[0].title).toBe("First");
    });

    it("keeps same-title tasks with colliding legacy suffixes in separate files", () => {
      backend.insertTask(makeTask({ id: "first-shared", title: "Same title" }));
      backend.insertTask(makeTask({ id: "second-shared", title: "Same title" }));

      expect(
        fs.readdirSync(path.join(tmpDir, "inbox")).filter((name) => name.endsWith(".md")),
      ).toEqual(
        [
          taskFilename("Same title", "first-shared"),
          taskFilename("Same title", "second-shared"),
        ].sort(),
      );
      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.getTask("first-shared")).toHaveLength(1);
      expect(reloaded.getTask("second-shared")).toHaveLength(1);
    });

    it("fails closed instead of overwriting a task path owned by another ID", () => {
      backend.insertTask(makeTask({ id: "foreign-owner", title: "Foreign" }));
      const inboxPath = path.join(tmpDir, "inbox");
      const foreignPath = path.join(inboxPath, taskFilename("Foreign", "foreign-owner"));
      const occupiedPath = path.join(inboxPath, taskFilename("Target", "target-owner"));
      fs.renameSync(foreignPath, occupiedPath);
      const before = fs.readFileSync(occupiedPath);

      expect(() => backend.insertTask(makeTask({ id: "target-owner", title: "Target" }))).toThrow(
        /ownership mismatch/i,
      );
      expect(fs.readFileSync(occupiedPath)).toEqual(before);
      expect(backend.getTask("target-owner")).toHaveLength(0);
    });

    it("rejects missing parent and section references like SQLite foreign keys", () => {
      expect(() => backend.insertTask(makeTask({ parentId: "missing-parent" }))).toThrow(
        /Parent task "missing-parent" not found/,
      );
      expect(() => backend.insertTask(makeTask({ sectionId: "missing-section" }))).toThrow(
        /Section "missing-section" not found/,
      );
      expect(backend.listTasks()).toHaveLength(0);
    });

    it("rejects missing project references instead of silently falling back to inbox", () => {
      expect(() => backend.insertTask(makeTask({ projectId: "missing-project" }))).toThrow(
        /Project "missing-project" not found/,
      );
      expect(backend.listTasks()).toHaveLength(0);
    });
  });

  describe("Task-Tag Relations", () => {
    it("inserts and retrieves task tags", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask());
      backend.insertTaskTag("task-abc123", "tag-1");

      const tags = backend.getTaskTags("task-abc123");
      expect(tags).toHaveLength(1);
      expect(tags[0].tags.name).toBe("urgent");
    });

    it("tags appear in frontmatter of task file", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask());
      backend.insertTaskTag("task-abc123", "tag-1");

      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      const mdFile = inboxFiles.find((f) => f.endsWith(".md"))!;
      const content = fs.readFileSync(path.join(tmpDir, "inbox", mdFile), "utf-8");

      expect(content).toContain("tags:");
      expect(content).toContain("- urgent");
    });

    it("listAllTaskTags returns all task-tag joins", () => {
      backend.insertTag(makeTag({ id: "tag-1", name: "urgent" }));
      backend.insertTag(makeTag({ id: "tag-2", name: "home" }));
      backend.insertTask(makeTask({ id: "t1", title: "Task 1" }));
      backend.insertTask(makeTask({ id: "t2", title: "Task 2" }));
      backend.insertTaskTag("t1", "tag-1");
      backend.insertTaskTag("t1", "tag-2");
      backend.insertTaskTag("t2", "tag-1");

      const all = backend.listAllTaskTags();
      expect(all).toHaveLength(3);

      const t1Tags = all.filter((j) => j.task_tags.taskId === "t1");
      expect(t1Tags).toHaveLength(2);
      expect(t1Tags.map((j) => j.tags.name).sort()).toEqual(["home", "urgent"]);
    });

    it("listAllTaskTags returns empty array when no tags assigned", () => {
      backend.insertTask(makeTask());
      expect(backend.listAllTaskTags()).toHaveLength(0);
    });

    it("deleteTaskTags removes all tags and updates file", () => {
      backend.insertTag(makeTag());
      backend.insertTag(makeTag({ id: "tag-2", name: "home" }));
      backend.insertTask(makeTask());
      backend.insertTaskTag("task-abc123", "tag-1");
      backend.insertTaskTag("task-abc123", "tag-2");

      backend.deleteTaskTags("task-abc123");
      expect(backend.getTaskTags("task-abc123")).toHaveLength(0);

      // File should no longer have tags in frontmatter
      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      const mdFile = inboxFiles.find((f) => f.endsWith(".md"))!;
      const content = fs.readFileSync(path.join(tmpDir, "inbox", mdFile), "utf-8");
      expect(content).not.toContain("tags:");
    });

    it("rejects task-tag joins with missing tasks or tags", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask());

      expect(() => backend.insertTaskTag("missing-task", "tag-1")).toThrow(
        /Task "missing-task" not found/,
      );
      expect(() => backend.insertTaskTag("task-abc123", "missing-tag")).toThrow(
        /Tag "missing-tag" not found/,
      );
    });
  });

  describe("Projects", () => {
    it("creates project directory + _project.yaml", () => {
      backend.insertProject(makeProject());
      expect(backend.listProjects()).toHaveLength(1);

      const projectDir = path.join(tmpDir, "projects", projectDirectoryName("Work", "proj-1"));
      expect(fs.existsSync(projectDir)).toBe(true);
      const metaPath = path.join(projectDir, "_project.yaml");
      expect(fs.existsSync(metaPath)).toBe(true);
      expect(fs.readFileSync(metaPath, "utf-8")).toContain("name: Work");
    });

    it("persists inserted project name after reload", () => {
      backend.insertProject(makeProject({ name: "Long Form Project" }));

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();

      expect(reloaded.getProject("proj-1")[0].name).toBe("Long Form Project");
    });

    it("gets project by ID", () => {
      backend.insertProject(makeProject());
      expect(backend.getProject("proj-1")).toHaveLength(1);
    });

    it("gets project by name", () => {
      backend.insertProject(makeProject());
      expect(backend.getProjectByName("Work")).toHaveLength(1);
      expect(backend.getProjectByName("Nonexistent")).toHaveLength(0);
    });

    it("rejects duplicate projects and missing parent references like SQLite", () => {
      backend.insertProject(makeProject());
      expect(() => backend.insertProject(makeProject({ name: "Other" }))).toThrow(
        /Project "proj-1" already exists/,
      );
      expect(() => backend.insertProject(makeProject({ id: "proj-2", name: "Work" }))).toThrow(
        /Project name "Work" already exists/,
      );
      expect(() =>
        backend.insertProject(makeProject({ id: "proj-3", name: "Child", parentId: "missing" })),
      ).toThrow(/Parent project "missing" not found/);
    });

    it("keeps projects whose names have the same filesystem slug separate", () => {
      backend.insertProject(makeProject({ id: "accented", name: "Café" }));
      backend.insertProject(makeProject({ id: "plain", name: "Cafe" }));
      const directories = fs.readdirSync(path.join(tmpDir, "projects")).sort();
      expect(directories).toEqual(
        [projectDirectoryName("Café", "accented"), projectDirectoryName("Cafe", "plain")].sort(),
      );
    });

    it("fails closed instead of claiming an occupied project directory", () => {
      const occupiedPath = path.join(
        tmpDir,
        "projects",
        projectDirectoryName("Target", "target-project"),
      );
      fs.mkdirSync(occupiedPath, { mode: 0o700 });
      fs.writeFileSync(
        path.join(occupiedPath, "_project.yaml"),
        "id: foreign-project\nname: Foreign\n",
        { mode: 0o600 },
      );
      const before = fs.readFileSync(path.join(occupiedPath, "_project.yaml"));

      expect(() =>
        backend.insertProject(makeProject({ id: "target-project", name: "Target" })),
      ).toThrow(/ownership mismatch/i);
      expect(fs.readFileSync(path.join(occupiedPath, "_project.yaml"))).toEqual(before);
    });

    it("updates a project", () => {
      backend.insertProject(makeProject());
      backend.updateProject("proj-1", { archived: true });
      expect(backend.getProject("proj-1")[0].archived).toBe(true);
    });

    it("persists renamed project name after reload", () => {
      backend.insertProject(makeProject());
      backend.updateProject("proj-1", { name: "Personal" });

      // Verify in-memory
      const updated = backend.getProject("proj-1")[0];
      expect(updated.name).toBe("Personal");

      // Verify on disk: reload from the same directory
      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      const project = reloaded.getProject("proj-1")[0];
      expect(project.name).toBe("Personal");
    });

    it("rejects template and section references to missing projects like SQLite", () => {
      expect(() => backend.insertTemplate(makeTemplate({ projectId: "missing-project" }))).toThrow(
        /Project "missing-project" not found for template/,
      );
      expect(() =>
        backend.insertSection({
          id: "section-1",
          projectId: "missing-project",
          name: "Backlog",
          sortOrder: 0,
          isCollapsed: false,
          createdAt: now,
        }),
      ).toThrow(/Project "missing-project" not found for section/);
    });

    it("refuses to delete a project referenced by a task template like SQLite", () => {
      backend.insertProject(makeProject());
      backend.insertTemplate(makeTemplate({ projectId: "proj-1" }));

      expect(() => backend.deleteProject("proj-1")).toThrow(/referenced by task template/);
      expect(backend.getProject("proj-1")).toHaveLength(1);
    });

    it("deletes project, detaches children, removes sections, and moves tasks to inbox", () => {
      backend.insertProject(makeProject());
      backend.insertProject(
        makeProject({ id: "child-project", name: "Child", parentId: "proj-1" }),
      );
      backend.insertSection({
        id: "section-1",
        projectId: "proj-1",
        name: "Backlog",
        sortOrder: 0,
        isCollapsed: false,
        createdAt: now,
      });
      backend.insertTask(makeTask({ projectId: "proj-1", sectionId: "section-1" }));

      backend.deleteProject("proj-1");

      expect(backend.listProjects()).toHaveLength(1);
      expect(backend.getProject("child-project")[0].parentId).toBeNull();
      expect(backend.listSections("proj-1")).toHaveLength(0);
      // Task should now be in inbox without a dangling section.
      const task = backend.getTask("task-abc123")[0];
      expect(task.projectId).toBeNull();
      expect(task.sectionId).toBeNull();

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.getProject("child-project")[0].parentId).toBeNull();
      expect(reloaded.listSections("proj-1")).toHaveLength(0);
      expect(reloaded.getTask("task-abc123")[0]).toMatchObject({
        projectId: null,
        sectionId: null,
      });
    });
  });

  describe("Tags", () => {
    it("inserts and lists tags", () => {
      backend.insertTag(makeTag());
      expect(backend.listTags()).toHaveLength(1);
    });

    it("rejects duplicate tag IDs and names like SQLite", () => {
      backend.insertTag(makeTag());
      expect(() => backend.insertTag(makeTag({ name: "home" }))).toThrow(
        /Tag "tag-1" already exists/,
      );
      expect(() => backend.insertTag(makeTag({ id: "tag-2", name: "urgent" }))).toThrow(
        /Tag name "urgent" already exists/,
      );
    });

    it("persists to _tags.yaml", () => {
      backend.insertTag(makeTag());
      const content = fs.readFileSync(path.join(tmpDir, "_tags.yaml"), "utf-8");
      expect(content).toContain("urgent");
    });

    it("gets tag by name", () => {
      backend.insertTag(makeTag());
      expect(backend.getTagByName("urgent")).toHaveLength(1);
      expect(backend.getTagByName("nonexistent")).toHaveLength(0);
    });

    it("deletes a tag and removes persisted task frontmatter references", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask());
      backend.insertTaskTag("task-abc123", "tag-1");

      backend.deleteTag("tag-1");

      expect(backend.listTags()).toHaveLength(0);
      expect(backend.getTaskTags("task-abc123")).toHaveLength(0);

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.getTaskTags("task-abc123")).toHaveLength(0);
    });
  });

  describe("App Settings", () => {
    it("set, get, delete → _settings.yaml roundtrip", () => {
      backend.setAppSetting("theme", "dark");
      expect(backend.getAppSetting("theme")?.value).toBe("dark");

      // Verify on disk
      const content = fs.readFileSync(path.join(tmpDir, "_settings.yaml"), "utf-8");
      expect(content).toContain("theme");

      backend.deleteAppSetting("theme");
      expect(backend.getAppSetting("theme")).toBeUndefined();
    });

    it("updates on re-set", () => {
      backend.setAppSetting("theme", "light");
      backend.setAppSetting("theme", "dark");
      expect(backend.getAppSetting("theme")?.value).toBe("dark");
    });
  });

  describe("Plugin Settings", () => {
    it("save and load → _plugins/<id>.yaml roundtrip", () => {
      backend.savePluginSettings("pomodoro", '{"work":25}');
      const row = backend.loadPluginSettings("pomodoro");
      expect(row?.settings).toBe('{"work":25}');

      // Verify on disk
      expect(fs.existsSync(path.join(tmpDir, "_plugins", "pomodoro.yaml"))).toBe(true);
    });

    it("returns undefined for unknown plugin", () => {
      expect(backend.loadPluginSettings("nonexistent")).toBeUndefined();
    });
  });

  describe("Plugin Permissions", () => {
    it("set, get, delete → _plugins/permissions.yaml roundtrip", () => {
      backend.setPluginPermissions("p1", ["task:read", "storage"]);
      expect(backend.getPluginPermissions("p1")).toEqual(["task:read", "storage"]);

      // Verify on disk
      expect(fs.existsSync(path.join(tmpDir, "_plugins", "permissions.yaml"))).toBe(true);

      backend.deletePluginPermissions("p1");
      expect(backend.getPluginPermissions("p1")).toBeNull();
    });

    it("returns null for unknown plugin", () => {
      expect(backend.getPluginPermissions("unknown")).toBeNull();
    });
  });

  describe("Chat Messages", () => {
    it("inserts and lists → _chat/<sessionId>.yaml roundtrip", () => {
      backend.insertChatMessage({
        sessionId: "s1",
        role: "user",
        content: "Hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });

      const messages = backend.listChatMessages("s1");
      expect(messages).toHaveLength(1);
      expect(messages[0].content).toBe("Hello");

      // Verify on disk
      expect(fs.existsSync(path.join(tmpDir, "_chat", metadataFilename("s1")))).toBe(true);
    });

    it("deletes a chat session", () => {
      backend.insertChatMessage({
        sessionId: "s1",
        role: "user",
        content: "Hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });

      backend.deleteChatSession("s1");
      expect(backend.listChatMessages("s1")).toHaveLength(0);
      expect(fs.existsSync(path.join(tmpDir, "_chat", metadataFilename("s1")))).toBe(false);
    });

    it("keeps abc and ABC sessions distinct on a simulated case-insensitive filesystem", () => {
      const simulated = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      simulated.initialize();
      for (const sessionId of ["abc", "ABC"]) {
        simulated.insertChatMessage({
          sessionId,
          role: "user",
          content: `Message for ${sessionId}`,
          toolCallId: null,
          toolCalls: null,
          createdAt: now,
        });
      }

      const files = fs.readdirSync(path.join(tmpDir, "_chat")).sort();
      expect(files).toEqual([metadataFilename("ABC"), metadataFilename("abc")].sort());
      expect(files[0].toLowerCase()).not.toBe(files[1].toLowerCase());

      const reloaded = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      reloaded.initialize();
      expect(reloaded.listChatMessages("abc")[0].content).toBe("Message for abc");
      expect(reloaded.listChatMessages("ABC")[0].content).toBe("Message for ABC");
    });

    it("rejects unsafe chat session IDs", () => {
      backend.setAppSetting("theme", "dark");
      const settingsPath = path.join(tmpDir, "_settings.yaml");

      expect(() =>
        backend.insertChatMessage({
          sessionId: "../_settings",
          role: "user",
          content: "Hello",
          toolCallId: null,
          toolCalls: null,
          createdAt: now,
        }),
      ).toThrow(StorageError);

      expect(() => backend.deleteChatSession("../_settings")).toThrow(StorageError);
      expect(fs.existsSync(settingsPath)).toBe(true);
      expect(fs.readFileSync(settingsPath, "utf-8")).toContain("dark");
    });

    it("getLatestSessionId returns most recent", () => {
      backend.insertChatMessage({
        sessionId: "s1",
        role: "user",
        content: "Old",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2025-01-01T00:00:00.000Z",
      });
      backend.insertChatMessage({
        sessionId: "s2",
        role: "user",
        content: "New",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2025-06-01T00:00:00.000Z",
      });
      expect(backend.getLatestSessionId()?.sessionId).toBe("s2");
    });

    it("returns undefined when no sessions", () => {
      expect(backend.getLatestSessionId()).toBeUndefined();
    });
  });

  describe("Task metadata", () => {
    it("rejects task relations with missing tasks and duplicate primary keys", () => {
      backend.insertTask(makeTask({ id: "source", title: "Source" }));
      backend.insertTask(makeTask({ id: "target", title: "Target" }));

      expect(() =>
        backend.insertTaskRelation({ taskId: "missing", relatedTaskId: "target", type: "blocks" }),
      ).toThrow(/Task "missing" not found for relation/);
      expect(() =>
        backend.insertTaskRelation({ taskId: "source", relatedTaskId: "missing", type: "blocks" }),
      ).toThrow(/Related task "missing" not found for relation/);

      backend.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" });
      expect(() =>
        backend.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" }),
      ).toThrow(/already exists/);
    });

    it("rejects comments and activity for missing tasks", () => {
      expect(() =>
        backend.insertTaskComment({
          id: "comment-1",
          taskId: "missing-task",
          content: "Hello",
          createdAt: now,
          updatedAt: now,
        }),
      ).toThrow(StorageError);

      expect(() =>
        backend.insertTaskActivity({
          id: "activity-1",
          taskId: "missing-task",
          action: "update",
          field: null,
          oldValue: null,
          newValue: null,
          createdAt: now,
        }),
      ).toThrow(StorageError);

      expect(fs.existsSync(path.join(tmpDir, "_task_meta", metadataFilename("missing-task")))).toBe(
        false,
      );
    });

    it("removes task metadata files after the last comment is deleted", () => {
      backend.insertTask(makeTask());
      backend.insertTaskComment({
        id: "comment-1",
        taskId: "task-abc123",
        content: "Hello",
        createdAt: now,
        updatedAt: now,
      });

      const metaPath = path.join(tmpDir, "_task_meta", metadataFilename("task-abc123"));
      expect(fs.existsSync(metaPath)).toBe(true);

      backend.deleteTaskComment("comment-1");

      expect(fs.existsSync(metaPath)).toBe(false);
    });

    it("keeps abc and ABC task metadata distinct on a simulated case-insensitive filesystem", () => {
      const simulated = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      simulated.initialize();
      for (const taskId of ["abc", "ABC"]) {
        simulated.insertTask(makeTask({ id: taskId, title: `Task ${taskId}` }));
        simulated.insertTaskComment({
          id: `comment-${taskId}`,
          taskId,
          content: `Comment for ${taskId}`,
          createdAt: now,
          updatedAt: now,
        });
      }

      const files = fs.readdirSync(path.join(tmpDir, "_task_meta")).sort();
      expect(files).toEqual([metadataFilename("ABC"), metadataFilename("abc")].sort());
      expect(files[0].toLowerCase()).not.toBe(files[1].toLowerCase());

      const reloaded = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      reloaded.initialize();
      expect(reloaded.listTaskComments("abc")[0].content).toBe("Comment for abc");
      expect(reloaded.listTaskComments("ABC")[0].content).toBe("Comment for ABC");
    });
  });

  describe("durable private metadata replacement", () => {
    it("coalesces task and sidecar persistence within a composite transaction", () => {
      backend.runInTransaction(() => {
        backend.insertTask(makeTask());
        for (let index = 0; index < 20; index += 1) {
          backend.insertTag({
            id: `batched-tag-${index}`,
            name: `Batched tag ${index}`,
            color: null,
          });
          backend.insertTask(
            makeTask({
              id: `batched-related-${index}`,
              title: `Related ${index}`,
              remindAt: now,
              sortOrder: index + 1,
            }),
          );
        }
      });
      backend.reconcileReminderOccurrences(now);
      const occurrences = Array.from({ length: 20 }, (_, index) => {
        const id = reminderOccurrenceId(`batched-related-${index}`, now);
        const occurrence = backend.getReminderOccurrence(id);
        if (!occurrence) throw new Error(`Missing reminder occurrence ${id}`);
        return occurrence;
      });
      const taskPath = path.resolve(tmpDir, "inbox", taskFilename("Buy groceries", "task-abc123"));
      const metaPath = path.resolve(tmpDir, "_task_meta", metadataFilename("task-abc123"));
      const tagPath = path.resolve(tmpDir, "_tags.yaml");
      const relationPath = path.resolve(tmpDir, "_task_relations.yaml");
      const reminderPath = path.resolve(tmpDir, "_reminders.yaml");
      const rename = vi.spyOn(fs, "renameSync");

      backend.runInTransaction(() => {
        for (let index = 0; index < 20; index += 1) {
          backend.insertTag({
            id: `transaction-tag-${index}`,
            name: `Transaction tag ${index}`,
            color: null,
          });
          backend.insertTaskTag("task-abc123", `batched-tag-${index}`);
          backend.insertTaskComment({
            id: `batched-comment-${index}`,
            taskId: "task-abc123",
            content: `Comment ${index}`,
            createdAt: now,
            updatedAt: now,
          });
          backend.insertTaskActivity({
            id: `batched-activity-${index}`,
            taskId: "task-abc123",
            action: "updated",
            field: null,
            oldValue: null,
            newValue: null,
            createdAt: now,
          });
          backend.insertTaskRelation({
            taskId: "task-abc123",
            relatedTaskId: `batched-related-${index}`,
            type: "blocks",
          });
          const occurrence = occurrences[index];
          backend.deleteReminderOccurrence(occurrence.id);
          backend.insertReminderOccurrence({
            ...occurrence,
            lastError: `Batched reminder ${index}`,
          });
        }
      });

      for (const destinationPath of [taskPath, metaPath, tagPath, relationPath, reminderPath]) {
        const publications = rename.mock.calls.filter(
          ([, destination]) => path.resolve(String(destination)) === destinationPath,
        );
        expect(publications, destinationPath).toHaveLength(1);
      }
      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.listTags()).toHaveLength(40);
      expect(reloaded.getTaskTags("task-abc123")).toHaveLength(20);
      expect(reloaded.listTaskComments("task-abc123")).toHaveLength(20);
      expect(reloaded.listTaskActivity("task-abc123")).toHaveLength(20);
      expect(reloaded.getTaskRelations("task-abc123")).toHaveLength(20);
      expect(reloaded.getReminderOccurrence(occurrences[0].id)?.lastError).toBe(
        "Batched reminder 0",
      );
    });

    it("keeps settings bytes unchanged on an injected ENOSPC write", () => {
      backend.setAppSetting("theme", "dark");
      const filePath = path.join(tmpDir, "_settings.yaml");
      const before = fs.readFileSync(filePath);
      vi.spyOn(fs, "writeSync").mockImplementationOnce(() => {
        throw Object.assign(new Error("injected ENOSPC"), { code: "ENOSPC" });
      });

      expect(() => backend.setAppSetting("theme", "light")).toThrow(StorageError);
      expect(fs.readFileSync(filePath)).toEqual(before);
      expect(fs.readdirSync(tmpDir).some((name) => name.includes(".junban-tmp-"))).toBe(false);
    });

    it("keeps chat bytes unchanged on an injected replacement fsync failure", () => {
      const firstMessage = {
        sessionId: "durable-chat",
        role: "user" as const,
        content: "first",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      };
      backend.insertChatMessage(firstMessage);
      const filePath = path.join(tmpDir, "_chat", metadataFilename("durable-chat"));
      const before = fs.readFileSync(filePath);
      vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => {
        throw Object.assign(new Error("injected fsync failure"), { code: "EIO" });
      });

      expect(() => backend.insertChatMessage({ ...firstMessage, content: "second" })).toThrow(
        StorageError,
      );
      expect(fs.readFileSync(filePath)).toEqual(before);
      expect(
        fs.readdirSync(path.dirname(filePath)).some((name) => name.includes(".junban-tmp-")),
      ).toBe(false);
    });

    it("keeps plugin settings bytes unchanged on an injected rename failure", () => {
      backend.savePluginSettings("durable-plugin", '{"enabled":false}');
      const filePath = path.join(tmpDir, "_plugins", "durable-plugin.yaml");
      const before = fs.readFileSync(filePath);
      vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
        throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
      });

      expect(() => backend.savePluginSettings("durable-plugin", '{"enabled":true}')).toThrow(
        StorageError,
      );
      expect(fs.readFileSync(filePath)).toEqual(before);
      expect(
        fs.readdirSync(path.dirname(filePath)).some((name) => name.includes(".junban-tmp-")),
      ).toBe(false);
    });
  });

  describe("Persistence across initialize", () => {
    it("loads legacy paths and migrates owned records on the next coordinated write", () => {
      backend.insertProject(makeProject());
      backend.insertTask(makeTask({ projectId: "proj-1" }));
      const canonicalProjectPath = path.join(
        tmpDir,
        "projects",
        projectDirectoryName("Work", "proj-1"),
      );
      const legacyProjectPath = path.join(tmpDir, "projects", "work");
      fs.renameSync(canonicalProjectPath, legacyProjectPath);
      const canonicalTaskPath = path.join(
        legacyProjectPath,
        taskFilename("Buy groceries", "task-abc123"),
      );
      const legacyTaskPath = path.join(
        legacyProjectPath,
        legacyTaskFilename("Buy groceries", "task-abc123"),
      );
      fs.renameSync(canonicalTaskPath, legacyTaskPath);
      fs.writeFileSync(path.join(legacyProjectPath, "attachment.txt"), "keep me");

      const migrating = new MarkdownBackend(tmpDir);
      migrating.initialize();
      expect(migrating.getTask("task-abc123")).toHaveLength(1);
      migrating.setAppSetting("migration-trigger", "done");

      expect(fs.existsSync(canonicalProjectPath)).toBe(true);
      expect(
        fs.existsSync(
          path.join(canonicalProjectPath, taskFilename("Buy groceries", "task-abc123")),
        ),
      ).toBe(true);
      expect(fs.existsSync(path.join(legacyProjectPath, "_project.yaml"))).toBe(false);
      expect(fs.readFileSync(path.join(legacyProjectPath, "attachment.txt"), "utf-8")).toBe(
        "keep me",
      );
    });

    it("loads and transactionally migrates legacy chat and task metadata paths", () => {
      backend.insertTask(makeTask({ id: "abc", title: "Legacy metadata task" }));
      backend.insertTaskComment({
        id: "legacy-comment",
        taskId: "abc",
        content: "Legacy comment",
        createdAt: now,
        updatedAt: now,
      });
      backend.insertChatMessage({
        sessionId: "abc",
        role: "user",
        content: "Legacy chat",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });

      const legacyChatPath = path.join(tmpDir, "_chat", "abc.yaml");
      const canonicalChatPath = path.join(tmpDir, "_chat", metadataFilename("abc"));
      const legacyMetaPath = path.join(tmpDir, "_task_meta", "abc.yaml");
      const canonicalMetaPath = path.join(tmpDir, "_task_meta", metadataFilename("abc"));
      fs.renameSync(canonicalChatPath, legacyChatPath);
      fs.renameSync(canonicalMetaPath, legacyMetaPath);

      const migrating = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      migrating.initialize();
      expect(migrating.listChatMessages("abc")[0].content).toBe("Legacy chat");
      expect(migrating.listTaskComments("abc")[0].content).toBe("Legacy comment");
      migrating.setAppSetting("metadata-migration-trigger", "done");

      expect(fs.existsSync(legacyChatPath)).toBe(false);
      expect(fs.existsSync(legacyMetaPath)).toBe(false);
      expect(fs.existsSync(canonicalChatPath)).toBe(true);
      expect(fs.existsSync(canonicalMetaPath)).toBe(true);

      migrating.insertTask(makeTask({ id: "ABC", title: "Case-distinct task" }));
      migrating.insertTaskComment({
        id: "case-comment",
        taskId: "ABC",
        content: "Case-distinct comment",
        createdAt: now,
        updatedAt: now,
      });
      migrating.insertChatMessage({
        sessionId: "ABC",
        role: "user",
        content: "Case-distinct chat",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });
      expect(migrating.listChatMessages("abc")[0].content).toBe("Legacy chat");
      expect(migrating.listChatMessages("ABC")[0].content).toBe("Case-distinct chat");
    });

    it.skipIf(process.platform === "win32" || process.platform === "darwin")(
      "preserves and migrates case-distinct legacy metadata files on case-sensitive Linux",
      () => {
        for (const id of ["abc", "ABC"]) {
          backend.insertTask(makeTask({ id, title: `Linux task ${id}` }));
          backend.insertTaskComment({
            id: `linux-comment-${id}`,
            taskId: id,
            content: `Linux comment ${id}`,
            createdAt: now,
            updatedAt: now,
          });
          backend.insertChatMessage({
            sessionId: id,
            role: "user",
            content: `Linux chat ${id}`,
            toolCallId: null,
            toolCalls: null,
            createdAt: now,
          });
        }
        for (const id of ["abc", "ABC"]) {
          fs.renameSync(
            path.join(tmpDir, "_chat", metadataFilename(id)),
            path.join(tmpDir, "_chat", `${id}.yaml`),
          );
          fs.renameSync(
            path.join(tmpDir, "_task_meta", metadataFilename(id)),
            path.join(tmpDir, "_task_meta", `${id}.yaml`),
          );
        }

        const linux = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: false });
        linux.initialize();
        expect(linux.listChatMessages("abc")[0].content).toBe("Linux chat abc");
        expect(linux.listChatMessages("ABC")[0].content).toBe("Linux chat ABC");
        linux.setAppSetting("linux-migration", "done");

        for (const id of ["abc", "ABC"]) {
          expect(fs.existsSync(path.join(tmpDir, "_chat", `${id}.yaml`))).toBe(false);
          expect(fs.existsSync(path.join(tmpDir, "_task_meta", `${id}.yaml`))).toBe(false);
          expect(fs.existsSync(path.join(tmpDir, "_chat", metadataFilename(id)))).toBe(true);
          expect(fs.existsSync(path.join(tmpDir, "_task_meta", metadataFilename(id)))).toBe(true);
        }
      },
      30_000,
    );

    it.skipIf(process.platform === "win32" || process.platform === "darwin")(
      "rejects simulated case-fold-equivalent legacy owners without changing either file",
      () => {
        for (const id of ["abc", "ABC"]) {
          backend.insertChatMessage({
            sessionId: id,
            role: "user",
            content: `Collision ${id}`,
            toolCallId: null,
            toolCalls: null,
            createdAt: now,
          });
        }
        for (const id of ["abc", "ABC"]) {
          fs.renameSync(
            path.join(tmpDir, "_chat", metadataFilename(id)),
            path.join(tmpDir, "_chat", `${id}.yaml`),
          );
        }
        const lowerBefore = fs.readFileSync(path.join(tmpDir, "_chat", "abc.yaml"));
        const upperBefore = fs.readFileSync(path.join(tmpDir, "_chat", "ABC.yaml"));

        expect(() =>
          new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true }).initialize(),
        ).toThrow(/case-fold-equivalent/i);
        expect(fs.readFileSync(path.join(tmpDir, "_chat", "abc.yaml"))).toEqual(lowerBefore);
        expect(fs.readFileSync(path.join(tmpDir, "_chat", "ABC.yaml"))).toEqual(upperBefore);
      },
    );

    it("rejects case-fold-equivalent foreign metadata ownership before writes", () => {
      backend.insertTask(makeTask({ id: "abc", title: "Lowercase owner" }));
      backend.insertTask(makeTask({ id: "ABC", title: "Uppercase owner" }));
      backend.insertTaskComment({
        id: "foreign-comment",
        taskId: "ABC",
        content: "Do not overwrite",
        createdAt: now,
        updatedAt: now,
      });
      backend.insertChatMessage({
        sessionId: "ABC",
        role: "user",
        content: "Do not overwrite",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });

      const occupiedChatPath = path.join(tmpDir, "_chat", metadataFilename("abc").toUpperCase());
      const occupiedMetaPath = path.join(
        tmpDir,
        "_task_meta",
        metadataFilename("abc").toUpperCase(),
      );
      fs.renameSync(path.join(tmpDir, "_chat", metadataFilename("ABC")), occupiedChatPath);
      fs.renameSync(path.join(tmpDir, "_task_meta", metadataFilename("ABC")), occupiedMetaPath);
      const chatBefore = fs.readFileSync(occupiedChatPath);
      const metaBefore = fs.readFileSync(occupiedMetaPath);

      const simulated = new MarkdownBackend(tmpDir, true, { caseInsensitivePaths: true });
      simulated.initialize();
      expect(() =>
        simulated.insertChatMessage({
          sessionId: "abc",
          role: "user",
          content: "Must fail",
          toolCallId: null,
          toolCalls: null,
          createdAt: now,
        }),
      ).toThrow(/ownership mismatch|occupied/i);
      expect(() =>
        simulated.insertTaskComment({
          id: "lower-comment",
          taskId: "abc",
          content: "Must fail",
          createdAt: now,
          updatedAt: now,
        }),
      ).toThrow(/ownership mismatch|occupied/i);
      expect(fs.readFileSync(occupiedChatPath)).toEqual(chatBefore);
      expect(fs.readFileSync(occupiedMetaPath)).toEqual(metaBefore);
      expect(fs.existsSync(path.join(tmpDir, "_chat", metadataFilename("abc")))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, "_task_meta", metadataFilename("abc")))).toBe(false);
    });

    it("recovers legacy metadata migration after a process crash", () => {
      backend.insertTask(makeTask({ id: "crash-meta", title: "Crash metadata" }));
      backend.insertTaskComment({
        id: "crash-comment",
        taskId: "crash-meta",
        content: "Original comment",
        createdAt: now,
        updatedAt: now,
      });
      backend.insertChatMessage({
        sessionId: "crash-chat",
        role: "user",
        content: "Original chat",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });
      const legacyChatPath = path.join(tmpDir, "_chat", "crash-chat.yaml");
      const canonicalChatPath = path.join(tmpDir, "_chat", metadataFilename("crash-chat"));
      const legacyMetaPath = path.join(tmpDir, "_task_meta", "crash-meta.yaml");
      const canonicalMetaPath = path.join(tmpDir, "_task_meta", metadataFilename("crash-meta"));
      fs.renameSync(canonicalChatPath, legacyChatPath);
      fs.renameSync(canonicalMetaPath, legacyMetaPath);

      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.resolve("tests/storage/fixtures/markdown-crash-writer.ts"),
          tmpDir,
          "metadata",
        ],
        { env: process.env, encoding: "utf-8" },
      );
      expect(child.status, child.stderr).toBe(86);

      const recovered = new MarkdownBackend(tmpDir);
      recovered.initialize();
      expect(recovered.listChatMessages("crash-chat")[0].content).toBe("Original chat");
      expect(recovered.listTaskComments("crash-meta")[0].content).toBe("Original comment");
      expect(fs.existsSync(legacyChatPath)).toBe(true);
      expect(fs.existsSync(legacyMetaPath)).toBe(true);
      expect(fs.existsSync(canonicalChatPath)).toBe(false);
      expect(fs.existsSync(canonicalMetaPath)).toBe(false);
    });

    it("rolls a legacy-path migration back with the surrounding transaction", () => {
      backend.insertTask(makeTask({ id: "legacy-rollback", title: "Legacy rollback" }));
      const canonicalPath = path.join(
        tmpDir,
        "inbox",
        taskFilename("Legacy rollback", "legacy-rollback"),
      );
      const legacyPath = path.join(
        tmpDir,
        "inbox",
        legacyTaskFilename("Legacy rollback", "legacy-rollback"),
      );
      fs.renameSync(canonicalPath, legacyPath);

      const migrating = new MarkdownBackend(tmpDir);
      migrating.initialize();
      expect(() =>
        migrating.runInTransaction(() => {
          throw new Error("abort migration");
        }),
      ).toThrow("abort migration");

      expect(fs.existsSync(legacyPath)).toBe(true);
      expect(fs.existsSync(canonicalPath)).toBe(false);
      expect(migrating.getTask("legacy-rollback")).toHaveLength(1);
    });

    it("fails closed on unknown persisted task tags without changing frontmatter", () => {
      backend.insertTask(makeTask());
      const taskPath = path.join(tmpDir, "inbox", taskFilename("Buy groceries", "task-abc123"));
      const edited = fs
        .readFileSync(taskPath, "utf-8")
        .replace("status: pending", "status: pending\ntags:\n  - external-only");
      fs.writeFileSync(taskPath, edited);
      const before = fs.readFileSync(taskPath);

      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Unknown persisted tag name "external-only"/,
      );
      expect(() => backend.setAppSetting("must-not-write", "blocked")).toThrow(
        /Unknown persisted tag name "external-only"/,
      );
      expect(fs.readFileSync(taskPath)).toEqual(before);
      expect(fs.existsSync(path.join(tmpDir, "_settings.yaml"))).toBe(false);
    });

    it("reloads tasks after re-initialization", () => {
      backend.insertTag(makeTag());
      backend.insertTask(makeTask());
      backend.insertTaskTag("task-abc123", "tag-1");

      // Create a new backend on the same directory
      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.listTasks()).toHaveLength(1);
      expect(backend2.listTasks()[0].title).toBe("Buy groceries");
      expect(backend2.listTags()).toHaveLength(1);
      expect(backend2.getTaskTags("task-abc123")).toHaveLength(1);
    });

    it("rejects persisted missing parent and section references on re-initialization", () => {
      backend.insertProject(makeProject());
      backend.insertSection({ id: "section-1", name: "Next", projectId: "proj-1", sortOrder: 0 });
      backend.insertTask(makeTask({ id: "child", title: "Child", projectId: "proj-1" }));

      const projectDir = path.join(tmpDir, "projects", projectDirectoryName("Work", "proj-1"));
      const projectTaskPath = path.join(
        projectDir,
        fs.readdirSync(projectDir).find((file) => file.endsWith(".md"))!,
      );
      const original = fs.readFileSync(projectTaskPath, "utf-8");
      fs.writeFileSync(
        projectTaskPath,
        original
          .replace("parentId: null", "parentId: missing-parent")
          .replace("sectionId: null", "sectionId: section-1"),
        "utf-8",
      );

      const missingParentBackend = new MarkdownBackend(tmpDir);
      expect(() => missingParentBackend.initialize()).toThrow(
        /Parent task "missing-parent" not found for task "child"/,
      );

      fs.writeFileSync(
        projectTaskPath,
        original.replace("sectionId: null", "sectionId: missing-section"),
        "utf-8",
      );
      const missingSectionBackend = new MarkdownBackend(tmpDir);
      expect(() => missingSectionBackend.initialize()).toThrow(
        /Section "missing-section" not found for task "child"/,
      );
    });

    it("rejects persisted duplicate and dangling task relations on re-initialization", () => {
      backend.insertTask(makeTask({ id: "source", title: "Source" }));
      backend.insertTask(makeTask({ id: "target", title: "Target" }));
      backend.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" });

      const relationPath = path.join(tmpDir, "_task_relations.yaml");
      const validRelation = "- taskId: source\n  relatedTaskId: target\n  type: blocks\n";
      fs.writeFileSync(relationPath, `${validRelation}${validRelation}`, "utf-8");

      const duplicateBackend = new MarkdownBackend(tmpDir);
      expect(() => duplicateBackend.initialize()).toThrow(
        /Task relation "source" -> "target" already exists/,
      );

      fs.writeFileSync(
        relationPath,
        "- taskId: source\n  relatedTaskId: missing-target\n  type: blocks\n",
        "utf-8",
      );
      const danglingBackend = new MarkdownBackend(tmpDir);
      expect(() => danglingBackend.initialize()).toThrow(
        /Related task "missing-target" not found for relation/,
      );
    });

    it("rejects an oversized receipt aggregate before any full-file read", () => {
      const receiptPath = path.join(tmpDir, "_operation_receipts.json");
      fs.writeFileSync(receiptPath, "", "utf8");
      fs.truncateSync(receiptPath, MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES + 1);
      const readFile = vi.spyOn(fs, "readFileSync");
      try {
        expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
          /operation_receipts.*exceeds/i,
        );
        expect(readFile).not.toHaveBeenCalled();
      } finally {
        readFile.mockRestore();
      }
    });

    it("rejects persisted duplicate operation receipt identities on re-initialization", () => {
      const resultJson = JSON.stringify({ version: 1, hasValue: false });
      backend.insertOperationReceipt({
        operation: "tasks.update",
        identity: "junban-1.1.123456789012345678901",
        identityVersion: 1,
        issuedAt: 1,
        fingerprint: "a".repeat(64),
        state: "committed",
        resultJson,
        resultBytes: new TextEncoder().encode(resultJson).byteLength,
        reservedResultBytes: 0,
        createdAt: now,
        updatedAt: now,
      });
      const receiptPath = path.join(tmpDir, "_operation_receipts.json");
      const document = JSON.parse(fs.readFileSync(receiptPath, "utf-8"));
      document.receipts.push({ ...document.receipts[0] });
      fs.writeFileSync(receiptPath, JSON.stringify(document), "utf-8");

      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Operation receipt .* is duplicated/,
      );
    });

    it("normalizes legacy reservations and rejects weakened current pending claims", () => {
      const receiptPath = path.join(tmpDir, "_operation_receipts.json");
      const receiptNow = new Date().toISOString();
      const pending = {
        operation: "tasks.update",
        identity: "junban-1.1.123456789012345678901",
        identityVersion: 1,
        issuedAt: 1,
        fingerprint: "a".repeat(64),
        state: "pending",
        resultJson: null,
        resultBytes: 0,
        createdAt: receiptNow,
        updatedAt: receiptNow,
      };
      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          version: 1,
          prunedThroughIssuedAt: 0,
          updatedAt: receiptNow,
          receipts: [pending],
        }),
        "utf8",
      );

      const legacy = new MarkdownBackend(tmpDir);
      legacy.initialize();
      expect(legacy.getOperationReceipt(pending.operation, pending.identity)).toMatchObject({
        reservedResultBytes: 32 * 1024 * 1024,
      });
      legacy.updateOperationReceipt(pending.operation, pending.identity, { updatedAt: receiptNow });
      const weakened = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
      expect(weakened.version).toBe(3);
      weakened.receipts[0].reservedResultBytes = 0;
      fs.writeFileSync(receiptPath, JSON.stringify(weakened), "utf8");

      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/reservation is invalid/i);

      const retryable = {
        ...pending,
        identity: "junban-1.2.123456789012345678902",
        issuedAt: 2,
        state: "retryable",
        reservedResultBytes: 32 * 1024 * 1024,
      };
      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          version: 2,
          prunedThroughIssuedAt: 0,
          updatedAt: receiptNow,
          receipts: [retryable],
        }),
        "utf8",
      );
      const upgradedRetry = new MarkdownBackend(tmpDir);
      upgradedRetry.initialize();
      expect(
        upgradedRetry.getOperationReceipt(retryable.operation, retryable.identity),
      ).toMatchObject({
        state: "retryable",
        reservedResultBytes: 0,
      });
    });

    it("rejects persisted duplicate metadata rows on re-initialization", () => {
      fs.writeFileSync(
        path.join(tmpDir, "_tags.yaml"),
        "- id: tag-1\n  name: urgent\n  color: '#ef4444'\n- id: tag-1\n  name: later\n  color: '#3b82f6'\n",
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/Tag "tag-1" already exists/);

      fs.writeFileSync(
        path.join(tmpDir, "_tags.yaml"),
        "- id: tag-1\n  name: urgent\n  color: '#ef4444'\n- id: tag-2\n  name: urgent\n  color: '#3b82f6'\n",
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Tag name "urgent" already exists/,
      );

      fs.writeFileSync(path.join(tmpDir, "_tags.yaml"), "[]", "utf-8");
      fs.writeFileSync(
        path.join(tmpDir, "_templates.yaml"),
        `- id: template-1\n  name: Template\n  title: One\n  description: null\n  priority: null\n  tags: null\n  projectId: null\n  recurrence: null\n  sortOrder: 0\n  createdAt: ${now}\n  updatedAt: ${now}\n- id: template-1\n  name: Other\n  title: Two\n  description: null\n  priority: null\n  tags: null\n  projectId: null\n  recurrence: null\n  sortOrder: 1\n  createdAt: ${now}\n  updatedAt: ${now}\n`,
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Template "template-1" already exists/,
      );
    });

    it("rejects persisted duplicate and mismatched task metadata rows", () => {
      backend.insertTask(makeTask({ id: "task-with-meta", title: "Task with metadata" }));
      const metaDir = path.join(tmpDir, "_task_meta");
      fs.mkdirSync(metaDir, { recursive: true });
      const metaPath = path.join(metaDir, "task-with-meta.yaml");
      fs.writeFileSync(
        metaPath,
        `comments:\n  - id: comment-1\n    taskId: task-with-meta\n    content: One\n    createdAt: ${now}\n    updatedAt: ${now}\n  - id: comment-1\n    taskId: task-with-meta\n    content: Two\n    createdAt: ${now}\n    updatedAt: ${now}\n`,
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Task comment "comment-1" already exists/,
      );

      fs.writeFileSync(
        metaPath,
        `comments:\n  - id: comment-2\n    taskId: other-task\n    content: Wrong task\n    createdAt: ${now}\n    updatedAt: ${now}\nactivities:\n  - id: activity-1\n    taskId: task-with-meta\n    action: update\n    field: title\n    oldValue: null\n    newValue: New\n    createdAt: ${now}\n`,
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Comment "comment-2" taskId does not match metadata task "task-with-meta"/,
      );

      fs.writeFileSync(
        metaPath,
        `activities:\n  - id: activity-1\n    taskId: task-with-meta\n    action: update\n    field: title\n    oldValue: null\n    newValue: New\n    createdAt: ${now}\n  - id: activity-1\n    taskId: task-with-meta\n    action: update\n    field: status\n    oldValue: null\n    newValue: pending\n    createdAt: ${now}\n`,
        "utf-8",
      );
      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
        /Task activity "activity-1" already exists/,
      );
    });

    it("reloads projects after re-initialization", () => {
      backend.insertProject(makeProject());

      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.listProjects()).toHaveLength(1);
    });

    it("reloads settings after re-initialization", () => {
      backend.setAppSetting("theme", "dark");

      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.getAppSetting("theme")?.value).toBe("dark");
    });

    it("reloads plugin settings after re-initialization", () => {
      backend.savePluginSettings("pomodoro", '{"work":25}');

      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.loadPluginSettings("pomodoro")?.settings).toBe('{"work":25}');
    });

    it("reloads plugin permissions after re-initialization", () => {
      backend.setPluginPermissions("p1", ["task:read"]);

      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.getPluginPermissions("p1")).toEqual(["task:read"]);
    });

    it("reloads chat messages after re-initialization", () => {
      backend.insertChatMessage({
        sessionId: "s1",
        role: "user",
        content: "Hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });

      const backend2 = new MarkdownBackend(tmpDir);
      backend2.initialize();

      expect(backend2.listChatMessages("s1")).toHaveLength(1);
      expect(backend2.listChatMessages("s1")[0].content).toBe("Hello");
    });
  });

  describe("recognized-file generation cache", () => {
    it("parses only changed task files while detecting external edits and deletes", () => {
      const refreshes: Array<{
        parsedFiles: number;
        hashedFiles: number;
        deletedFiles: number;
        recognizedFiles: number;
      }> = [];
      const cachedPath = path.join(tmpDir, "generation-cache");
      const cached = new MarkdownBackend(cachedPath, true, {
        onRefreshMetrics: (metrics) => refreshes.push(metrics),
      });
      cached.initialize();
      cached.runInTransaction(() => {
        for (let index = 0; index < 20; index += 1) {
          cached.insertTask(
            makeTask({ id: `cached-${index}-shared`, title: `Cached task ${index}` }),
          );
        }
      });
      // Prime the cache with the newly committed generation.
      cached.runInTransaction(() => undefined);

      refreshes.length = 0;
      cached.updateTask("cached-0-shared", { priority: 1 });
      expect(refreshes.at(-1)).toMatchObject({ parsedFiles: 0, hashedFiles: 0 });

      const externallyEditedPath = path.join(
        cachedPath,
        "inbox",
        taskFilename("Cached task 1", "cached-1-shared"),
      );
      fs.writeFileSync(
        externallyEditedPath,
        fs.readFileSync(externallyEditedPath, "utf-8").replace("priority: null", "priority: 2"),
      );

      refreshes.length = 0;
      cached.updateTask("cached-0-shared", { priority: 3 });
      expect(refreshes.at(-1)).toMatchObject({ parsedFiles: 2, hashedFiles: 2 });
      expect(cached.getTask("cached-1-shared")[0].priority).toBe(2);

      fs.unlinkSync(externallyEditedPath);
      refreshes.length = 0;
      cached.updateTask("cached-0-shared", { priority: 2 });
      expect(refreshes.at(-1)).toMatchObject({ parsedFiles: 1, deletedFiles: 1 });
      expect(cached.getTask("cached-1-shared")).toEqual([]);
      expect(refreshes.at(-1)!.recognizedFiles).toBe(19);
    });
  });

  describe("Markdown transaction rollback", () => {
    describe.each([
      { label: "private", privateFiles: true },
      { label: "shared", privateFiles: false },
    ])("$label per-vault write coordination", ({ privateFiles }) => {
      it.skipIf(process.platform === "win32" && !privateFiles)(
        "coordinates two backends across transactions and ordinary task/tag/settings writes",
        () => {
          const vaultPath = path.join(
            tmpDir,
            privateFiles ? "private-coordinated-vault" : "shared-coordinated-vault",
          );
          const first = new MarkdownBackend(vaultPath, privateFiles);
          const second = new MarkdownBackend(vaultPath, privateFiles);
          first.initialize();
          second.initialize();

          const originalRename = fs.renameSync;
          let overlapChecks = 0;
          const overlapTransaction = vi.fn(() => {
            second.insertTask(makeTask({ id: "overlap-transaction", title: "Must not run" }));
          });
          const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
            if (
              overlapChecks === 0 &&
              String(newPath).startsWith(vaultPath) &&
              String(newPath).endsWith(".md")
            ) {
              overlapChecks += 1;
              expect(() =>
                second.insertTask(makeTask({ id: "overlap-task", title: "Must not commit" })),
              ).toThrow(/already locked/i);
              expect(() => second.insertTag(makeTag({ id: "overlap-tag" }))).toThrow(
                /already locked/i,
              );
              expect(() => second.setAppSetting("overlap-setting", "must-not-commit")).toThrow(
                /already locked/i,
              );
              expect(() => second.runInTransaction(overlapTransaction)).toThrow(/already locked/i);
            }
            return originalRename(oldPath, newPath);
          });

          first.insertTask(makeTask({ id: "ordinary-holder", title: "Ordinary holder" }));
          renameSpy.mockRestore();
          expect(overlapChecks).toBe(1);
          expect(overlapTransaction).not.toHaveBeenCalled();

          expect(() =>
            first.runInTransaction(() => {
              first.runInTransaction(() => {
                first.insertTask(makeTask({ id: "rolled-back", title: "Rolled back" }));
                first.setAppSetting("rolled-back", "discard");
              });
              throw new Error("roll back first backend");
            }),
          ).toThrow(/roll back first backend/);

          // These stale ordinary writes run only after rollback releases the
          // vault lock, refresh from disk, and must preserve the first commit.
          second.insertTask(makeTask({ id: "later-task", title: "Committed later" }));
          second.insertTag(makeTag({ id: "later-tag", name: "later" }));
          second.setAppSetting("later-setting", "committed");

          const reloaded = new MarkdownBackend(vaultPath, privateFiles);
          reloaded.initialize();
          expect(reloaded.getTask("ordinary-holder")).toHaveLength(1);
          expect(reloaded.getTask("rolled-back")).toHaveLength(0);
          expect(reloaded.getTask("overlap-task")).toHaveLength(0);
          expect(reloaded.getTask("overlap-transaction")).toHaveLength(0);
          expect(reloaded.getTask("later-task")).toHaveLength(1);
          expect(reloaded.listTags()).toEqual([expect.objectContaining({ id: "later-tag" })]);
          expect(reloaded.getAppSetting("overlap-setting")).toBeUndefined();
          expect(reloaded.getAppSetting("rolled-back")).toBeUndefined();
          expect(reloaded.getAppSetting("later-setting")?.value).toBe("committed");
        },
      );

      it.skipIf(process.platform === "win32" && !privateFiles)(
        "refreshes stale indexes before each ordinary mutation",
        () => {
          const vaultPath = path.join(
            tmpDir,
            privateFiles ? "private-refresh-vault" : "shared-refresh-vault",
          );
          const first = new MarkdownBackend(vaultPath, privateFiles);
          const stale = new MarkdownBackend(vaultPath, privateFiles);
          first.initialize();
          stale.initialize();

          first.insertTask(makeTask({ id: "first-task", title: "First" }));
          stale.insertTask(makeTask({ id: "second-task", title: "Second" }));
          first.insertTag(makeTag({ id: "first-tag", name: "first" }));
          stale.insertTag(makeTag({ id: "second-tag", name: "second" }));
          first.setAppSetting("first-setting", "first");
          stale.setAppSetting("second-setting", "second");

          const reloaded = new MarkdownBackend(vaultPath, privateFiles);
          reloaded.initialize();
          expect(
            reloaded
              .listTasks()
              .map((task) => task.id)
              .sort(),
          ).toEqual(["first-task", "second-task"]);
          expect(
            reloaded
              .listTags()
              .map((tag) => tag.id)
              .sort(),
          ).toEqual(["first-tag", "second-tag"]);
          expect(reloaded.getAppSetting("first-setting")?.value).toBe("first");
          expect(reloaded.getAppSetting("second-setting")?.value).toBe("second");
        },
      );
    });

    it("refreshes stale task, project, and metadata indexes before a transaction callback", () => {
      backend.insertProject(makeProject());
      backend.insertTask(makeTask({ projectId: "proj-1" }));
      backend.setAppSetting("first-setting", "committed-first");

      const stale = new MarkdownBackend(tmpDir);
      stale.initialize();

      backend.runInTransaction(() => {
        backend.updateProject("proj-1", { name: "Renamed project" });
        backend.updateTask("task-abc123", { title: "Renamed task" });
        backend.setAppSetting("newer-setting", "preserve-me");
      });

      stale.runInTransaction(() => {
        stale.updateProject("proj-1", { archived: true });
        stale.updateTask("task-abc123", { priority: 3 });
        stale.setAppSetting("stale-setting", "committed-second");
      });

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.getProject("proj-1")[0]).toMatchObject({
        name: "Renamed project",
        archived: true,
      });
      expect(reloaded.getTask("task-abc123")[0]).toMatchObject({
        title: "Renamed task",
        priority: 3,
      });
      expect(reloaded.getAppSetting("first-setting")?.value).toBe("committed-first");
      expect(reloaded.getAppSetting("newer-setting")?.value).toBe("preserve-me");
      expect(reloaded.getAppSetting("stale-setting")?.value).toBe("committed-second");
      expect(
        fs
          .readdirSync(
            path.join(tmpDir, "projects", projectDirectoryName("Renamed project", "proj-1")),
          )
          .filter((name) => name.endsWith(".md")),
      ).toEqual([taskFilename("Renamed task", "task-abc123")]);
    });

    it("checks current task and recurrence identities before stale inserts and updates", () => {
      backend.insertTask(makeTask({ id: "source", title: "Source" }));
      backend.insertTask(makeTask({ id: "candidate", title: "Candidate" }));
      const stale = new MarkdownBackend(tmpDir);
      stale.initialize();

      backend.runInTransaction(() => {
        backend.insertTask(
          makeTask({ id: "generated", title: "Generated", recurrenceSourceId: "source" }),
        );
      });

      expect(() =>
        stale.runInTransaction(() => {
          stale.insertTask(makeTask({ id: "generated", title: "Duplicate ID" }));
        }),
      ).toThrow(/Task "generated" already exists/);
      expect(() =>
        stale.runInTransaction(() => {
          stale.insertTask(
            makeTask({
              id: "other-generated",
              title: "Duplicate source",
              recurrenceSourceId: "source",
            }),
          );
        }),
      ).toThrow(/Recurring occurrence for task "source" already exists/);
      expect(() =>
        stale.runInTransaction(() => {
          stale.updateTask("candidate", { recurrenceSourceId: "source" });
        }),
      ).toThrow(/Recurring occurrence for task "source" already exists/);

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(
        reloaded
          .listTasks()
          .map((task) => task.id)
          .sort(),
      ).toEqual(["candidate", "generated", "source"]);
      expect(reloaded.getTaskByRecurrenceSourceId("source")).toEqual([
        expect.objectContaining({ id: "generated" }),
      ]);
    });

    it("Windows storage durability commits and rolls back changed Markdown files", () => {
      backend.insertTask(makeTask({ id: "existing", title: "Existing" }));

      expect(() =>
        backend.runInTransaction(() => {
          backend.updateTask("existing", { priority: 3 });
          backend.insertTask(makeTask({ id: "transient", title: "Transient" }));
          throw new Error("boom");
        }),
      ).toThrow(/boom/);

      expect(backend.getTask("existing")).toEqual([expect.objectContaining({ priority: null })]);
      expect(backend.getTask("transient")).toHaveLength(0);
      expect(fs.existsSync(tmpDir)).toBe(true);
      expect(
        fs.readdirSync(path.join(tmpDir, "inbox")).filter((f) => f.endsWith(".md")),
      ).toHaveLength(1);

      const reloaded = new MarkdownBackend(tmpDir);
      reloaded.initialize();
      expect(reloaded.getTask("existing")).toEqual([expect.objectContaining({ priority: null })]);
      expect(reloaded.getTask("transient")).toHaveLength(0);
    });

    it.each(["create", "update", "delete", "rename", "metadata"] as const)(
      "rolls back a failed %s file operation from only its touched paths",
      (operation) => {
        if (operation !== "create" && operation !== "metadata") {
          backend.insertTask(makeTask({ id: "failure-target", title: "Failure target" }));
        }
        if (operation === "metadata") backend.setAppSetting("failure-key", "original");

        expect(() =>
          backend.runInTransaction(() => {
            switch (operation) {
              case "create":
                backend.insertTask(makeTask({ id: "failure-created", title: "Created" }));
                break;
              case "update":
                backend.updateTask("failure-target", { priority: 3 });
                break;
              case "delete":
                backend.deleteTask("failure-target");
                break;
              case "rename":
                backend.updateTask("failure-target", { title: "Failure renamed" });
                break;
              case "metadata":
                backend.setAppSetting("failure-key", "partial");
                break;
            }
            throw new Error(`injected ${operation} failure`);
          }),
        ).toThrow(`injected ${operation} failure`);

        expect(backend.getTask("failure-created")).toHaveLength(0);
        if (operation !== "create" && operation !== "metadata") {
          expect(backend.getTask("failure-target")[0]).toMatchObject({
            title: "Failure target",
            priority: null,
          });
          expect(
            fs.readdirSync(path.join(tmpDir, "inbox")).filter((name) => name.endsWith(".md")),
          ).toEqual([taskFilename("Failure target", "failure-target")]);
        }
        if (operation === "metadata") {
          expect(backend.getAppSetting("failure-key")?.value).toBe("original");
        }
      },
    );

    it.each(crashOperations)(
      "recovers a crashed %s file operation from its durable journal",
      (operation) => {
        if (["update", "delete", "rename"].includes(operation)) {
          backend.insertTask(makeTask({ id: "crash-target", title: "Crash target" }));
        }
        if (operation === "metadata") backend.setAppSetting("crash-key", "original");
        if (operation === "rmdir") {
          backend.insertProject(makeProject({ id: "crash-project", name: "Crash project" }));
        }
        if (operation === "symlink") {
          fs.symlinkSync("inbox", path.join(tmpDir, "crash-symlink"), "dir");
        }

        const child = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            path.resolve("tests/storage/fixtures/markdown-crash-writer.ts"),
            tmpDir,
            operation,
          ],
          { env: process.env, encoding: "utf-8" },
        );
        expect(child.status, child.stderr).toBe(86);

        const recovered = new MarkdownBackend(tmpDir);
        recovered.initialize();
        expect(recovered.getTask("crash-created")).toHaveLength(0);
        if (["update", "delete", "rename"].includes(operation)) {
          expect(recovered.getTask("crash-target")[0]).toMatchObject({
            title: "Crash target",
            priority: null,
          });
          expect(
            fs.readdirSync(path.join(tmpDir, "inbox")).filter((name) => name.endsWith(".md")),
          ).toEqual([taskFilename("Crash target", "crash-target")]);
        }
        if (operation === "metadata") {
          expect(recovered.getAppSetting("crash-key")?.value).toBe("original");
        }
        if (operation === "rmdir") {
          expect(recovered.getProject("crash-project")).toHaveLength(1);
        }
        if (operation === "symlink") {
          const linkPath = path.join(tmpDir, "crash-symlink");
          expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
          expect(fs.readlinkSync(linkPath)).toBe("inbox");
        }
        expect(fs.existsSync(path.join(recoveryVaultPath(tmpDir), "write.lock"))).toBe(false);
        expect(transactionArtifacts(tmpDir)).toEqual([]);
      },
    );

    it("fails closed on a corrupted authenticated journal payload", () => {
      backend.insertTask(makeTask({ id: "crash-target", title: "Crash target" }));
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.resolve("tests/storage/fixtures/markdown-crash-writer.ts"),
          tmpDir,
          "update",
        ],
        { env: process.env, encoding: "utf-8" },
      );
      expect(child.status, child.stderr).toBe(86);

      const vaultState = recoveryVaultPath(tmpDir);
      const transactionName = fs
        .readdirSync(vaultState)
        .find((name) => name.startsWith("transaction-"))!;
      const entriesPath = path.join(vaultState, transactionName, "entries");
      const payloadName = fs.readdirSync(entriesPath).find((name) => name.endsWith(".bin"))!;
      fs.writeFileSync(path.join(entriesPath, payloadName), "tampered journal payload");

      expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/corrupted.*payload/i);
      expect(fs.existsSync(path.join(vaultState, transactionName))).toBe(true);
      const liveTaskPath = path.join(
        tmpDir,
        "inbox",
        fs.readdirSync(path.join(tmpDir, "inbox")).find((name) => name.endsWith(".md"))!,
      );
      expect(fs.readFileSync(liveTaskPath, "utf-8")).toContain("priority: 3");
    });

    it.skipIf(process.platform === "win32")(
      "fsyncs mutated vault and recovery-state parents before releasing authority",
      () => {
        const syncedDirectories = new Set<string>();
        const originalFsync = fs.fsyncSync;
        const fsyncSpy = vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
          const stats = fs.fstatSync(descriptor);
          if (stats.isDirectory()) syncedDirectories.add(`${stats.dev}:${stats.ino}`);
          return originalFsync(descriptor);
        });

        backend.insertTask(makeTask({ id: "fsync-target", title: "Fsync target" }));
        fsyncSpy.mockRestore();
        const identity = (directoryPath: string): string => {
          const stats = fs.statSync(directoryPath);
          return `${stats.dev}:${stats.ino}`;
        };
        expect(syncedDirectories).toContain(identity(path.join(tmpDir, "inbox")));
        expect(syncedDirectories).toContain(identity(recoveryVaultPath(tmpDir)));
      },
    );

    it("keeps journal bytes and entries bounded and excludes attachments and .git", () => {
      const metrics: Array<{ entries: number; payloadBytes: number; stateBytes: number }> = [];
      const measuredPath = path.join(tmpDir, "bounded-journal");
      const measured = new MarkdownBackend(measuredPath, true, {
        onTransactionMetrics: (sample) => metrics.push(sample),
      });
      measured.initialize();
      measured.insertTask(makeTask({ id: "measured", title: "Measured" }));
      fs.mkdirSync(path.join(measuredPath, "attachments"));
      fs.writeFileSync(path.join(measuredPath, "attachments", "large.bin"), Buffer.alloc(128_000));
      fs.mkdirSync(path.join(measuredPath, ".git", "objects"), { recursive: true });
      fs.writeFileSync(
        path.join(measuredPath, ".git", "objects", "large.bin"),
        Buffer.alloc(128_000),
      );

      metrics.length = 0;
      measured.updateTask("measured", { priority: 2 });

      expect(metrics).toHaveLength(1);
      expect(metrics[0]).toMatchObject({ entries: 4 });
      expect(metrics[0].payloadBytes).toBeLessThan(1_000);
      expect(metrics[0].stateBytes).toBeLessThan(4_000);
      expect(fs.statSync(path.join(measuredPath, "attachments", "large.bin")).size).toBe(128_000);
      expect(fs.statSync(path.join(measuredPath, ".git", "objects", "large.bin")).size).toBe(
        128_000,
      );
    });

    it("deletes project metadata without journaling or deleting unrelated project files", () => {
      const metrics: Array<{ entries: number; payloadBytes: number; stateBytes: number }> = [];
      const measuredPath = path.join(tmpDir, "project-attachments");
      const measured = new MarkdownBackend(measuredPath, true, {
        onTransactionMetrics: (sample) => metrics.push(sample),
      });
      measured.initialize();
      measured.insertProject(makeProject());
      measured.insertTask(makeTask({ projectId: "proj-1" }));
      const projectPath = path.join(
        measuredPath,
        "projects",
        projectDirectoryName("Work", "proj-1"),
      );
      fs.mkdirSync(path.join(projectPath, ".git", "objects"), { recursive: true });
      fs.writeFileSync(path.join(projectPath, "attachment.bin"), Buffer.alloc(128_000, 1));
      fs.writeFileSync(path.join(projectPath, ".git", "objects", "keep"), Buffer.alloc(128_000, 2));

      metrics.length = 0;
      measured.deleteProject("proj-1");

      expect(fs.statSync(path.join(projectPath, "attachment.bin")).size).toBe(128_000);
      expect(fs.statSync(path.join(projectPath, ".git", "objects", "keep")).size).toBe(128_000);
      expect(fs.existsSync(path.join(projectPath, "_project.yaml"))).toBe(false);
      expect(metrics).toHaveLength(1);
      expect(metrics[0].payloadBytes).toBeLessThan(10_000);
      expect(metrics[0].stateBytes).toBeLessThan(20_000);
    });

    it("poisons the backend after rollback failure and recovers safely after restart", () => {
      backend.insertTask(makeTask({ id: "committed", title: "Committed before failure" }));
      const originalRead = fs.readFileSync;
      const readSpy = vi.spyOn(fs, "readFileSync").mockImplementation((target, options) => {
        if (String(target).includes("markdown-recovery") && String(target).endsWith(".bin")) {
          throw new Error("injected journal replay failure");
        }
        return originalRead(target, options as never);
      });

      let transactionFailure: unknown;
      try {
        backend.runInTransaction(() => {
          backend.updateTask("committed", { priority: 3 });
          throw new Error("original operation failure");
        });
      } catch (error) {
        transactionFailure = error;
      }

      expect(transactionFailure).toBeInstanceOf(StorageError);
      expect((transactionFailure as Error).message).toMatch(/backend is poisoned/i);
      const aggregate = (transactionFailure as Error & { cause?: unknown }).cause;
      expect(aggregate).toBeInstanceOf(AggregateError);
      expect((aggregate as AggregateError).errors).toEqual([
        expect.objectContaining({ message: "original operation failure" }),
        expect.objectContaining({ message: "injected journal replay failure" }),
      ]);

      expect(() => backend.listTasks()).toThrow(/backend is poisoned/i);
      expect(() =>
        backend.insertTask(makeTask({ id: "later", title: "Must not be acknowledged" })),
      ).toThrow(/backend is poisoned/i);
      expect(
        fs
          .readdirSync(path.join(tmpDir, "inbox"))
          .some((name) => name.includes("must-not-be-acknowledged")),
      ).toBe(false);

      readSpy.mockRestore();
      const restarted = new MarkdownBackend(tmpDir);
      restarted.initialize();
      expect(restarted.getTask("committed")).toHaveLength(1);
      expect(restarted.getTask("transient")).toHaveLength(0);
      expect(restarted.getTask("later")).toHaveLength(0);
    });

    it.skipIf(process.platform === "win32")(
      "preserves exact relative symlink targets through rollback copies",
      () => {
        const linkPath = path.join(tmpDir, "portable-inbox-link");
        fs.symlinkSync("inbox", linkPath, "dir");

        expect(() =>
          backend.runInTransaction(() => {
            backend.insertTask(makeTask({ id: "transient-link", title: "Transient link task" }));
            throw new Error("roll back with link");
          }),
        ).toThrow(/roll back with link/);

        expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
        expect(fs.readlinkSync(linkPath)).toBe("inbox");
        expect(backend.getTask("transient-link")).toHaveLength(0);
      },
    );

    it("does not trust or delete planted legacy sibling artifacts", () => {
      backend.insertTask(makeTask({ id: "live", title: "Live committed task" }));
      const parent = path.dirname(tmpDir);
      const suffix = "attacker-controlled";
      const rollbackPath = path.join(parent, `${path.basename(tmpDir)}.rollback-${suffix}`);
      const markerPath = path.join(parent, `${path.basename(tmpDir)}.transaction-${suffix}`);
      fs.mkdirSync(rollbackPath, { recursive: true });
      fs.writeFileSync(path.join(rollbackPath, "attacker.txt"), "planted");
      fs.writeFileSync(markerPath, JSON.stringify({ hadBasePath: true }), "utf-8");
      if (process.platform !== "win32") {
        fs.chmodSync(rollbackPath, 0o777);
        fs.chmodSync(markerPath, 0o666);
      }

      try {
        const recovered = new MarkdownBackend(tmpDir);
        recovered.initialize();

        expect(recovered.getTask("live")).toHaveLength(1);
        expect(fs.readFileSync(path.join(rollbackPath, "attacker.txt"), "utf-8")).toBe("planted");
        expect(fs.existsSync(markerPath)).toBe(true);
      } finally {
        fs.rmSync(rollbackPath, { recursive: true, force: true });
        fs.rmSync(markerPath, { force: true });
      }
    });

    it.skipIf(process.platform === "win32")(
      "ignores planted sibling symlinks without touching their targets",
      () => {
        backend.insertTask(makeTask({ id: "live", title: "Live committed task" }));
        const parent = path.dirname(tmpDir);
        const targetPath = path.join(parent, `${path.basename(tmpDir)}-external-recovery`);
        const plantedPath = path.join(parent, `${path.basename(tmpDir)}.restore-attacker`);
        fs.mkdirSync(targetPath);
        fs.writeFileSync(path.join(targetPath, "keep.txt"), "external");
        fs.symlinkSync(targetPath, plantedPath, "dir");

        try {
          const recovered = new MarkdownBackend(tmpDir);
          recovered.initialize();

          expect(recovered.getTask("live")).toHaveLength(1);
          expect(fs.readFileSync(path.join(targetPath, "keep.txt"), "utf-8")).toBe("external");
          expect(fs.lstatSync(plantedPath).isSymbolicLink()).toBe(true);
        } finally {
          fs.rmSync(plantedPath, { force: true });
          fs.rmSync(targetPath, { recursive: true, force: true });
        }
      },
    );

    it("recovers a normal crash from private authenticated transaction state", () => {
      backend.insertTask(makeTask({ id: "before-crash", title: "Before crash" }));
      const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
      fs.cpSync(tmpDir, snapshotPath, { recursive: true });
      const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
      backend.insertTask(makeTask({ id: "partial", title: "Partial write" }));

      try {
        const recovered = new MarkdownBackend(tmpDir);
        recovered.initialize();

        expect(recovered.getTask("before-crash")).toHaveLength(1);
        expect(recovered.getTask("partial")).toHaveLength(0);
        expect(fs.existsSync(recovery.transactionPath)).toBe(false);
        expect(fs.existsSync(recovery.restorePath)).toBe(false);
        expect(fs.existsSync(recovery.failedPath)).toBe(false);
      } finally {
        fs.rmSync(snapshotPath, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform === "win32")(
      "fails closed on non-private authenticated recovery state and preserves live data",
      () => {
        backend.insertTask(makeTask({ id: "live", title: "Live committed task" }));
        const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
        fs.cpSync(tmpDir, snapshotPath, { recursive: true });
        const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
        fs.chmodSync(recovery.transactionPath, 0o755);

        try {
          expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/non-private/i);
          expect(fs.existsSync(tmpDir)).toBe(true);
          expect(fs.readFileSync(recovery.markerPath, "utf-8")).toContain(recoveryTransactionId);
          const live = new MarkdownBackend(tmpDir);
          fs.chmodSync(recovery.transactionPath, 0o700);
          fs.rmSync(recovery.transactionPath, { recursive: true, force: true });
          live.initialize();
          expect(live.getTask("live")).toHaveLength(1);
        } finally {
          fs.rmSync(snapshotPath, { recursive: true, force: true });
        }
      },
    );

    it.skipIf(
      process.platform === "win32" ||
        typeof process.geteuid !== "function" ||
        process.geteuid() !== 0,
    )("rejects recovery state owned by another effective user", () => {
      backend.insertTask(makeTask({ id: "live", title: "Live committed task" }));
      const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
      fs.cpSync(tmpDir, snapshotPath, { recursive: true });
      const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
      fs.chownSync(recovery.transactionPath, 1, 1);

      try {
        expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/effective user/i);
        expect(fs.existsSync(tmpDir)).toBe(true);
      } finally {
        fs.chownSync(recovery.transactionPath, process.geteuid!(), process.getegid!());
        fs.rmSync(snapshotPath, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform === "win32")(
      "rejects a symlinked authenticated marker without moving the live vault",
      () => {
        backend.insertTask(makeTask({ id: "live", title: "Live committed task" }));
        const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
        fs.cpSync(tmpDir, snapshotPath, { recursive: true });
        const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
        const externalMarker = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-marker`);
        fs.renameSync(recovery.markerPath, externalMarker);
        fs.symlinkSync(externalMarker, recovery.markerPath);

        try {
          expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(/non-file.*marker/i);
          expect(fs.existsSync(tmpDir)).toBe(true);
          expect(fs.existsSync(externalMarker)).toBe(true);
        } finally {
          fs.rmSync(recovery.markerPath, { force: true });
          fs.rmSync(externalMarker, { force: true });
          fs.rmSync(snapshotPath, { recursive: true, force: true });
        }
      },
    );

    it("restores the original live path when rollback promotion fails", () => {
      backend.insertTask(makeTask({ id: "before-crash", title: "Before crash" }));
      const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
      fs.cpSync(tmpDir, snapshotPath, { recursive: true });
      const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
      backend.insertTask(makeTask({ id: "partial", title: "Partial write" }));
      const originalRename = fs.renameSync;
      const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
        if (oldPath === recovery.restorePath && newPath === path.resolve(tmpDir)) {
          throw new Error("injected promotion failure");
        }
        return originalRename(oldPath, newPath);
      });

      try {
        expect(() => new MarkdownBackend(tmpDir).initialize()).toThrow(
          /injected promotion failure/,
        );
        expect(fs.existsSync(tmpDir)).toBe(true);
        const liveTaskFiles = fs
          .readdirSync(path.join(tmpDir, "inbox"))
          .filter((name) => name.endsWith(".md"))
          .map((name) => fs.readFileSync(path.join(tmpDir, "inbox", name), "utf-8"));
        expect(liveTaskFiles.some((content) => content.includes("Partial write"))).toBe(true);
        expect(fs.existsSync(recovery.failedPath)).toBe(false);

        renameSpy.mockRestore();
        const recovered = new MarkdownBackend(tmpDir);
        recovered.initialize();
        expect(recovered.getTask("before-crash")).toHaveLength(1);
        expect(recovered.getTask("partial")).toHaveLength(0);
      } finally {
        fs.rmSync(snapshotPath, { recursive: true, force: true });
      }
    });

    it("does not automatically mutate a shared vault with interrupted recovery state", () => {
      backend.insertTask(makeTask({ id: "live", title: "Live shared task" }));
      const snapshotPath = path.join(path.dirname(tmpDir), `${path.basename(tmpDir)}-snapshot`);
      fs.cpSync(tmpDir, snapshotPath, { recursive: true });
      const recovery = plantAuthenticatedRecovery(tmpDir, snapshotPath);
      const noticePath = path.join(
        path.dirname(tmpDir),
        `.${path.basename(tmpDir)}.junban-shared-recovery-${recoveryTransactionId}.json`,
      );
      fs.writeFileSync(noticePath, "untrusted shared recovery notice");
      backend.insertTask(makeTask({ id: "partial", title: "Shared partial task" }));

      try {
        expect(() => new MarkdownBackend(tmpDir, false).initialize()).toThrow(/manual.*recovery/i);
        expect(fs.existsSync(tmpDir)).toBe(true);
        expect(fs.existsSync(recovery.transactionPath)).toBe(true);
        expect(fs.existsSync(noticePath)).toBe(true);
        expect(fs.existsSync(recovery.failedPath)).toBe(false);
        expect(fs.existsSync(recovery.restorePath)).toBe(false);
        const taskFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
        expect(taskFiles.filter((name) => name.endsWith(".md"))).toHaveLength(2);
      } finally {
        fs.rmSync(noticePath, { force: true });
        fs.rmSync(snapshotPath, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform === "win32")(
      "preserves shared POSIX metadata across full-ID project and task path changes",
      () => {
        const sharedPath = path.join(tmpDir, "shared-path-metadata-vault");
        const shared = new MarkdownBackend(sharedPath, false);
        shared.initialize();
        shared.insertProject(makeProject({ id: "shared-project", name: "Shared old" }));
        shared.insertTask(
          makeTask({
            id: "shared-task",
            title: "Shared task",
            projectId: "shared-project",
          }),
        );
        const oldProjectPath = path.join(
          sharedPath,
          "projects",
          projectDirectoryName("Shared old", "shared-project"),
        );
        const oldMetaPath = path.join(oldProjectPath, "_project.yaml");
        const oldTaskPath = path.join(oldProjectPath, taskFilename("Shared task", "shared-task"));
        fs.chmodSync(oldProjectPath, 0o2770);
        fs.chmodSync(oldMetaPath, 0o660);
        fs.chmodSync(oldTaskPath, 0o660);

        shared.updateProject("shared-project", { name: "Shared new" });
        const newProjectPath = path.join(
          sharedPath,
          "projects",
          projectDirectoryName("Shared new", "shared-project"),
        );
        expect(fs.statSync(newProjectPath).mode & 0o7777).toBe(0o2770);
        expect(fs.statSync(path.join(newProjectPath, "_project.yaml")).mode & 0o7777).toBe(0o660);
        expect(
          fs.statSync(path.join(newProjectPath, taskFilename("Shared task", "shared-task"))).mode &
            0o7777,
        ).toBe(0o660);
      },
    );

    it.skipIf(process.platform === "win32")(
      "preserves nested shared POSIX metadata and verbatim symlinks during rollback",
      () => {
        const sharedPath = path.join(tmpDir, "shared-mode-vault");
        const shared = new MarkdownBackend(sharedPath, false);
        shared.initialize();
        shared.insertTask(makeTask({ id: "shared-existing", title: "Existing shared task" }));

        const inboxPath = path.join(sharedPath, "inbox");
        const taskPath = path.join(
          inboxPath,
          fs.readdirSync(inboxPath).find((name) => name.endsWith(".md"))!,
        );
        const nestedPath = path.join(sharedPath, "nested-shared");
        const nestedFile = path.join(nestedPath, "group-data.txt");
        const linkPath = path.join(nestedPath, "portable-link");
        fs.mkdirSync(nestedPath, { mode: 0o750 });
        fs.writeFileSync(nestedFile, "shared", { mode: 0o640 });
        fs.symlinkSync("../inbox", linkPath, "dir");
        fs.chmodSync(sharedPath, 0o2775);
        fs.chmodSync(inboxPath, 0o2770);
        fs.chmodSync(taskPath, 0o660);
        fs.chmodSync(nestedPath, 0o2750);
        fs.chmodSync(nestedFile, 0o2640);

        const tracked = [sharedPath, inboxPath, taskPath, nestedPath, nestedFile, linkPath];
        const before = new Map(
          tracked.map((targetPath) => {
            const stats = fs.lstatSync(targetPath);
            return [
              targetPath,
              {
                mode: stats.mode & 0o7777,
                uid: stats.uid,
                gid: stats.gid,
                linkTarget: stats.isSymbolicLink() ? fs.readlinkSync(targetPath) : undefined,
              },
            ];
          }),
        );

        expect(() =>
          shared.runInTransaction(() => {
            shared.updateTask("shared-existing", { priority: 3 });
            throw new Error("shared mode rollback");
          }),
        ).toThrow(/shared mode rollback/);

        for (const targetPath of tracked) {
          const after = fs.lstatSync(targetPath);
          expect({
            mode: after.mode & 0o7777,
            uid: after.uid,
            gid: after.gid,
            linkTarget: after.isSymbolicLink() ? fs.readlinkSync(targetPath) : undefined,
          }).toEqual(before.get(targetPath));
        }
        expect(shared.getTask("shared-existing")).toHaveLength(1);
        expect(shared.getTask("shared-existing")[0].priority).toBeNull();
      },
    );

    it.skipIf(
      process.platform === "win32" ||
        typeof process.geteuid !== "function" ||
        process.geteuid() !== 0,
    )("preserves a touched non-default group during shared rollback", () => {
      const sharedPath = path.join(tmpDir, "shared-group-vault");
      const shared = new MarkdownBackend(sharedPath, false);
      shared.initialize();
      shared.insertTask(makeTask({ id: "shared-existing", title: "Existing shared task" }));
      const inboxPath = path.join(sharedPath, "inbox");
      const taskPath = path.join(
        inboxPath,
        fs.readdirSync(inboxPath).find((name) => name.endsWith(".md"))!,
      );
      const alternateGid = process.getegid!() === 1 ? 2 : 1;
      fs.chownSync(inboxPath, process.geteuid!(), alternateGid);
      fs.chownSync(taskPath, process.geteuid!(), alternateGid);
      fs.chmodSync(inboxPath, 0o2770);
      fs.chmodSync(taskPath, 0o660);

      expect(() =>
        shared.runInTransaction(() => {
          shared.updateTask("shared-existing", { priority: 3 });
          throw new Error("restore group");
        }),
      ).toThrow(/restore group/);

      expect(fs.statSync(inboxPath).gid).toBe(alternateGid);
      expect(fs.statSync(inboxPath).mode & 0o7777).toBe(0o2770);
      expect(fs.statSync(taskPath).gid).toBe(alternateGid);
      expect(fs.statSync(taskPath).mode & 0o7777).toBe(0o660);
    });

    it.skipIf(process.platform === "win32" || typeof process.geteuid !== "function")(
      "fails a shared transaction before mutation when root ownership cannot be preserved",
      () => {
        const sharedPath = path.join(tmpDir, "shared-foreign-root");
        const shared = new MarkdownBackend(sharedPath, false);
        shared.initialize();
        shared.insertTask(makeTask({ id: "shared-existing", title: "Existing shared task" }));
        const originalMode = fs.statSync(sharedPath).mode & 0o7777;
        const operation = vi.fn(() => {
          shared.insertTask(makeTask({ id: "shared-never-run", title: "Must not run" }));
        });
        vi.spyOn(process, "geteuid").mockReturnValue(process.geteuid!() + 1);

        expect(() => shared.runInTransaction(operation)).toThrow(/effective (?:user|uid)/i);
        expect(operation).not.toHaveBeenCalled();
        expect(fs.statSync(sharedPath).mode & 0o7777).toBe(originalMode);
        vi.restoreAllMocks();
        expect(shared.getTask("shared-existing")).toHaveLength(1);
        expect(shared.getTask("shared-never-run")).toHaveLength(0);
      },
    );

    it.skipIf(process.platform === "win32")(
      "serializes shared transactions before callbacks so rollback cannot erase a later commit",
      () => {
        const sharedPath = path.join(tmpDir, "shared-lock-vault");
        const first = new MarkdownBackend(sharedPath, false);
        const second = new MarkdownBackend(sharedPath, false);
        first.initialize();
        first.insertTask(makeTask({ id: "shared-existing", title: "Existing shared task" }));
        second.initialize();
        const overlappingCallback = vi.fn(() => {
          second.insertTask(makeTask({ id: "overlap-commit", title: "Must not commit" }));
        });

        expect(() =>
          first.runInTransaction(() => {
            first.insertTask(makeTask({ id: "rolled-back", title: "Rolled back" }));
            expect(() => second.runInTransaction(overlappingCallback)).toThrow(/already locked/i);
            expect(overlappingCallback).not.toHaveBeenCalled();
            throw new Error("roll back first writer");
          }),
        ).toThrow(/roll back first writer/);

        first.runInTransaction(() => {
          first.insertTask(makeTask({ id: "first-commit", title: "Committed by first backend" }));
          first.setAppSetting("first-commit", "preserve");
        });
        second.runInTransaction(() => {
          second.insertTask(makeTask({ id: "later-commit", title: "Committed after release" }));
          second.setAppSetting("later-commit", "preserve");
        });

        const reloaded = new MarkdownBackend(sharedPath, false);
        reloaded.initialize();
        expect(reloaded.getTask("shared-existing")).toHaveLength(1);
        expect(reloaded.getTask("rolled-back")).toHaveLength(0);
        expect(reloaded.getTask("overlap-commit")).toHaveLength(0);
        expect(reloaded.getTask("first-commit")).toHaveLength(1);
        expect(reloaded.getTask("later-commit")).toHaveLength(1);
        expect(reloaded.getAppSetting("first-commit")?.value).toBe("preserve");
        expect(reloaded.getAppSetting("later-commit")?.value).toBe("preserve");
      },
    );

    it("retains the shared stop notice until private rollback state is removed", () => {
      const sharedPath = path.join(tmpDir, "shared-cleanup-failure-vault");
      const shared = new MarkdownBackend(sharedPath, false);
      shared.initialize();
      shared.insertTask(makeTask({ id: "shared-existing", title: "Existing shared task" }));
      const originalRemove = fs.rmSync;
      const removeSpy = vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
        if (
          path.basename(String(target)).startsWith("transaction-") &&
          String(target).includes("markdown-recovery")
        ) {
          throw new Error("injected private transaction cleanup failure");
        }
        return originalRemove(target, options);
      });

      expect(() =>
        shared.runInTransaction(() => {
          shared.insertTask(makeTask({ id: "shared-transient", title: "Transient shared task" }));
          throw new Error("shared operation failure");
        }),
      ).toThrow(/backend is poisoned/i);

      const noticePrefix = `.${path.basename(sharedPath)}.junban-shared-recovery-`;
      const lockName = `.${path.basename(sharedPath)}.junban-shared-transaction.lock`;
      expect(
        fs.readdirSync(path.dirname(sharedPath)).some((name) => name.startsWith(noticePrefix)),
      ).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(sharedPath), lockName))).toBe(true);
      removeSpy.mockRestore();
      expect(() => new MarkdownBackend(sharedPath, false).initialize()).toThrow(
        /manual reconciliation/i,
      );
      expect(
        fs.readdirSync(path.join(sharedPath, "inbox")).filter((name) => name.endsWith(".md")),
      ).toHaveLength(1);
    });

    it("rolls back the running process transaction in shared mode and removes its notice", () => {
      const sharedPath = path.join(tmpDir, "shared-transaction-vault");
      const shared = new MarkdownBackend(sharedPath, false);
      shared.initialize();
      shared.insertTask(makeTask({ id: "existing", title: "Existing shared task" }));

      expect(() =>
        shared.runInTransaction(() => {
          shared.insertTask(makeTask({ id: "transient", title: "Transient shared task" }));
          throw new Error("shared failure");
        }),
      ).toThrow(/shared failure/);

      expect(shared.getTask("existing")).toHaveLength(1);
      expect(shared.getTask("transient")).toHaveLength(0);
      const noticePrefix = `.${path.basename(sharedPath)}.junban-shared-recovery-`;
      expect(
        fs.readdirSync(path.dirname(sharedPath)).some((name) => name.startsWith(noticePrefix)),
      ).toBe(false);
    });
  });

  describe("StorageError on fs failures", () => {
    it("throws StorageError when writing to an inaccessible location", () => {
      const badBackend = new MarkdownBackend("/nonexistent/path/junban");
      expect(() => badBackend.initialize()).toThrow(StorageError);
    });

    it("StorageError contains operation description", () => {
      const badBackend = new MarkdownBackend("/nonexistent/path/junban");
      try {
        badBackend.initialize();
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).message).toContain("create directory");
      }
    });
  });

  describe("File format", () => {
    it("task files have YAML frontmatter + heading + body", () => {
      backend.insertTask(makeTask({ description: "Get milk and bread" }));

      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      const mdFile = inboxFiles.find((f) => f.endsWith(".md"))!;
      const content = fs.readFileSync(path.join(tmpDir, "inbox", mdFile), "utf-8");

      expect(content).toMatch(/^---\n/);
      expect(content).toContain("id:");
      expect(content).toContain("status: pending");
      expect(content).toContain("# Buy groceries");
      expect(content).toContain("Get milk and bread");
      expect(content.endsWith("\n")).toBe(true);
    });

    it("task files have sorted frontmatter keys", () => {
      backend.insertTask(makeTask());

      const inboxFiles = fs.readdirSync(path.join(tmpDir, "inbox"));
      const mdFile = inboxFiles.find((f) => f.endsWith(".md"))!;
      const content = fs.readFileSync(path.join(tmpDir, "inbox", mdFile), "utf-8");

      // Extract frontmatter keys
      const lines = content.split("\n");
      const start = lines.indexOf("---") + 1;
      const end = lines.indexOf("---", start);
      const yamlKeys = lines
        .slice(start, end)
        .filter((l) => /^\w/.test(l))
        .map((l) => l.split(":")[0]);

      const sorted = [...yamlKeys].sort();
      expect(yamlKeys).toEqual(sorted);
    });
  });
});
