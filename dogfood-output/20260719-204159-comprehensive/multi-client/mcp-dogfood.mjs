import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "pnpm",
  args: ["exec", "tsx", "src/mcp/server.ts"],
  env: process.env,
  stderr: "pipe",
});

const stderrChunks = [];
transport.stderr?.on("data", (chunk) => stderrChunks.push(String(chunk)));

const client = new Client({ name: "junban-comprehensive-dogfood", version: "1.0.0" });
await client.connect(transport);

const tools = await client.listTools();
const created = await client.callTool({
  name: "create_task",
  arguments: { title: "MCP shared task", priority: 2 },
});
const pending = await client.readResource({ uri: "junban://tasks/pending" });
const prompts = await client.listPrompts();
const resources = await client.listResources();

const selectedSchemas = Object.fromEntries(
  tools.tools
    .filter((tool) => ["create_task", "update_task", "complete_task", "delete_task"].includes(tool.name))
    .map((tool) => [tool.name, tool.inputSchema]),
);

await transport.close();

console.log(
  JSON.stringify(
    {
      toolCount: tools.tools.length,
      promptNames: prompts.prompts.map((prompt) => prompt.name),
      resourceUris: resources.resources.map((resource) => resource.uri),
      selectedSchemas,
      created,
      pending,
      serverStderr: stderrChunks.join(""),
    },
    null,
    2,
  ),
);
