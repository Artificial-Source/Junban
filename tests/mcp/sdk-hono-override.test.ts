import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describe, expect, it } from "vitest";

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe("MCP SDK streamable HTTP adapter override", () => {
  it("serves an initialize response through the resolved Hono v2 Node adapter", async () => {
    const mcpServer = new McpServer({ name: "sdk-hono-override-test", version: "1.0.0" });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const nodeServer = http.createServer((request, response) => {
      void transport.handleRequest(request, response).catch((error: unknown) => {
        if (!response.headersSent) response.statusCode = 500;
        response.end(error instanceof Error ? error.message : "MCP transport failure");
      });
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    let listening = false;

    try {
      await mcpServer.connect(transport);
      await new Promise<void>((resolve, reject) => {
        nodeServer.once("error", reject);
        nodeServer.listen(0, "127.0.0.1", resolve);
      });
      listening = true;

      const address = nodeServer.address();
      if (!address || typeof address === "string")
        throw new Error("Missing loopback server address");

      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "sdk-hono-override-client", version: "1.0.0" },
          },
        }),
        signal: controller.signal,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const message = JSON.parse(
        (await response.text())
          .split("\n")
          .find((line) => line.startsWith("data: "))
          ?.slice("data: ".length) ?? "",
      );
      expect(message).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-03-26",
          serverInfo: { name: "sdk-hono-override-test", version: "1.0.0" },
        },
      });
    } finally {
      clearTimeout(timeout);
      try {
        if (listening) await closeServer(nodeServer);
      } finally {
        try {
          await transport.close();
        } finally {
          await mcpServer.close();
        }
      }
    }
  }, 10_000);
});
