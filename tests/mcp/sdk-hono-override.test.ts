import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describe, expect, it } from "vitest";

const HTTP_LISTENER_CLOSE_TIMEOUT_MS = 1_000;

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(
      () => finish(new Error("Timed out closing loopback HTTP listener")),
      HTTP_LISTENER_CLOSE_TIMEOUT_MS,
    );

    try {
      server.close((error) => finish(error ?? undefined));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }

    // Stop accepting new connections before force-closing existing ones to avoid a race.
    try {
      server.closeIdleConnections();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
    try {
      server.closeAllConnections();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function listenOnLoopback(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
}

function waitForResponseClose(responseClosed: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out closing active loopback response")),
      HTTP_LISTENER_CLOSE_TIMEOUT_MS,
    );
    void responseClosed.then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

interface McpTestCleanupOptions {
  controller: AbortController;
  requestAbortTimer: ReturnType<typeof setTimeout>;
  closeTransport: () => Promise<void>;
  closeMcpServer: () => Promise<void>;
  nodeServer: http.Server;
  listening: boolean;
}

async function cleanupMcpTest({
  controller,
  requestAbortTimer,
  closeTransport,
  closeMcpServer,
  nodeServer,
  listening,
}: McpTestCleanupOptions): Promise<void> {
  controller.abort();
  clearTimeout(requestAbortTimer);

  try {
    await closeTransport();
  } finally {
    try {
      await closeMcpServer();
    } finally {
      if (listening) await closeServer(nodeServer);
    }
  }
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
    const requestAbortTimer = setTimeout(() => controller.abort(), 5_000);
    let listening = false;

    try {
      await mcpServer.connect(transport);
      await listenOnLoopback(nodeServer);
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
      await cleanupMcpTest({
        controller,
        requestAbortTimer,
        closeTransport: () => transport.close(),
        closeMcpServer: () => mcpServer.close(),
        nodeServer,
        listening,
      });
    }
  }, 10_000);

  it("cleans up an active loopback response after an assertion failure", async () => {
    let resolveResponseClosed!: () => void;
    const responseClosed = new Promise<void>((resolve) => {
      resolveResponseClosed = resolve;
    });
    const nodeServer = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: still-open\n\n");
      response.once("close", resolveResponseClosed);
    });
    const controller = new AbortController();
    const requestAbortTimer = setTimeout(() => controller.abort(), 5_000);
    let listening = false;
    let assertionFailure: unknown;
    const cleanupOrder: string[] = [];

    try {
      await listenOnLoopback(nodeServer);
      listening = true;
      const address = nodeServer.address();
      if (!address || typeof address === "string")
        throw new Error("Missing loopback server address");

      const response = await fetch(`http://127.0.0.1:${address.port}`, {
        signal: controller.signal,
      });
      expect(response.status).toBe(201);
    } catch (error) {
      assertionFailure = error;
    } finally {
      await cleanupMcpTest({
        controller,
        requestAbortTimer,
        closeTransport: async () => {
          cleanupOrder.push("transport");
          expect(nodeServer.listening).toBe(true);
        },
        closeMcpServer: async () => {
          cleanupOrder.push("mcp-server");
          expect(nodeServer.listening).toBe(true);
        },
        nodeServer,
        listening,
      });
    }

    expect(assertionFailure).toBeInstanceOf(Error);
    expect(controller.signal.aborted).toBe(true);
    expect(cleanupOrder).toEqual(["transport", "mcp-server"]);
    expect(nodeServer.listening).toBe(false);
    await waitForResponseClose(responseClosed);
  });
});
