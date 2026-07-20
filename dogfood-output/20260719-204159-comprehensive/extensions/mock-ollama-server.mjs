import http from 'node:http';
import fs from 'node:fs';

const port = Number(process.env.MOCK_OLLAMA_PORT ?? 4190);
const logPath = process.env.MOCK_OLLAMA_LOG ?? '/tmp/mock-ollama-requests.jsonl';

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

function sendSse(res, chunks) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.end('data: [DONE]\n\n');
}

const server = http.createServer(async (req, res) => {
  const buffers = [];
  for await (const chunk of req) buffers.push(chunk);
  const raw = Buffer.concat(buffers).toString('utf8');
  let body;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), method: req.method, url: req.url, body })}\n`);

  if (req.url === '/api/tags') {
    sendJson(res, 200, { models: [{ name: 'dogfood-tool-model' }] });
    return;
  }
  if (req.url === '/v1/models') {
    sendJson(res, 200, { object: 'list', data: [{ id: 'dogfood-tool-model', object: 'model' }] });
    return;
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    const hasToolResult = Array.isArray(body?.messages) && body.messages.some((m) => m.role === 'tool');
    const base = { id: `chatcmpl-${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'dogfood-tool-model' };
    if (!hasToolResult) {
      sendSse(res, [
        { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'dogfood-tool-call-1', type: 'function', function: { name: 'create_task', arguments: '{"title":"Dogfood AI tool task"}' } }] }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      ]);
      return;
    }
    sendSse(res, [
      { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Created task through configured AI tool calling.' }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]);
    return;
  }
  sendJson(res, 404, { error: 'not found' });
});
server.listen(port, '127.0.0.1', () => console.log(`mock ollama listening on ${port}`));
