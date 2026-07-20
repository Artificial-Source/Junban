import http from "node:http";
import fs from "node:fs";

const host = "127.0.0.1";
const proxyPort = Number.parseInt(process.env.PROXY_PORT ?? "4181", 10);
const targetPort = Number.parseInt(process.env.TARGET_PORT ?? "4180", 10);
const controlPath = process.env.PROXY_CONTROL;

if (!controlPath) {
  throw new Error("PROXY_CONTROL is required");
}

function readControl() {
  try {
    return JSON.parse(fs.readFileSync(controlPath, "utf8"));
  } catch {
    return null;
  }
}

function consumeControl(control) {
  const remaining = Number.isInteger(control.remaining) ? control.remaining - 1 : 0;
  if (remaining > 0) {
    fs.writeFileSync(controlPath, JSON.stringify({ ...control, remaining }));
  } else {
    try {
      fs.unlinkSync(controlPath);
    } catch {
      // Another request may already have consumed the one-shot control.
    }
  }
}

function matches(control, request) {
  if (!control || control.remaining === 0) return false;
  if (control.method && request.method !== control.method) return false;
  if (control.path && request.url !== control.path) return false;
  if (control.pathPrefix && !request.url?.startsWith(control.pathPrefix)) return false;
  return true;
}

function event(fields) {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...fields })}\n`);
}

const server = http.createServer((request, response) => {
  const control = readControl();
  const selected = matches(control, request) ? control : null;
  if (selected) consumeControl(selected);

  const upstream = http.request(
    {
      host,
      port: targetPort,
      method: request.method,
      path: request.url,
      headers: { ...request.headers, host: `${host}:${targetPort}` },
    },
    (upstreamResponse) => {
      if (selected?.mode === "drop-response") {
        upstreamResponse.resume();
        upstreamResponse.on("end", () => {
          event({
            mode: selected.mode,
            method: request.method,
            path: request.url,
            upstreamStatus: upstreamResponse.statusCode,
          });
          response.destroy();
        });
        return;
      }

      const send = () => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      };

      if (selected?.mode === "delay-response") {
        const delayMs = Math.max(0, Math.min(Number(selected.delayMs) || 0, 30_000));
        event({ mode: selected.mode, method: request.method, path: request.url, delayMs });
        setTimeout(send, delayMs);
      } else {
        send();
      }
    },
  );

  upstream.on("error", (error) => {
    event({ mode: "upstream-error", method: request.method, path: request.url, code: error.code });
    if (!response.headersSent) {
      response.writeHead(502, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "Dogfood upstream unavailable" }));
    } else {
      response.destroy();
    }
  });

  request.pipe(upstream);
});

server.listen(proxyPort, host, () => {
  event({ mode: "listening", proxyPort, targetPort });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
