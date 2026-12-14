import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ApprovalStore } from "./approvalStore.js";
import { wrapAntigravity } from "./antigravity.js";
import { WolfAdvisor, defaultWolfOptions, type WolfOptions } from './wolfAdvisor.js';

export interface Runtime { url: string; proxyToken: string; pid: number }
export const defaultDataDir = () => resolve(process.env.MCP_GUARD_DATA_DIR ?? join(homedir(), ".mcp-rugpull-proxy"));
const secret = () => randomBytes(32).toString("hex");
function matches(a: string, b: string) { const aa = Buffer.from(a), bb = Buffer.from(b); return aa.length === bb.length && timingSafeEqual(aa, bb); }
async function body(req: IncomingMessage): Promise<any> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("Expected application/json");
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export async function startDashboard(options: { dataDir: string; port?: number; persistRuntime?: boolean; wolf?: WolfOptions }) {
  const dataDir = resolve(options.dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lockPath = join(dataDir, "dashboard.lock");
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, "utf8"));
    let running = false;
    try { process.kill(pid, 0); running = true; } catch {}
    if (running) throw new Error("A dashboard already owns this data directory");
    unlinkSync(lockPath);
  }
  writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
  const store = new ApprovalStore(join(dataDir, "approvals-v1.sqlite"));
  const wolf=options.wolf?new WolfAdvisor(options.wolf):undefined;
  const proxyToken = secret(), uiToken = secret();
  let origin = "";
  const staticRoot = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../web/" : "../../web/", import.meta.url));
  const send = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) { send(res, 403, { error: "Invalid local origin" }); return; }
    const path = new URL(req.url ?? "/", origin).pathname;
    const isProxy = path.startsWith("/proxy/");
    if (path.startsWith("/api/") || isProxy) {
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (!matches(token, isProxy ? proxyToken : uiToken)) { send(res, 401, { error: "Unlock the dashboard using the link printed by the local service" }); return; }
    }
    try {
      if (req.method === "GET" && path === "/api/state") { send(res, 200, { ...store.state(), dataDir }); return; }
      if (req.method === "POST") {
        const b = await body(req);
        if (path === "/api/decision") { store.decide(b.reviewId, b.fingerprint, b.action); send(res, 200, { ok: true }); return; }
        if (path === "/api/antigravity") { send(res, 200, wrapAntigravity(b.config, b.serverName, dataDir, b.workspace)); return; }
        if (path === "/proxy/register") { send(res, 200, { sessionId: store.register(b.config) }); return; }
          if (path === "/proxy/heartbeat") { store.heartbeat(b.sessionId); send(res, 200, { ok: true }); return; }
        if (path === "/proxy/observe") {
          const observation=store.observe(b.sessionId,b.manifest,120000,b.epoch??0);
          if(observation.reviewId){
            const captured=store.reviewSnapshot(observation.reviewId)!;
            if(wolf)wolf.submit(captured.manifest,captured.fingerprint,result=>store.saveAdvisory(observation.reviewId,captured.fingerprint,result));
            else store.saveAdvisory(observation.reviewId,captured.fingerprint,{status:'unavailable',message:'Wolf advisory analysis is disabled.'});
          }
          send(res,200,observation);return;
        }
        if (path === "/proxy/status") { send(res, 200, store.status(b.sessionId, b.reviewId)); return; }
        if (path === "/proxy/authorize") { send(res, 200, { allowed: store.authorize(b.sessionId, b.fingerprint, b.name) }); return; }
        if (path === "/proxy/cancel") { store.cancel(b.sessionId, b.epoch); send(res, 200, { ok: true }); return; }
        if (path === "/proxy/close") { store.disconnect(b.sessionId); send(res, 200, { ok: true }); return; }
        if (path === "/proxy/event") { store.event(b.sessionId, b.kind, b.detail); send(res, 200, { ok: true }); return; }
      }
      if (req.method === "GET" && ["/", "/app.js", "/diff.js", "/style.css", "/advisory.css"].includes(path)) {
        const file = path === "/" ? "index.html" : path.slice(1);
        res.setHeader("Content-Type", file.endsWith("html") ? "text/html; charset=utf-8" : file.endsWith("css") ? "text/css" : "text/javascript");
        res.end(readFileSync(join(staticRoot, file))); return;
      }
      send(res, 404, { error: "Not found" });
    } catch (error) { send(res, 400, { error: error instanceof Error ? error.message : "Request failed" }); }
  });
  server.requestTimeout = 10000;
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(options.port ?? 4317, "127.0.0.1", done); }).catch(error => { wolf?.close();store.close(); unlinkSync(lockPath); throw error; });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local address");
  origin = `http://127.0.0.1:${address.port}`;
  const runtime: Runtime = { url: origin, proxyToken, pid: process.pid };
  const runtimePath = join(dataDir, "runtime.json");
  if (options.persistRuntime !== false) writeFileSync(runtimePath, JSON.stringify(runtime), { mode: 0o600 });
  return {
    url: origin, uiToken, runtime, store,
    close: async () => {
      wolf?.close();
      await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
      store.close();
      if (options.persistRuntime !== false && existsSync(runtimePath)) unlinkSync(runtimePath);
      if (existsSync(lockPath)) unlinkSync(lockPath);
    },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const port = Number(value("--port") ?? 4317);
  startDashboard({ dataDir: value("--data-dir") ?? defaultDataDir(), port, wolf:args.includes('--no-wolf')?undefined:defaultWolfOptions() }).then(app => {
    console.log(`MCP Review is ready. Open this private local link:\n${app.url}/#token=${app.uiToken}\nKeep this terminal running. Closing the browser never approves requests.`);
    let closing = false;
    const close = () => { if (!closing) { closing = true; void app.close().then(() => process.exit(0)); } };
    process.on("SIGINT", close); process.on("SIGTERM", close);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
