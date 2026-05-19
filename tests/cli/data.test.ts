import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServices } from "../../src/bootstrap.js";
import { exportData, importData } from "../../src/cli/commands/data.js";
import { createTestServices } from "../integration/helpers.js";

describe("CLI import/export commands", () => {
  let services: AppServices;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let tempDir: string;

  beforeEach(async () => {
    services = createTestServices() as AppServices;
    tempDir = await mkdtemp(path.join(tmpdir(), "junban-cli-data-"));
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("exports JSON to stdout with tasks, projects, and tags", async () => {
    const project = await services.projectService.create("work");
    await services.taskService.create({
      title: "Export me",
      projectId: project.id,
      tags: ["urgent"],
    });

    await exportData(services, { format: "json" });

    expect(logSpy).toHaveBeenCalledOnce();
    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output.version).toBeDefined();
    expect(output.tasks.map((task: { title: string }) => task.title)).toEqual(["Export me"]);
    expect(output.projects.map((item: { name: string }) => item.name)).toEqual(["work"]);
    expect(output.tags.map((item: { name: string }) => item.name)).toEqual(["urgent"]);
  });

  it("exports file output and prints concise status", async () => {
    await services.taskService.create({ title: "CSV task", tags: ["cli"] });
    const outputPath = path.join(tempDir, "tasks.csv");

    await exportData(services, { format: "csv", output: outputPath });

    const content = await readFile(outputPath, "utf8");
    expect(content).toContain("id,title,description,status");
    expect(content).toContain("CSV task");
    expect(logSpy).toHaveBeenCalledWith(`Exported 1 task to ${outputPath} (csv).`);
  });

  it("exports Markdown with parser-compatible priority syntax", async () => {
    await services.taskService.create({ title: "Markdown task", priority: 2, tags: ["docs"] });
    const outputPath = path.join(tempDir, "tasks.md");

    await exportData(services, { format: "markdown", output: outputPath });

    const content = await readFile(outputPath, "utf8");
    expect(content).toContain("- [ ] Markdown task p2 #docs");
    expect(content).not.toContain("(P2)");
  });

  it("previews imports without writing by default and applies with --apply", async () => {
    const inputPath = path.join(tempDir, "tasks.md");
    await writeFile(inputPath, "- [ ] Draft update #writing +work\n", "utf8");

    await importData(inputPath, services, { format: "markdown", json: true });

    let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
    expect(output.mode).toBe("preview");
    expect(output.summary).toMatchObject({ tasks: 1, projects: 1, tags: 1 });
    expect(await services.taskService.list()).toHaveLength(0);
    expect(await services.projectService.getByName("work")).toBeNull();

    await importData(inputPath, services, { format: "markdown", apply: true, json: true });

    output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
    expect(output.mode).toBe("apply");
    expect(output.success).toBe(true);
    expect(output.imported).toBe(1);

    const tasks = await services.taskService.list();
    expect(tasks.map((task) => task.title)).toEqual(["Draft update"]);
    expect(tasks[0].tags.map((tag) => tag.name)).toEqual(["writing"]);
    expect(await services.projectService.getByName("work")).not.toBeNull();
  });

  it("previews Junban JSON imports through default auto-detection", async () => {
    const inputPath = path.join(tempDir, "junban.json");
    await writeFile(
      inputPath,
      JSON.stringify({
        version: "1.0.0",
        projects: [{ id: "p1", name: "Imported Project", color: "#000000" }],
        tags: [{ id: "tag1", name: "agent", color: "#000000" }],
        tasks: [
          {
            id: "t1",
            title: "JSON task",
            status: "pending",
            projectId: "p1",
            tags: [{ id: "tag1", name: "agent", color: "#000000" }],
          },
        ],
      }),
      "utf8",
    );

    await importData(inputPath, services, { json: true });

    const output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
    expect(output.mode).toBe("preview");
    expect(output.format).toBe("junban-json");
    expect(output.summary).toMatchObject({ tasks: 1, projects: 1, tags: 1 });
    expect(output.tasks[0].projectName).toBe("Imported Project");
    expect(output.tasks[0].tagNames).toEqual(["agent"]);
    expect(await services.taskService.list()).toHaveLength(0);
  });

  it("previews Todoist JSON imports", async () => {
    const inputPath = path.join(tempDir, "todoist.json");
    await writeFile(
      inputPath,
      JSON.stringify({
        projects: [{ id: "p1", name: "Todoist Project" }],
        items: [
          {
            id: "i1",
            content: "Todoist task",
            priority: 4,
            checked: false,
            project_id: "p1",
            labels: ["todoist"],
          },
        ],
      }),
      "utf8",
    );

    await importData(inputPath, services, { format: "todoist-json", json: true });

    const output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
    expect(output.format).toBe("todoist-json");
    expect(output.summary).toMatchObject({ tasks: 1, projects: 1, tags: 1 });
    expect(output.tasks[0]).toMatchObject({
      title: "Todoist task",
      priority: 1,
      projectName: "Todoist Project",
      tagNames: ["todoist"],
    });
  });

  it("prints one structured result and sets exit code on import apply failure", async () => {
    const inputPath = path.join(tempDir, "tasks.md");
    await writeFile(inputPath, "- [ ] Broken import\n", "utf8");
    vi.spyOn(services.taskService, "create").mockRejectedValueOnce(new Error("boom"));

    await importData(inputPath, services, { format: "markdown", apply: true, json: true });

    expect(process.exitCode).toBe(1);
    expect(logSpy).toHaveBeenCalledOnce();
    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output.success).toBe(false);
    expect(output.errors[0]).toContain("Import aborted and rolled back: boom");
  });

  it("rejects conflicting import sources and invalid formats", async () => {
    const inputPath = path.join(tempDir, "tasks.md");
    await writeFile(inputPath, "- one\n", "utf8");

    await expect(importData(inputPath, services, { file: inputPath })).rejects.toThrow(
      "Use either a positional import path or --file, not both.",
    );
    await expect(importData(undefined, services, {})).rejects.toThrow(
      "Import requires a file path.",
    );
    await expect(importData(inputPath, services, { format: "xml" })).rejects.toThrow(
      "Import format must be auto, junban-json, todoist-json, or markdown.",
    );
    await expect(exportData(services, { format: "yaml" })).rejects.toThrow(
      "Export format must be json, csv, or markdown.",
    );
  });
});
