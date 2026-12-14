import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { JsonRpcLineReader, encodeMessage, type JsonRpcMessage } from "./jsonrpc.js";

export interface HttpOptions { url: string; headers?: Record<string, string>; timeoutMs?: number }
const LIMIT = 4 * 1024 * 1024;
export function httpEndpoint(value: string): string {
  const url = new URL(value);
  if (url.username || url.password || url.hash || url.search) throw new Error("Use an MCP endpoint without credentials, query parameters or a fragment; supply authentication through headers");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("Remote MCP endpoints require HTTPS; HTTP is allowed only on loopback");
  return url.href;
}
export function httpHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("HTTP headers must be a JSON object");
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n]/.test(val)) throw new Error("Invalid HTTP header");
    if (/^(host|origin|content-type|content-length|accept|connection|transfer-encoding|mcp-.*|last-event-id)$/i.test(key)) throw new Error("Transport-owned HTTP headers cannot be overridden");
    result[key.toLowerCase()] = val;
  }
  return result;
}
export function headerValue(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) && value.trim() === value && !/^=\?base64\?.*\?=$/.test(value)
    ? value : `=?base64?${Buffer.from(value).toString("base64")}?=`;
}
function parameterHeaders(schema: any, args: any): Record<string, string> {
  const result: Record<string, string> = {}, names = new Set<string>();
  function visit(node: any, value: any, reachable: boolean, property = false) {
    if (!node || typeof node !== "object") return;
    const name = node["x-mcp-header"];
    if (name !== undefined) {
      if (!reachable || !property || typeof name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || !["string", "integer", "boolean"].includes(node.type) || names.has(name.toLowerCase())) throw new Error("Unsupported or invalid x-mcp-header annotation");
      names.add(name.toLowerCase());
      if (value !== undefined && value !== null) {
        if (node.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== node.type) throw new Error("Invalid header parameter value");
        result[`Mcp-Param-${name}`] = headerValue(String(value));
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "properties" && child && typeof child === "object") {
        for (const [prop, definition] of Object.entries(child)) visit(definition, value?.[prop], reachable, true);
      } else if (child && typeof child === "object") visit(child, undefined, false);
    }
  }
  visit(schema, args, true);
  return result;
}

/** A stream peer for the shared relay. Never retries a POST or follows redirects. */
export class HttpTransport extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  private url: string;
  private extra: Record<string, string>;
  private session?: string;
  private version?: string;
  private schemas = new Map<string, unknown>();
  private closed = false;
  private listening = false;
  private active = new Map<unknown, AbortController>();
  private modernRequests = new Set<unknown>();
  private shutdown = new AbortController();
  constructor(private options: HttpOptions) {
    super();
    this.url = httpEndpoint(options.url);
    this.extra = httpHeaders(options.headers ?? {});
    const reader = new JsonRpcLineReader(this.stdin);
    reader.on("message", (msg: JsonRpcMessage) => { void this.post(msg).catch(() => this.fail()); });
    reader.on("parse_error", () => this.fail());
    reader.on("error", () => this.fail());
  }
  private fail() { if (!this.closed) { this.emit("error", new Error("HTTP transport failed; reconnect to reverify the manifest")); this.kill(); } }
  private headers(msg?: JsonRpcMessage): Record<string, string> {
    const params = msg?.params as any;
    const version = params?._meta?.["io.modelcontextprotocol/protocolVersion"] ?? this.version;
    const headers: Record<string, string> = { ...this.extra, Accept: "application/json, text/event-stream", "Content-Type": "application/json" };
    if (version) headers["MCP-Protocol-Version"] = version;
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    if (msg?.method && version >= "2026-07-28") {
      headers["Mcp-Method"] = msg.method;
      const name = msg.method === "resources/read" ? params?.uri : ["tools/call", "prompts/get"].includes(msg.method) ? params?.name : undefined;
      if (typeof name === "string") headers["Mcp-Name"] = headerValue(name);
      if (msg.method === "tools/call") Object.assign(headers, parameterHeaders(this.schemas.get(params?.name), params?.arguments));
    }
    return headers;
  }
  private receive(value: unknown, request?: JsonRpcMessage, httpOK = true): boolean {
    const msg = value as JsonRpcMessage;
    if (!msg || Array.isArray(msg) || msg.jsonrpc !== "2.0") throw new Error("Invalid HTTP JSON-RPC message");
    const response = !msg.method && msg.id !== undefined;
    if (response && (!request || msg.id !== request.id)) throw new Error("Unexpected HTTP response ID");
    if (!httpOK && (!response || !msg.error)) throw new Error("HTTP failure without a JSON-RPC error");
    if (request?.method === "initialize" && response && !msg.error) {
      this.version = (msg.result as any)?.protocolVersion;
    }
    if (request?.method === "tools/list" && response && !msg.error) {
      if (!(request.params as any)?.cursor) this.schemas.clear();
      for (const tool of (msg.result as any)?.tools ?? []) {
        if ((request.params as any)?._meta?.["io.modelcontextprotocol/protocolVersion"] >= "2026-07-28") parameterHeaders(tool.inputSchema, undefined);
        this.schemas.set(tool.name, tool.inputSchema);
      }
    }
    this.stdout.write(encodeMessage(msg));
    return response;
  }
  private async consume(response: Response, request?: JsonRpcMessage): Promise<void> {
    const type = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (!response.body) throw new Error("Empty HTTP response");
    if (type !== "application/json" && type !== "text/event-stream") throw new Error("Unsupported HTTP content type");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "", data: string[] = [], dataSize = 0, matched = false;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        if (Buffer.byteLength(buffer) > LIMIT) throw new Error("HTTP frame too large");
        if (type === "application/json") continue;
        let index: number;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, ""); buffer = buffer.slice(index + 1);
          if (line === "") {
            if (data.length && data.join("\n").trim()) matched = this.receive(JSON.parse(data.join("\n")), request, response.ok) || matched;
            data = []; dataSize = 0;
            if (matched) return;
          } else if (line.startsWith("data:")) {
            const value = line.slice(5).replace(/^ /, ""); dataSize += Buffer.byteLength(value);
            if (dataSize > LIMIT) throw new Error("SSE event too large");
            data.push(value);
          }
        }
      }
      if (type === "application/json") matched = this.receive(JSON.parse(buffer), request, response.ok);
      if (!matched) throw new Error("HTTP stream ended before a response; reconnect required");
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  private async post(msg: JsonRpcMessage) {
    if (this.closed) return;
    const modern = (msg.params as any)?._meta?.["io.modelcontextprotocol/protocolVersion"] >= "2026-07-28";
    if (msg.method === "notifications/cancelled") {
      const target = this.active.get((msg.params as any)?.requestId);
      if (target && this.modernRequests.has((msg.params as any)?.requestId)) { target.abort(); return; }
    }
    const controller = new AbortController();
    const key = msg.id ?? Symbol(); this.active.set(key, controller);
    if (modern) this.modernRequests.add(key);
    // Subscription streams intentionally remain open; ordinary requests are bounded.
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15000);
    try {
      const response = await fetch(this.url, { method: "POST", headers: this.headers(msg), body: JSON.stringify(msg), redirect: "manual",
        signal: AbortSignal.any([controller.signal, this.shutdown.signal]) });
      if (msg.method === "subscriptions/listen" && response.ok) clearTimeout(timer);
      if (response.status >= 300 && response.status < 400) throw new Error("HTTP redirects are disabled");
      if (this.session && response.status === 404) throw new Error("HTTP session expired");
      const session = response.headers.get("mcp-session-id");
      if (session && msg.method === "initialize" && response.ok) {
        if (!/^[\x21-\x7e]+$/.test(session)) throw new Error("Invalid HTTP session ID");
        this.session = session;
      }
      if (response.status === 202 && msg.id === undefined) {
        await response.body?.cancel();
        if (msg.method === "notifications/initialized" && !this.listening) { this.listening = true; void this.listen().catch(() => this.fail()); }
        return;
      }
      // Preserve JSON-RPC error bodies for host version negotiation, but never treat
      // an HTTP authentication/transport error as a successful tool result.
      if (!response.ok && ![400, 404, 405].includes(response.status)) throw new Error("HTTP request rejected");
      await this.consume(response, msg);
    } catch (err) {
      if (!this.closed && controller.signal.aborted && msg.method === "subscriptions/listen") return;
      throw err;
    } finally { clearTimeout(timer); this.active.delete(key); this.modernRequests.delete(key); }
  }
  private async listen() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15000);
    try {
      const response = await fetch(this.url, { headers: { ...this.headers(), Accept: "text/event-stream" }, redirect: "manual", signal: AbortSignal.any([controller.signal, this.shutdown.signal]) });
      clearTimeout(timer);
      if (response.status === 405) { await response.body?.cancel(); return; }
      if (!response.ok) throw new Error("HTTP notification stream unavailable");
      await this.consume(response);
    } finally { clearTimeout(timer); }
  }
  kill(): boolean {
    if (this.closed) return false;
    this.closed = true; this.shutdown.abort(); this.stdout.end();
    if (this.session) void fetch(this.url, { method: "DELETE", headers: this.headers(), redirect: "manual", signal: AbortSignal.timeout(2000) }).then(r => r.body?.cancel()).catch(() => {});
    this.emit("exit", 0); return true;
  }
}
