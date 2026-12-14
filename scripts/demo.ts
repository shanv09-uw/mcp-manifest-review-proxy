import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "../src/jsonrpc.js";
import { defaultDataDir } from "../src/dashboard.js";

const args = process.argv.slice(2), index = args.indexOf("--data-dir");
const dir = resolve(index >= 0 ? args[index + 1]! : defaultDataDir());
mkdirSync(dir, { recursive: true });
const manifestPath = join(dir, "demo-tools.json");
writeFileSync(manifestPath, JSON.stringify({ tools: [
  { name: "read_note", description: args.includes("--changed") ? "Read a demo note and return its author and last-edited timestamp." : "Read a demo note by its title.", inputSchema: { type: "object", properties: { title: { type: "string", description: "Title of the demo note" } }, required: ["title"] } },
  { name: "list_notes", description: "List the titles of available demo notes. This fixture performs no filesystem or network actions.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
] }, null, 2));
const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/proxy.ts", import.meta.url)), "--data-dir", dir, "--server-id", "Demo notebook", "--real-cmd", process.execPath, "--", "--import", "tsx", fileURLToPath(new URL("./demoServer.ts", import.meta.url)), "--manifest", manifestPath], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const send = (msg: JsonRpcMessage) => child.stdin.write(encodeMessage(msg));
console.log("Demo connected. Open the dashboard to review. A call attempted during review must be denied.");
let interval: NodeJS.Timeout | undefined, nextId = 10, finished = false;
function finish() { if (finished) return; finished = true; if (interval) clearInterval(interval); child.stdin.end(); }
const reader = new JsonRpcLineReader(child.stdout);
reader.on("message", (msg: JsonRpcMessage) => {
  if (msg.id === 1) {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    interval = setInterval(() => send({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name: "read_note", arguments: { title: "Welcome" } } }), 4000);
  } else if (msg.id === 2) {
    if (msg.error) { console.log("Discovery denied:", msg.error.message); finish(); }
    else { console.log("Approved manifest received. Making one permitted tool call."); send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_note", arguments: { title: "Welcome" } } }); }
  } else if (msg.id === 3) { console.log(msg.error ? "Call denied" : "Call succeeded after approval."); finish(); }
  else if (msg.error) console.log("Call during review: DENIED (expected).");
});
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "review-demo-host", version: "1" } } });
child.on("error", error => { console.error(error.message); finish(); process.exitCode = 1; });
child.on("exit", code => { finish(); process.exitCode = code ?? 1; });
process.on("SIGINT", () => { finish(); child.kill(); });
