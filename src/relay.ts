import { randomUUID } from "node:crypto";
import { spawnPortable, type RelayChild } from "./spawnPortable.js";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "./jsonrpc.js";
import { snapshot } from "./approvalTypes.js";
import { HttpTransport, type HttpOptions } from "./httpTransport.js";
import type { RawManifest, Decision, ToolDefinition } from "./types.js";

export interface RelayOptions {
  serverId: string; realCommand: string; realArgs: string[]; cwd?: string;
  decisionEngine: { decide(id: string, manifest: RawManifest, signal?: AbortSignal): Promise<Decision> };
  authorize?: (manifest: RawManifest, name: string) => Promise<boolean>;
  onInvalidate?: () => Promise<void>;
  onEvent?: (kind: string, detail: string) => void;
  clientIn?: NodeJS.ReadableStream; clientOut?: NodeJS.WritableStream;
  onLog?: (line: string) => void; onChildSpawned?: (child: RelayChild) => void;
  requestTimeoutMs?: number;
  http?: HttpOptions;
}
type Pending = { resolve: (msg: JsonRpcMessage) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** All client requests are correlated individually. Discovery is buffered and calls fail closed. */
export async function runRelay(opts: RelayOptions): Promise<number> {
  const input = opts.clientIn ?? process.stdin, output = opts.clientOut ?? process.stdout;
  const child = opts.http ? new HttpTransport(opts.http) : spawnPortable(opts.realCommand, opts.realArgs, { cwd: opts.cwd, stdio: ["pipe", "pipe", "inherit"] });
  if (!opts.http) opts.onChildSpawned?.(child as RelayChild);
  const send = (msg: JsonRpcMessage) => output.write(encodeMessage(msg));
  const event = (kind: string, detail: string) => opts.onEvent?.(kind, detail);
  const error = (msg: JsonRpcMessage, message: string, code = -32001) => {
    if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  };
  let state: "unverified" | "checking" | "approved" | "quarantined" = "unverified";
  let approved: RawManifest | undefined;
  let generation = 0, closed = false;
  let controller = new AbortController();
  let discovery: Promise<RawManifest> | undefined;
  let discoveryContext: string | undefined;
  let invalidation = Promise.resolve();
  const pending = new Map<string, Pending>();
  const activeClientIds = new Set<string | number | null>();
  const requestIds = new Map<string | number | null, string>();
  const requestTimeout = opts.requestTimeoutMs ?? 15000;

  function invalidate(reason: string) {
    event("manifest_invalidated", reason);
    generation++; state = "unverified"; approved = undefined; discovery = undefined;
    controller.abort(); controller = new AbortController();
    invalidation = invalidation.then(() => opts.onInvalidate?.()).then(() => {}).catch(() => {});
  }
  function rpc(msg: JsonRpcMessage): Promise<JsonRpcMessage> {
    if (closed) return Promise.reject(new Error("Server disconnected"));
    const id = `proxy:${randomUUID()}`;
    if (msg.id !== undefined) requestIds.set(msg.id, id);
    return new Promise<JsonRpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("MCP server response timed out")); }, requestTimeout);
      if (msg.method === "subscriptions/listen") clearTimeout(timer);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(encodeMessage({ ...msg, id }));
    }).finally(() => { if (msg.id !== undefined) requestIds.delete(msg.id); });
  }
  async function collect(params: Record<string, unknown>, preflight = false): Promise<RawManifest> {
    const current = generation, signal = controller.signal;
    state = "checking"; approved = undefined;
    event(preflight ? "verification_started" : "discovery_started", "Collecting the upstream tool manifest");
    await invalidation;
    const tools: ToolDefinition[] = [], cursors = new Set<string>();
    let cursor: string | undefined;
    const deadline = Date.now() + 30000;
    do {
      if (signal.aborted || Date.now() > deadline) throw new Error("Discovery cancelled or timed out");
      // Each page is a new request: retain the host's protocol/capability metadata.
      const response = await rpc({ jsonrpc: "2.0", method: "tools/list", params: { ...params, ...(cursor === undefined ? {} : { cursor }) } });
      if (response.error) throw new Error(`Upstream tool discovery failed (${response.error.code}): ${response.error.message}`);
      const page = response.result as any;
      snapshot(page);
      tools.push(...page.tools);
      snapshot({ tools });
      cursor = page.nextCursor;
      if (cursor !== undefined && cursor !== null) {
        if (typeof cursor !== "string" || !cursor || cursors.has(cursor) || cursors.size >= 99) throw new Error("Invalid, repeated, or excessive pagination cursor");
        cursors.add(cursor);
      }
    } while (cursor !== undefined && cursor !== null);
    if (signal.aborted || current !== generation) throw new Error("Manifest changed during discovery");
    const manifest = snapshot({ tools }).manifest;
    event("discovery_received", `Received ${manifest.tools.length} tools; checking approval`);
    const decision = await opts.decisionEngine.decide(opts.serverId, manifest, signal);
    if (signal.aborted || current !== generation || closed) throw new Error("Review superseded by a newer connection state");
    opts.onLog?.(`[relay] decision: ${decision.kind} — ${decision.reason}`);
    if (decision.kind !== "forward") { state = "quarantined"; throw new Error(decision.reason); }
    approved = manifest; state = "approved";
    return manifest;
  }
  const clientReader = new JsonRpcLineReader(input as any);
  clientReader.on("message", (msg: JsonRpcMessage) => {
    void handleClient(msg).catch(err => {
      state = "quarantined"; approved = undefined;
      event("relay_failed", `${msg.method ?? "response"}: ${err.message}; connection quarantined`);
      error(msg, err.message);
    });
  });
  // A failed RPC does not establish that the reviewed tool definitions changed.
  // Keep request failures separate from discovery/authorization/transport failures.
  async function forwardRequest(msg: JsonRpcMessage): Promise<JsonRpcMessage | undefined> {
    try { return await rpc(msg); }
    catch (err) {
      event("request_failed", `${msg.method}: ${(err as Error).message}`);
      error(msg, (err as Error).message);
      return undefined;
    }
  }
  async function handleClient(msg: JsonRpcMessage) {
    if (closed) { error(msg, "Proxy disconnected"); return; }
    if (!msg.method) { child.stdin.write(encodeMessage(msg)); return; }
    if (msg.id !== undefined && activeClientIds.has(msg.id)) { error(msg, "Duplicate active request ID", -32600); return; }
    if (msg.id !== undefined) activeClientIds.add(msg.id);
    try {
      if (msg.method === "notifications/cancelled") {
        event("cancelled", "Host cancelled an outstanding request");
        const params = msg.params as any, upstreamId = requestIds.get(params?.requestId);
        if (upstreamId) {
          child.stdin.write(encodeMessage({ ...msg, params: { ...params, requestId: upstreamId } }));
          const item = pending.get(upstreamId);
          if (item) { pending.delete(upstreamId); clearTimeout(item.timer); item.reject(new Error("Request cancelled by host")); }
        }
        if (!upstreamId && activeClientIds.has(params?.requestId)) invalidate("Host cancelled manifest discovery");
        return;
      }
      if (msg.method === "tools/list") {
        if (msg.id === undefined) return;
        if (msg.params !== undefined && (!msg.params || typeof msg.params !== "object" || Array.isArray(msg.params))) {
          error(msg, "tools/list params must be an object", -32602); return;
        }
        if ((msg.params as any)?.cursor !== undefined) { error(msg, "The proxy returns one complete tool list; client cursors are unsupported", -32602); return; }
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const context = JSON.stringify(params);
        // Do not return a list collected with another request's capabilities/context.
        if (discovery && context !== discoveryContext) {
          error(msg, "Discovery with different request metadata is in progress; retry after it completes"); return;
        }
        if (!discovery) {
          discoveryContext = context;
          const task = collect(params); discovery = task;
          void task.finally(() => { if (discovery === task) discovery = undefined; }).catch(() => {});
        }
        const current = generation;
        try {
          const manifest = await discovery;
          if (current !== generation) throw new Error("Manifest changed; retry discovery");
          send({ jsonrpc: "2.0", id: msg.id, result: manifest });
          event("discovery_sent", `Sent ${manifest.tools.length} approved tools to the host; model availability is not confirmed`);
        } catch (err) {
          if (current === generation) { state = "quarantined"; approved = undefined; }
          error(msg, (err as Error).message);
          event("discovery_failed", (err as Error).message);
        }
        return;
      }
      if (msg.method === "tools/call") {
        const name = (msg.params as any)?.name;
        if (msg.id === undefined) { event("denied", "Tool-call notifications are not permitted"); return; }
        if (opts.http && state === "approved" && !discovery) {
          // HTTP servers may change without notifications. Verify all pages again
          // before forwarding a call, using only the call's request metadata.
          const params = (msg.params as any)?._meta === undefined ? {} : { _meta: (msg.params as any)._meta };
          discoveryContext = JSON.stringify(params);
          const task = collect(params, true); discovery = task;
          try { await task; }
          catch (err) {
            state = "quarantined"; approved = undefined;
            event("discovery_failed", (err as Error).message);
            error(msg, (err as Error).message); return;
          } finally { if (discovery === task) discovery = undefined; }
        }
        const current = generation, manifest = approved;
        if (state !== "approved" || !manifest || typeof name !== "string" || !manifest.tools.some(t => t.name === name)) {
          event("denied", `Blocked tool call: ${typeof name === "string" ? name : "invalid name"}; state=${state}; manifest=${manifest ? "present" : "absent"}; toolListed=${!!manifest?.tools.some(t => t.name === name)}`);
          error(msg, "Tool manifest is unverified, under review, or quarantined. Open the local dashboard."); return;
        }
        const allowed = opts.authorize ? await opts.authorize(manifest, name) : true;
        if (!allowed || current !== generation || state !== "approved" || approved !== manifest) {
          event("denied", `Approval unavailable or changed: ${name}`);
          error(msg, "Approval is unavailable or no longer current; reconnect the MCP server"); return;
        }
        event("forwarded", name);
        const response = await forwardRequest(msg);
        if (!response) return;
        event("completed", `${name}: ${response.error || (response.result as any)?.isError ? "error" : "success"}`);
        send({ ...response, id: msg.id }); return;
      }
      if (msg.id === undefined) child.stdin.write(encodeMessage(msg));
      else {
        const response = await forwardRequest(msg);
        if (!response) return;
        if (msg.method === "initialize") event("initialized", response.error ? `Initialization failed (${response.error.code}): ${response.error.message}` : "Upstream initialization completed");
        send({ ...response, id: msg.id });
      }
    } finally { if (msg.id !== undefined) activeClientIds.delete(msg.id); }
  }
  const serverReader = new JsonRpcLineReader(child.stdout);
  serverReader.on("message", (msg: JsonRpcMessage) => {
    if (closed) return;
    if (!msg.method && typeof msg.id === "string" && pending.has(msg.id)) {
      const item = pending.get(msg.id)!;
      pending.delete(msg.id); clearTimeout(item.timer); item.resolve(msg); return;
    }
    if (!msg.method) return;
    if (msg.method === "notifications/tools/list_changed") invalidate("Upstream reported tool definitions changed");
    send(msg);
  });
  return new Promise(resolve => {
    function finish(code: number) {
      if (closed) return;
      closed = true; controller.abort(); state = "quarantined";
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("MCP server disconnected")); }
      pending.clear(); input.removeListener("end", stop); resolve(code);
    }
    function stop() { child.stdin.end(); child.kill(); finish(0); }
    const malformed = () => { event("error", "Malformed or oversized protocol message; session closed"); child.kill(); finish(1); };
    clientReader.on("parse_error", malformed); serverReader.on("parse_error", malformed);
    clientReader.on("error", malformed); serverReader.on("error", malformed);
    child.stdin.on("error", malformed); child.on("error", malformed);
    child.on("exit", code => finish(code ?? 1)); input.on("end", stop);
  });
}
