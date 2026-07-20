import fs from "node:fs";
import net from "node:net";
import http from "node:http";

const port = Number(process.env.PROXY_PORT ?? 48888);
const allowFile = process.env.PROXY_ALLOW_FILE ?? "/tmp/junban-updater-proxy-allow";
const logFile = process.env.PROXY_LOG_FILE;

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  if (logFile) fs.appendFileSync(logFile, line, { mode: 0o600 });
}

const server = http.createServer((_request, response) => {
  response.writeHead(502, { "Content-Type": "text/plain" });
  response.end("CONNECT required");
});

server.on("connect", (request, clientSocket, head) => {
  const target = request.url ?? "";
  if (!fs.existsSync(allowFile)) {
    log(`reject ${target}`);
    clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    return;
  }

  const separator = target.lastIndexOf(":");
  const host = separator > 0 ? target.slice(0, separator) : target;
  const targetPort = separator > 0 ? Number(target.slice(separator + 1)) : 443;
  const upstream = net.connect(targetPort, host, () => {
    log(`allow ${host}:${targetPort}`);
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on("error", () => clientSocket.destroy());
  clientSocket.on("error", () => upstream.destroy());
});

server.listen(port, "127.0.0.1", () => log(`listening 127.0.0.1:${port}`));
