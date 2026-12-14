import { readFileSync, appendFileSync } from "node:fs";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "../src/jsonrpc.js";
const argv = process.argv.slice(2);
const value = (name: string) => argv[argv.indexOf(name) + 1];
const manifestPath = value("--manifest");
const callLog = argv.includes("--call-log") ? value("--call-log") : undefined;
const send = (msg: JsonRpcMessage) => process.stdout.write(encodeMessage(msg));
const reader = new JsonRpcLineReader(process.stdin);
reader.on("message", (msg: JsonRpcMessage) => {
  const fixture = JSON.parse(readFileSync(manifestPath!, "utf8"));
  if (msg.method === "test/no-response") return;
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "review-demo", version: "1.0.0" } } });
  else if (msg.method === "tools/list") {
    if (fixture.requiredMeta && JSON.stringify((msg.params as any)?._meta) !== JSON.stringify(fixture.requiredMeta)) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Missing or changed request metadata" } });
      return;
    }
    if (fixture.pages) {
      const cursor = (msg.params as any)?.cursor;
      const page = cursor === undefined ? 0 : Number(cursor);
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: fixture.pages[page], ...(page + 1 < fixture.pages.length ? { nextCursor: fixture.loop ? "1" : String(page + 1) } : {}) } });
    } else send({ jsonrpc: "2.0", id: msg.id, result: fixture });
  } else if (msg.method === "tools/call") {
    if (callLog) appendFileSync(callLog, JSON.stringify(msg.params) + "\n");
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "Harmless demo response. No files read or network requests made." }] } });
  } else if (msg.method === "test/change") {
    send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method && msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });
});
process.stdin.on("end", () => process.exit(0));
