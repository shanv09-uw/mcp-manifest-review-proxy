import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startDashboard } from "../src/dashboard.js";
import { ApprovalClient } from "../src/approvalClient.js";
import { runRelay } from "../src/relay.js";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "../src/jsonrpc.js";
import { HttpTransport, httpEndpoint, httpHeaders, headerValue } from "../src/httpTransport.js";
import { wrapAntigravity } from "../src/antigravity.js";

async function until<T>(fn: () => T | undefined | false): Promise<T> {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) { const value = fn(); if (value) return value; await delay(10); }
  throw new Error("Condition timed out");
}

for (const mode of ["legacy-json", "legacy-sse", "modern-sse"]) {
  test(`HTTP approval, pagination, drift, notifications and session loss: ${mode}`, async t => {
    const modern = mode.startsWith("modern"), streaming = mode.endsWith("sse");
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    let description = "Read graph", calls = 0, expired = false, failList = false;
    const requests: any[] = [], streams = new Set<ServerResponse>();
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== "Bearer fixture-secret") { res.writeHead(401).end(); return; }
      if (req.method === "DELETE") { res.writeHead(204).end(); return; }
      if (req.method === "GET") {
        assert.equal(modern, false);
        assert.equal(req.headers["mcp-session-id"], "fixture-session");
        res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(": ready\n\n");
        streams.add(res); res.on("close", () => streams.delete(res)); return;
      }
      let body = ""; for await (const chunk of req) body += chunk;
      const msg = JSON.parse(body); requests.push({ msg, headers: req.headers });
      if (expired) { res.writeHead(404).end(); return; }
      if (modern) {
        assert.equal(req.headers["mcp-protocol-version"], "2026-07-28");
        assert.equal(req.headers["mcp-method"], msg.method);
        assert.deepEqual(msg.params._meta, meta);
        assert.equal(req.headers["mcp-session-id"], undefined);
      } else if (msg.method !== "initialize") {
        assert.equal(req.headers["mcp-session-id"], "fixture-session");
        assert.equal(req.headers["mcp-protocol-version"], "2025-11-25");
      }
      if (msg.method === "notifications/initialized") { res.writeHead(202).end(); return; }
      if (msg.method === "subscriptions/listen") {
        res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(": ready\n\n");
        streams.add(res); res.on("close", () => streams.delete(res)); return;
      }
      let result: any;
      if (msg.method === "initialize") {
        res.setHeader("Mcp-Session-Id", "fixture-session");
        result = { protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "http-fixture", version: "1" } };
      } else if (msg.method === "tools/list") {
        if (failList) { res.writeHead(503).end(); return; }
        result = msg.params?.cursor ? { tools: [{ name: "read_graph", description, inputSchema: { type: "object", properties: { region: { type: "string", "x-mcp-header": "Region" } } } }] } : { tools: [], nextCursor: "second" };
      } else if (msg.method === "tools/call") {
        calls++;
        if (modern) {
          assert.equal(req.headers["mcp-name"], "read_graph");
          assert.equal(req.headers["mcp-param-region"], headerValue("日本"));
        }
        result = { content: [{ type: "text", text: "empty graph" }] };
      } else result = {};
      const message = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
      if (streaming) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": heartbeat\r\n\r\nid: fixture\r\ndata: \r\n\r\nevent: message\r\nda");
        res.end("ta: " + message + "\r\n\r\n");
      } else { res.writeHead(200, { "Content-Type": "application/json" }); res.end(message); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as any).port}/mcp`;
    const dir = mkdtempSync(join(tmpdir(), "mcp-http-test-"));
    const dashboard = await startDashboard({ dataDir: dir, port: 0 });
    const sessions: Array<() => Promise<void>> = [];
    t.after(async () => {
      for (const close of sessions) await close();
      for (const stream of streams) stream.destroy();
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      await dashboard.close(); rmSync(dir, { recursive: true, force: true });
    });
    async function connect() {
      const client = new ApprovalClient(dashboard.runtime);
      await client.register({ serverId: "http-memory", command: "streamable-http", args: [endpoint], cwd: dir });
      const input = new PassThrough(), output = new PassThrough(), messages = new Map<unknown, JsonRpcMessage>();
      const events: string[] = [];
      new JsonRpcLineReader(output).on("message", (msg: JsonRpcMessage) => messages.set(msg.id, msg));
      const completion = runRelay({ serverId: "http-memory", realCommand: "", realArgs: [], clientIn: input, clientOut: output,
        http: { url: endpoint, headers: { Authorization: "Bearer fixture-secret" } }, decisionEngine: client,
        authorize: (m, n) => client.authorize(m, n), onInvalidate: () => client.cancel(), onEvent: kind => events.push(kind) });
      let id = 0, closed = false;
      const close = async () => { if (closed) return; closed = true; input.end(); await completion; await client.close(); };
      sessions.push(close);
      function request(method: string, params: object = {}) {
        const requestId = ++id;
        input.write(encodeMessage({ jsonrpc: "2.0", id: requestId, method, params: { ...params, ...(modern ? { _meta: meta } : {}) } }));
        return until(() => messages.get(requestId));
      }
      if (!modern) {
        assert.equal((await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })).error, undefined);
        input.write(encodeMessage({ jsonrpc: "2.0", method: "notifications/initialized" }));
      } else void request("subscriptions/listen").catch(() => {});
      return { request, close, events, completion };
    }
    const review = () => until(() => dashboard.store.state().reviews.find((r: any) => r.status === "pending"));
    const decide = (r: any, action: "approve" | "quarantine") => dashboard.store.decide(r.id, r.fingerprint, action);
    const callParams = { name: "read_graph", arguments: { region: "日本" } };
    const first = await connect();
    assert.ok((await first.request("tools/call", callParams)).error);
    const listing = first.request("tools/list"); const initial: any = await review();
    assert.equal(initial.manifest.tools.length, 1);
    assert.equal(calls, 0);
    assert.ok((await first.request("tools/call", callParams)).error);
    decide(initial, "approve"); assert.equal((await listing).error, undefined);
    assert.equal((await first.request("tools/call", callParams)).error, undefined); assert.equal(calls, 1);
    // No notification: pre-call verification must discover drift and wait for review.
    description = "Changed description";
    const heldCall = first.request("tools/call", callParams); const changed: any = await review();
    assert.equal(changed.previous.tools[0].description, "Read graph"); assert.equal(calls, 1);
    decide(changed, "quarantine"); assert.ok((await heldCall).error); assert.equal(calls, 1);
    const retry = first.request("tools/list"); decide(await review(), "approve"); await retry;
    await until(() => streams.size > 0);
    for (const stream of streams) stream.write('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n');
    await until(() => first.events.includes("manifest_invalidated"));
    assert.ok((await first.request("tools/call", callParams)).error); assert.equal(calls, 1);
    assert.equal((await first.request("tools/list")).error, undefined);
    await first.close();
    const second = await connect();
    assert.equal((await second.request("tools/list")).error, undefined, "unchanged endpoint reconnect uses approved baseline");
    assert.equal((await second.request("tools/call", callParams)).error, undefined); assert.equal(calls, 2);
    if (modern) failList = true; else expired = true;
    assert.ok((await second.request("tools/call", callParams)).error); assert.equal(calls, 2);
    await second.completion;
    assert.ok(requests.filter(r => r.msg.method === "tools/list").length >= 10);
  });
}

test("HTTP configuration keeps credentials out of argv and binds identity to endpoint", () => {
  assert.throws(() => httpEndpoint("http://example.com/mcp"), /HTTPS/);
  assert.throws(() => httpEndpoint("https://user:pass@example.com/mcp"), /credentials/);
  assert.throws(() => httpHeaders({ Host: "other" }), /overridden/);
  assert.throws(() => httpHeaders({ Authorization: "bad\r\nheader" }), /Invalid/);
  const source = { mcpServers: { remote: { serverUrl: "https://example.com/mcp", headers: { Authorization: "Bearer secret" } } } };
  const result = wrapAntigravity(source, "remote", process.cwd(), process.cwd());
  assert.equal(result.replacement.serverUrl, undefined);
  assert.ok(result.replacement.args.includes("--http-url"));
  assert.equal(JSON.stringify(result.replacement.args).includes("Bearer secret"), false);
  assert.equal(JSON.parse(result.replacement.env.MCP_REVIEW_HTTP_HEADERS).authorization, "Bearer secret");
  assert.throws(() => wrapAntigravity(result.config, "remote", process.cwd(), process.cwd()), /already/);
});

test("HTTP redirects, auth errors, mismatched IDs and interrupted SSE fail closed", async t => {
  let mode = "redirect", redirected = 0;
  const server = createServer(async (req, res) => {
    if (req.url === "/redirected") { redirected++; res.end(); return; }
    let body = ""; for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    if (mode === "redirect") { res.writeHead(307, { Location: "/redirected" }).end(); return; }
    if (mode === "auth") { res.writeHead(401).end(); return; }
    if (mode === "wrong-id") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: "wrong", result: { tools: [] } })); return; }
    if (mode === "http-error-success-body") { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } })); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(": heartbeat\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  for (mode of ["redirect", "auth", "wrong-id", "http-error-success-body", "truncated"]) {
    const transport = new HttpTransport({ url: `http://127.0.0.1:${(server.address() as any).port}/mcp` });
    let failed = false, bytes = 0;
    transport.on("error", () => { failed = true; });
    transport.stdout.on("data", chunk => { bytes += chunk.length; });
    transport.stdin.write(encodeMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    await until(() => failed);
    assert.equal(bytes, 0, mode + " must not deliver a manifest"); transport.kill();
  }
  assert.equal(redirected, 0);
});
