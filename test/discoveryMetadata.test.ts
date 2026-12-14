import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { runRelay } from "../src/relay.js";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "../src/jsonrpc.js";

test("discovery preserves request metadata on every page and waits for approval", async t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-metadata-"));
  const fixture = join(dir, "manifest.json");
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "test-host", version: "1" },
    "com.example/context": "keep-me",
  };
  const tool = { name: "read_graph", description: "Read graph", inputSchema: { type: "object" } };
  writeFileSync(fixture, JSON.stringify({ requiredMeta: meta, pages: [[], [tool]] }));
  const input = new PassThrough(), output = new PassThrough();
  const messages = new Map<unknown, JsonRpcMessage>();
  new JsonRpcLineReader(output).on("message", (msg: JsonRpcMessage) => messages.set(msg.id, msg));
  let review = false;
  let approve!: () => void;
  const approval = new Promise<void>(resolve => { approve = resolve; });
  const completion = runRelay({ serverId: "memory", realCommand: process.execPath,
    realArgs: ["--import", "tsx", fileURLToPath(new URL("../scripts/demoServer.ts", import.meta.url)), "--manifest", fixture],
    clientIn: input, clientOut: output, requestTimeoutMs: 2000,
    decisionEngine: { async decide(_id, manifest) {
      assert.deepEqual(manifest.tools, [tool]); review = true;
      await approval; return { kind: "forward", reason: "Test approval" };
    } },
  });
  t.after(async () => { approve(); input.end(); await completion; rmSync(dir, { recursive: true, force: true }); });
  async function until(predicate: () => boolean) {
    const deadline = Date.now() + 5000;
    while (!predicate()) { assert.ok(Date.now() < deadline, "Timed out"); await delay(10); }
  }
  const send = (id: number, method: string, params: object) => input.write(encodeMessage({ jsonrpc: "2.0", id, method, params }));
  send(1, "tools/list", { _meta: meta });
  await until(() => review || messages.has(1));
  assert.equal(messages.get(1)?.error, undefined, "metadata must reach upstream before review");
  assert.equal(review, true);
  assert.equal(messages.has(1), false, "unapproved manifest must not reach host");
  send(4, "tools/list", { _meta: { ...meta, "com.example/context": "different" } });
  await until(() => messages.has(4));
  assert.match(messages.get(4)?.error?.message ?? "", /different request metadata/);
  send(5, "tools/list", { _meta: meta });
  send(2, "tools/call", { _meta: meta, name: "read_graph" });
  await until(() => messages.has(2));
  assert.ok(messages.get(2)?.error);
  approve();
  await until(() => messages.has(1));
  await until(() => messages.has(5));
  assert.deepEqual(messages.get(1)?.result, { tools: [tool] });
  assert.deepEqual(messages.get(5)?.result, { tools: [tool] });
  send(3, "tools/call", { _meta: meta, name: "read_graph" });
  await until(() => messages.has(3));
  assert.equal(messages.get(3)?.error, undefined);
  send(6, "test/no-response", { _meta: meta });
  await until(() => messages.has(6));
  assert.match(messages.get(6)?.error?.message ?? "", /timed out/);
  send(7, "tools/call", { _meta: meta, name: "read_graph" });
  await until(() => messages.has(7));
  assert.equal(messages.get(7)?.error, undefined, "unrelated request timeout must not revoke manifest approval");
  send(8, "test/change", {});
  await until(() => messages.has(8));
  send(9, "tools/call", { _meta: meta, name: "read_graph" });
  await until(() => messages.has(9));
  assert.ok(messages.get(9)?.error, "actual manifest invalidation must still block calls");
});
