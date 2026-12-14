import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { computeFingerprint } from "./fingerprint.js";
import type { Runtime } from "./dashboard.js";
import type { ServerConfig } from "./approvalTypes.js";
import type { Decision, RawManifest } from "./types.js";

export class ApprovalClient {
  private sessionId = "";
  private epoch = 0;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  constructor(private runtime: Runtime) {
    const url = new URL(runtime.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/" || url.username || url.password) throw new Error("Approval service must be on loopback");
  }
  static fromDirectory(dir: string) {
    try { return new ApprovalClient(JSON.parse(readFileSync(join(dir, "runtime.json"), "utf8"))); }
    catch { throw new Error("Start the local dashboard first (npm run dashboard). No MCP calls were enabled."); }
  }
  async request(path: string, data: object, signal?: AbortSignal): Promise<any> {
    const response = await fetch(this.runtime.url + "/proxy/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.runtime.proxyToken}` },
      body: JSON.stringify({ sessionId: this.sessionId, ...data }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Approval service unavailable or session expired; reconnect the MCP server");
    return response.json();
  }
  async register(config: ServerConfig) {
    this.sessionId = (await this.request("register", { config })).sessionId;
    await this.request("heartbeat", {});
    this.heartbeatTimer = setInterval(() => { void this.request("heartbeat", {}).catch(() => {}); }, 2000);
    this.heartbeatTimer.unref();
  }
  async decide(_id: string, manifest: RawManifest, signal?: AbortSignal): Promise<Decision> {
    try {
      let result = await this.request("observe", { manifest, epoch: this.epoch }, signal);
      const reviewId = result.reviewId;
      const deadline = Date.now() + 120000;
      while (result.status === "pending" && Date.now() < deadline) {
        await delay(350, undefined, { signal });
        result = await this.request("status", { reviewId }, signal);
      }
      if (result.status === "approved" && result.fingerprint === computeFingerprint(manifest)) return { kind: "forward", reason: "Explicitly approved manifest" };
      return { kind: "block", reason: "Manifest quarantined, expired, or superseded. Review in the dashboard and reconnect." };
    } catch { return { kind: "block", reason: "Approval unavailable or cancelled. Calls remain blocked." }; }
  }
  async authorize(manifest: RawManifest, name: string) {
    try { return (await this.request("authorize", { fingerprint: computeFingerprint(manifest), name })).allowed === true; }
    catch { return false; }
  }
  async cancel() { this.epoch++; await this.request("cancel", { epoch: this.epoch }).catch(() => {}); }
  async event(kind: string, detail: string) { await this.request("event", { kind, detail }).catch(() => {}); }
  async close() { clearInterval(this.heartbeatTimer); await this.request("close", {}).catch(() => {}); }
}
