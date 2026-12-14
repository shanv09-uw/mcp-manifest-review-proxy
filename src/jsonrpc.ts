import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";

export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * MCP's stdio transport frames messages as one JSON object per line
 * (newline-delimited JSON), not Content-Length-prefixed like LSP.
 * This reads a byte stream and emits one parsed message per line.
 */
export class JsonRpcLineReader extends EventEmitter {
  private buffer = "";

  constructor(source: Readable) {
    super();
    source.setEncoding("utf8");
    source.on("data", (chunk: string) => this.feed(chunk));
    source.on("end", () => {
      if (this.buffer.trim().length > 0) this.tryParseLine(this.buffer);
      this.emit("end");
    });
    source.on("error", (err) => this.emit("error", err));
  }

  private feed(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > 4 * 1024 * 1024) {
      this.buffer = "";
      this.emit("parse_error", { err: new Error("MCP frame exceeds 4 MiB") });
      return;
    }
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.trim().length > 0) this.tryParseLine(line);
    }
  }

  private tryParseLine(line: string): void {
    try {
      const msg = JSON.parse(line) as JsonRpcMessage;
      if (!msg || Array.isArray(msg) || msg.jsonrpc !== "2.0") throw new Error("Invalid JSON-RPC envelope");
      queueMicrotask(() => this.emit("message", msg));
    } catch (err) {
      this.emit("parse_error", { line, err });
    }
  }
}

/** Serialize a message back to the newline-delimited wire format. */
export function encodeMessage(msg: JsonRpcMessage): string {
  return JSON.stringify(msg) + "\n";
}

export function isToolsListResponse(msg: JsonRpcMessage, pendingId: unknown): boolean {
  return msg.id !== undefined && msg.id === pendingId && msg.result !== undefined && "error" in msg === false;
}
