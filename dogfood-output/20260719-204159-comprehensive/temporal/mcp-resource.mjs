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
const client = new Client({ name: "junban-temporal-resource", version: "1.0.0" });
await client.connect(transport);
const resource = await client.readResource({ uri: process.env.MCP_RESOURCE });
await transport.close();
console.log(JSON.stringify({ resource, serverStderr: stderrChunks.join("") }, null, 2));
