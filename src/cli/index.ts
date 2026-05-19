#!/usr/bin/env node
import { Command, CommanderError, Option } from "commander";
import type { AppServices } from "../bootstrap.js";
import { APP_VERSION } from "../config/defaults.js";
import { NotFoundError, StorageError, ValidationError } from "../core/errors.js";
import { setDefaultLogLevel } from "../utils/logger.js";
import { applyRuntimeOptions, type CliRuntimeOptions } from "./runtime-options.js";

setDefaultLogLevel("warn");

const program = new Command();
let services: AppServices | null = null;

async function getServices(): Promise<AppServices> {
  if (!services) {
    const { bootstrap } = await import("../bootstrap.js");
    services = bootstrap();
  }
  return services;
}

function formatCliError(err: unknown): string {
  if (err instanceof NotFoundError) return err.message;
  if (err instanceof ValidationError) return `Validation error: ${err.message}`;
  if (err instanceof StorageError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

interface RunCommandOptions {
  jsonErrors?: boolean;
}

async function runCommand(
  action: (services: AppServices) => Promise<void>,
  options: RunCommandOptions = {},
): Promise<void> {
  try {
    await action(await getServices());
  } catch (err) {
    const message = formatCliError(err);
    console.error(
      options.jsonErrors ? JSON.stringify({ success: false, error: message }) : message,
    );
    process.exitCode = 1;
  }
}

async function runStandaloneCommand(
  action: () => Promise<void>,
  options: RunCommandOptions = {},
): Promise<void> {
  try {
    await action();
  } catch (err) {
    const message = formatCliError(err);
    console.error(
      options.jsonErrors ? JSON.stringify({ success: false, error: message }) : message,
    );
    process.exitCode = 1;
  }
}

function collectOptionValue(value: string, previous?: string[]): string[] {
  return [...(previous ?? []), value];
}

program
  .name("junban")
  .description("Junban — Task management from the terminal")
  .version(APP_VERSION)
  .addOption(new Option("--profile <profile>", "Runtime profile").choices(["daily", "dev"]))
  .option("--db-path <path>", "SQLite database path")
  .addOption(new Option("--storage-mode <mode>", "Storage mode").choices(["sqlite", "markdown"]))
  .option("--markdown-path <path>", "Markdown storage directory")
  .addOption(
    new Option("--log-level <level>", "Log level").choices(["debug", "info", "warn", "error"]),
  )
  .exitOverride()
  .showHelpAfterError()
  .showSuggestionAfterError();

program.hook("preAction", (_thisCommand, actionCommand) => {
  applyRuntimeOptions(actionCommand.optsWithGlobals() as CliRuntimeOptions);
});

program
  .command("add <description>")
  .description("Add a new task (supports natural language)")
  .option("--json", "Output as JSON")
  .action(async (description: string, options) => {
    await runCommand(
      async (services) => {
        const { addTask } = await import("./commands/add.js");
        await addTask(description, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("list")
  .description("List tasks")
  .option("--today", "Show only today's tasks")
  .option("--project <name>", "Filter by project")
  .option("--tag <name>", "Filter by tag")
  .option("--search <query>", "Search tasks")
  .option("--status <status>", "Filter by status (pending, completed, cancelled, all)")
  .option("--all", "Show all task statuses")
  .option("--completed", "Show completed tasks")
  .option("--cancelled", "Show cancelled tasks")
  .option("--priority <p>", "Filter by priority (1-4)")
  .option("--due-after <date>", "Show tasks due on or after date")
  .option("--due-before <date>", "Show tasks due on or before date")
  .option("--limit <n>", "Limit the number of tasks shown")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listTasks } = await import("./commands/list.js");
        await listTasks(options, services);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("show <id>")
  .alias("get")
  .description("Show task details")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { showTask } = await import("./commands/show.js");
        await showTask(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("done <id>")
  .description("Mark a task as completed")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { doneTask } = await import("./commands/done.js");
        await doneTask(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("reopen <id>")
  .description("Reopen a completed or cancelled task")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { reopenTask } = await import("./commands/done.js");
        await reopenTask(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("cancel <id>")
  .description("Mark a task as cancelled")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { cancelTask } = await import("./commands/done.js");
        await cancelTask(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("edit <id>")
  .description("Edit a task")
  .option("--title <title>", "New title")
  .option("--priority <p>", "New priority (1-4)")
  .option("--due <date>", "New due date")
  .option("--clear-due", "Clear due date")
  .option("--description <desc>", "New description")
  .option("--project <name>", "Set project, creating it if needed")
  .option("--clear-project", "Clear project")
  .option("--tags <tags>", "Set tags (comma- or space-separated)")
  .option("--clear-tags", "Clear tags")
  .option("--deadline <date>", "Set hard deadline")
  .option("--clear-deadline", "Clear hard deadline")
  .option("--estimate <duration>", "Set estimate in minutes or duration, e.g. 30m or 1h")
  .option("--clear-estimate", "Clear estimate")
  .option("--recurrence <rule>", "Set recurrence rule")
  .option("--clear-recurrence", "Clear recurrence")
  .option("--someday", "Mark as someday")
  .option("--no-someday", "Clear someday")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { editTask } = await import("./commands/edit.js");
        await editTask(id, options, services);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("delete <id>")
  .description("Delete a task")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { deleteTask } = await import("./commands/delete.js");
        await deleteTask(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

const projects = program.command("projects").description("Manage projects");

projects
  .command("list")
  .description("List projects")
  .option("--all", "Include archived projects")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listProjects } = await import("./commands/projects.js");
        await listProjects(services, options);
      },
      { jsonErrors: options.json },
    );
  });

projects
  .command("create <name>")
  .description("Create a project")
  .option("--color <color>", "Project color")
  .option("--parent <id-or-name>", "Parent project ID or name")
  .option("--favorite", "Mark as favorite")
  .addOption(new Option("--view <view>", "Default view").choices(["list", "board", "calendar"]))
  .option("--json", "Output as JSON")
  .action(async (name: string, options) => {
    await runCommand(
      async (services) => {
        const { createProject } = await import("./commands/projects.js");
        await createProject(name, services, options);
      },
      { jsonErrors: options.json },
    );
  });

projects
  .command("edit <id-or-name>")
  .description("Edit a project")
  .option("--name <name>", "New project name")
  .option("--color <color>", "Project color")
  .option("--icon <icon>", "Project icon")
  .option("--parent <id-or-name>", "Parent project ID or name")
  .option("--clear-parent", "Clear parent project")
  .option("--favorite", "Mark as favorite")
  .option("--no-favorite", "Clear favorite flag")
  .addOption(new Option("--view <view>", "Default view").choices(["list", "board", "calendar"]))
  .option("--json", "Output as JSON")
  .action(async (idOrName: string, options) => {
    await runCommand(
      async (services) => {
        const { editProject } = await import("./commands/projects.js");
        await editProject(idOrName, services, options);
      },
      { jsonErrors: options.json },
    );
  });

projects
  .command("archive <id-or-name>")
  .description("Archive a project")
  .option("--json", "Output as JSON")
  .action(async (idOrName: string, options) => {
    await runCommand(
      async (services) => {
        const { archiveProject } = await import("./commands/projects.js");
        await archiveProject(idOrName, services, options);
      },
      { jsonErrors: options.json },
    );
  });

projects
  .command("delete <id-or-name>")
  .description("Delete a project")
  .option("--json", "Output as JSON")
  .action(async (idOrName: string, options) => {
    await runCommand(
      async (services) => {
        const { deleteProject } = await import("./commands/projects.js");
        await deleteProject(idOrName, services, options);
      },
      { jsonErrors: options.json },
    );
  });

const tags = program.command("tags").description("Manage tags");

tags
  .command("list")
  .description("List tags")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listTags } = await import("./commands/tags.js");
        await listTags(services, options);
      },
      { jsonErrors: options.json },
    );
  });

tags
  .command("create <name>")
  .description("Create a tag")
  .option("--color <color>", "Tag color")
  .option("--json", "Output as JSON")
  .action(async (name: string, options) => {
    await runCommand(
      async (services) => {
        const { createTag } = await import("./commands/tags.js");
        await createTag(name, services, options);
      },
      { jsonErrors: options.json },
    );
  });

tags
  .command("delete <id-or-name>")
  .description("Delete a tag")
  .option("--json", "Output as JSON")
  .action(async (idOrName: string, options) => {
    await runCommand(
      async (services) => {
        const { deleteTag } = await import("./commands/tags.js");
        await deleteTag(idOrName, services, options);
      },
      { jsonErrors: options.json },
    );
  });

const templates = program.command("templates").description("Manage task templates");

templates
  .command("list")
  .description("List templates")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listTemplates } = await import("./commands/templates.js");
        await listTemplates(services, options);
      },
      { jsonErrors: options.json },
    );
  });

templates
  .command("create <name>")
  .description("Create a task template")
  .option("--title <title>", "Template task title")
  .option("--description <description>", "Template task description")
  .option("--priority <p>", "Template priority (1-4)")
  .option("--tags <tags>", "Template tags (comma- or space-separated)")
  .option("--project <name>", "Existing project name")
  .option("--recurrence <rule>", "Template recurrence rule")
  .option("--json", "Output as JSON")
  .action(async (name: string, options) => {
    await runCommand(
      async (services) => {
        const { createTemplate } = await import("./commands/templates.js");
        await createTemplate(name, services, options);
      },
      { jsonErrors: options.json },
    );
  });

templates
  .command("edit <id>")
  .description("Edit a task template")
  .option("--title <title>", "Template task title")
  .option("--description <description>", "Template task description")
  .option("--priority <p>", "Template priority (1-4)")
  .option("--tags <tags>", "Template tags (comma- or space-separated)")
  .option("--project <name>", "Existing project name")
  .option("--clear-project", "Clear template project")
  .option("--recurrence <rule>", "Template recurrence rule")
  .option("--clear-recurrence", "Clear template recurrence")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { editTemplate } = await import("./commands/templates.js");
        await editTemplate(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

templates
  .command("delete <id>")
  .description("Delete a task template")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { deleteTemplate } = await import("./commands/templates.js");
        await deleteTemplate(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

templates
  .command("run <id>")
  .alias("instantiate")
  .description("Instantiate a task template")
  .option("--var <key=value>", "Template variable", collectOptionValue)
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    await runCommand(
      async (services) => {
        const { runTemplate } = await import("./commands/templates.js");
        await runTemplate(id, services, options);
      },
      { jsonErrors: options.json },
    );
  });

const settings = program.command("settings").description("Manage app settings");

settings
  .command("list")
  .description("List non-sensitive app settings")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listSettings } = await import("./commands/settings.js");
        await listSettings(services, options);
      },
      { jsonErrors: options.json },
    );
  });

settings
  .command("get <key>")
  .description("Read one app setting")
  .option("--json", "Output as JSON")
  .action(async (key: string, options) => {
    await runCommand(
      async (services) => {
        const { getSetting } = await import("./commands/settings.js");
        await getSetting(key, services, options);
      },
      { jsonErrors: options.json },
    );
  });

settings
  .command("set <key> <value>")
  .description("Set an allowlisted app setting")
  .option("--json", "Output as JSON")
  .action(async (key: string, value: string, options) => {
    await runCommand(
      async (services) => {
        const { setSetting } = await import("./commands/settings.js");
        await setSetting(key, value, services, options);
      },
      { jsonErrors: options.json },
    );
  });

settings
  .command("storage")
  .description("Show active storage mode and path")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runStandaloneCommand(
      async () => {
        const { showStorageSettings } = await import("./commands/settings.js");
        await showStorageSettings(options);
      },
      { jsonErrors: options.json },
    );
  });

const stats = program.command("stats").description("Show productivity stats");

stats
  .command("today")
  .description("Show today's stats")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { showTodayStats } = await import("./commands/stats.js");
        await showTodayStats(services, options);
      },
      { jsonErrors: options.json },
    );
  });

stats
  .command("range")
  .description("Show stats for a date range")
  .requiredOption("--from <date>", "Start date (YYYY-MM-DD)")
  .requiredOption("--to <date>", "End date (YYYY-MM-DD)")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { showRangeStats } = await import("./commands/stats.js");
        await showRangeStats(services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("export")
  .description("Export tasks, projects, and tags")
  .addOption(
    new Option("--format <format>", "Export format")
      .choices(["json", "csv", "markdown"])
      .default("json"),
  )
  .option("--output <path>", "Write export content to a file instead of stdout")
  .action(async (options) => {
    await runCommand(async (services) => {
      const { exportData } = await import("./commands/data.js");
      await exportData(services, options);
    });
  });

program
  .command("import [path]")
  .description("Preview or apply a task import from a file")
  .option("--file <path>", "Import file path (alias for positional path)")
  .addOption(
    new Option("--format <format>", "Import format")
      .choices(["auto", "junban-json", "todoist-json", "markdown"])
      .default("auto"),
  )
  .option("--apply", "Apply the import; without this flag the command only previews")
  .option("--json", "Output as JSON")
  .action(async (path: string | undefined, options) => {
    await runCommand(
      async (services) => {
        const { importData } = await import("./commands/data.js");
        await importData(path, services, options);
      },
      { jsonErrors: options.json },
    );
  });

program
  .command("tools")
  .description("List AI/agent tools available through Junban")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    await runCommand(
      async (services) => {
        const { listTools } = await import("./commands/tools.js");
        await listTools(services, options);
      },
      { jsonErrors: options.json },
    );
  });

const tool = program
  .command("tool")
  .description("Run or inspect a registered AI/agent tool")
  .argument("<name>", "Tool name to run")
  .option("--args <json>", "JSON object arguments for the tool")
  .option("--args-file <path>", "Read JSON arguments from a file, or '-' for stdin")
  .option("--stdin", "Read JSON arguments from stdin")
  .option("--json", "Wrap the tool response in a stable JSON envelope")
  .action(async (name: string, options) => {
    await runCommand(
      async (services) => {
        const { runTool } = await import("./commands/tools.js");
        await runTool(name, services, options);
      },
      { jsonErrors: options.json },
    );
  });

tool
  .command("inspect <name>")
  .description("Show a registered tool definition and input schema")
  .option("--json", "Output as JSON")
  .action(async (name: string, options) => {
    const json = options.json || tool.opts().json;
    await runCommand(
      async (services) => {
        const { inspectTool } = await import("./commands/tools.js");
        await inspectTool(name, services, { json });
      },
      { jsonErrors: json },
    );
  });

program.parseAsync().catch((err: unknown) => {
  if (err instanceof CommanderError) {
    if (err.code === "commander.helpDisplayed" || err.code === "commander.version") {
      process.exitCode = err.exitCode;
      return;
    }

    process.exitCode = err.exitCode || 1;
    return;
  }

  console.error(formatCliError(err));
  process.exitCode = 1;
});
