import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { startDashboard } from "../src/dashboard.js";
import { ApprovalStore } from "../src/approvalStore.js";
import { ApprovalClient } from "../src/approvalClient.js";
import { runRelay } from "../src/relay.js";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "../src/jsonrpc.js";
import { wrapAntigravity } from "../src/antigravity.js";

const manifest = (description = "Read a note") => ({ tools: [{ name: "read_note", description, inputSchema: { type: "object", properties: {} } }] });
const config = { serverId: "notes", command: "node", args: ["server.js"], cwd: process.cwd() };
async function until<T>(fn: () => T | undefined | false, timeout = 5000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = fn(); if (value) return value; await delay(20); }
  throw new Error("Condition did not become true");
}

test("explicit baselines, rejection history, identity binding, generations and stale approvals", () => {
  const store = new ApprovalStore(":memory:");
  try {
    const id = store.register(config), first = store.observe(id, manifest());
    assert.equal(first.status, "pending");
    assert.equal(store.authorize(id, first.fingerprint, "read_note"), false);
    assert.throws(() => store.decide(first.reviewId, "wrong", "approve"));
    store.decide(first.reviewId, first.fingerprint, "approve");
    assert.equal(store.authorize(id, first.fingerprint, "read_note"), true);
    assert.equal(store.authorize(id, first.fingerprint, "unknown"), false);
    const changed = store.observe(id, manifest("New description"));
    store.decide(changed.reviewId, changed.fingerprint, "quarantine");
    assert.equal(store.state().baselines[0].fingerprint, first.fingerprint);
    const again = store.observe(id, manifest("New description"));
    assert.equal(again.status, "pending");
    assert.equal(store.state().reviews.find((r: any) => r.id === again.reviewId).previous.tools[0].description, "Read a note");
    const sibling = store.register(config), siblingReview = store.observe(sibling, manifest("Other version"));
    store.decide(again.reviewId, again.fingerprint, "approve");
    assert.throws(() => store.decide(siblingReview.reviewId, siblingReview.fingerprint, "approve"));
    const anotherCommand = store.register({ ...config, command: "other-node" });
    assert.equal(store.observe(anotherCommand, manifest("New description")).status, "pending");
    store.cancel(id, 2);
    assert.throws(() => store.observe(id, manifest(), 120000, 1), /stale/);
    const expires = store.observe(id, manifest(), -1, 2);
    assert.equal(store.status(id, expires.reviewId).status, "expired");
    assert.throws(() => store.decide(expires.reviewId, expires.fingerprint, "approve"));
  } finally { store.close(); }
});

test("dashboard binds loopback, separates browser/proxy authority, rejects foreign origins, and previews configuration", async t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ui-test-"));
  const app = await startDashboard({ dataDir: dir, port: 0 });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal((await fetch(app.url + "/")).status, 200);
  assert.equal((await fetch(app.url + "/api/state")).status, 401);
  assert.equal((await fetch(app.url + "/api/state", { headers: { Authorization: "Bearer " + app.runtime.proxyToken } })).status, 401);
  assert.equal((await fetch(app.url + "/api/state", { headers: { Authorization: "Bearer " + app.uiToken, Origin: "https://foreign.example" } })).status, 403);
  const auth = { Authorization: "Bearer " + app.uiToken, "Content-Type": "application/json" };
  assert.equal((await fetch(app.url + "/proxy/register", { method: "POST", headers: auth, body: JSON.stringify({ config }) })).status, 401);
  const original = { mcpServers: { notes: { command: "node", args: ["server.js"], env: { TOKEN: "${TOKEN}" }, disabled: false }, other: { command: "python" } } };
  const response = await fetch(app.url + "/api/antigravity", { method: "POST", headers: auth, body: JSON.stringify({ config: original, serverName: "notes", workspace: process.cwd() }) });
  assert.equal(response.status, 200);
  const wrapped = await response.json() as any;
  assert.deepEqual(wrapped.config.mcpServers.other, original.mcpServers.other);
  assert.deepEqual(wrapped.replacement.env, original.mcpServers.notes.env);
  assert.match(wrapped.replacement.args[0], /dist[\\/]src[\\/]proxy.js$/);
  assert.throws(() => wrapAntigravity(wrapped.config, "notes", dir, process.cwd()), /already/);
  assert.ok(wrapAntigravity({ mcpServers: { remote: { url: "https://example.com/mcp" } } }, "remote", dir, process.cwd()).replacement.args.includes("--http-url"));
});

test("real stdio + HTTP review: cached calls stay blocked; pagination, reconnect, drift, change notification and service loss", async t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-flow-test-")), fixture = join(dir, "manifest.json"), calls = join(dir, "calls.log");
  const app = await startDashboard({ dataDir: dir, port: 0 });
  let serviceClosed = false;
  const sessions: Array<{ close(): Promise<void> }> = [];
  t.after(async () => { for (const session of sessions) await session.close(); if (!serviceClosed) await app.close(); rmSync(dir, { recursive: true, force: true }); });
  writeFileSync(fixture, JSON.stringify({ pages: [[], manifest().tools] }));
  const serverArgs = ["--import", "tsx", fileURLToPath(new URL("../scripts/demoServer.ts", import.meta.url)), "--manifest", fixture, "--call-log", calls];
  const launch = { ...config, command: process.execPath, args: serverArgs };
  async function connect() {
    const client = new ApprovalClient(app.runtime); await client.register(launch);
    const input = new PassThrough(), output = new PassThrough();
    const messages = new Map<any, JsonRpcMessage>();
    new JsonRpcLineReader(output).on("message", (msg: JsonRpcMessage) => messages.set(msg.id, msg));
    let closed = false, id = 0;
    const completion = runRelay({ serverId: "notes", realCommand: launch.command, realArgs: serverArgs, decisionEngine: client, clientIn: input, clientOut: output,
      authorize: (m, n) => client.authorize(m, n), onInvalidate: () => client.cancel(), requestTimeoutMs: 2000 });
    const request = (method: string, params = {}) => {
      const requestId = ++id;
      input.write(encodeMessage({ jsonrpc: "2.0", id: requestId, method, params }));
      return until(() => messages.get(requestId), 10000);
    };
    const session = { request, messages, close: async () => { if (closed) return; closed = true; input.end(); await completion; await client.close(); } };
    sessions.push(session);
    await request("initialize", { protocolVersion: "2025-06-18" });
    input.write(encodeMessage({ jsonrpc: "2.0", method: "notifications/initialized" }));
    return session;
  }
  const review = () => until(() => app.store.state().reviews.find((r: any) => r.status === "pending"));
  async function decide(r: any, action: string) {
    const response = await fetch(app.url + "/api/decision", { method: "POST", headers: { Authorization: "Bearer " + app.uiToken, "Content-Type": "application/json" }, body: JSON.stringify({ reviewId: r.id, fingerprint: r.fingerprint, action }) });
    assert.equal(response.status, 200);
  }
  const first = await connect();
  assert.ok((await first.request("tools/call", { name: "read_note" })).error);
  const listing = first.request("tools/list"), concurrent = first.request("tools/list");
  const initialReview: any = await review();
  assert.equal(initialReview.manifest.tools.length, 1);
  assert.ok((await first.request("tools/call", { name: "read_note" })).error);
  assert.equal(existsSync(calls), false, "denied calls must never reach the server");
  await decide(initialReview, "approve");
  assert.equal((await listing).error, undefined);
  assert.equal((await concurrent).error, undefined);
  assert.equal((await first.request("tools/call", { name: "read_note" })).error, undefined);
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1);
  assert.ok((await first.request("tools/call", { name: "not_approved" })).error);
  await first.close();
  const next = await connect();
  assert.equal((await next.request("tools/list")).error, undefined, "unchanged reconnect is silent");
  writeFileSync(fixture, JSON.stringify(manifest("A changed description")));
  await next.request("test/change");
  assert.ok((await next.request("tools/call", { name: "read_note" })).error);
  const changedListing = next.request("tools/list");
  const changed: any = await review();
  assert.equal(changed.previous.tools[0].description, "Read a note");
  await decide(changed, "quarantine");
  assert.ok((await changedListing).error);
  assert.ok((await next.request("tools/call", { name: "read_note" })).error);
  const freshListing = next.request("tools/list");
  const fresh: any = await review(); await decide(fresh, "approve"); await freshListing;
  await app.close(); serviceClosed = true;
  assert.ok((await next.request("tools/call", { name: "read_note" })).error, "service loss must fail closed");
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1);
});

test("approval history survives restart, pending reviews do not", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-store-test-")), path = join(dir, "store.sqlite");
  let store = new ApprovalStore(path);
  const id = store.register(config), first = store.observe(id, manifest());
  store.decide(first.reviewId, first.fingerprint, "approve");
  store.observe(id, manifest("Changed")); store.close();
  store = new ApprovalStore(path);
  try {
    assert.equal(store.state().baselines.length, 1);
    assert.equal(store.state().reviews.some((r: any) => r.status === "pending"), false);
    const reconnect = store.register(config);
    assert.equal(store.observe(reconnect, manifest()).status, "approved");
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
