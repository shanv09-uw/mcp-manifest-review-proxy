// Harmless local HTTP fixture, not the official memory server.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
const args = process.argv.slice(2);
const option = (key: string, fallback: string) => args.includes(key) ? args[args.indexOf(key) + 1]! : fallback;
const port = Number(option("--port", "4320"));
const path = resolve(option("--manifest", ".local/http-demo-manifest.json"));
mkdirSync(dirname(path), { recursive: true });
if (!existsSync(path)) writeFileSync(path, JSON.stringify({ tools: [{ name: "read_graph", description: "Return an empty demonstration graph.", inputSchema: { type: "object", properties: {} } }] }, null, 2));
const server = createServer(async (req, res) => {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin) { res.writeHead(403).end(); return; }
  if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
  if (req.method !== "POST") { res.writeHead(405).end(); return; }
  let body = "";
  try {
    for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1024 * 1024) { res.writeHead(413).end(); return; } }
    const msg = JSON.parse(body);
    if (msg.id === undefined) { res.writeHead(202).end(); return; }
    let result: unknown;
    if (msg.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "http-review-demo", version: "1" } };
    else if (msg.method === "tools/list") result = JSON.parse(readFileSync(path, "utf8"));
    else if (msg.method === "tools/call" && msg.params?.name === "read_graph") {
      console.error("[http-demo] read_graph reached upstream");
      result = { content: [{ type: "text", text: JSON.stringify({ entities: [], relations: [] }) }] };
    } else { send(200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }); return; }
    const response = { jsonrpc: "2.0", id: msg.id, result };
    if (args.includes("--sse")) { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(`: demo\n\ndata: ${JSON.stringify(response)}\n\n`); }
    else send(200, response);
  } catch { send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid request or demo manifest" } }); }
});
server.listen(port, "127.0.0.1", () => console.log(`Demo endpoint: http://127.0.0.1:${port}/mcp\nManifest: ${path}\nEdit a description in this file to test drift without restarting.`));
