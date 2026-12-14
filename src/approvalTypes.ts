import { createHash } from "node:crypto";
import { computeFingerprint, normalizeManifest } from "./fingerprint.js";
import type { RawManifest } from "./types.js";

export interface ServerConfig {
  serverId: string;
  command: string;
  args: string[];
  cwd: string;
  // Includes configured environment/settings, without storing their values here.
  configDigest?: string;
}
export interface Snapshot { manifest: RawManifest; fingerprint: string }
export function configurationKey(config: ServerConfig): string {
  return createHash("sha256").update(JSON.stringify([
    "configuration-v1", config.serverId, config.command, config.args, config.cwd, config.configDigest ?? "",
  ])).digest("hex");
}
export function snapshot(value: unknown): Snapshot {
  if (!value || typeof value !== "object" || !Array.isArray((value as RawManifest).tools)) throw new Error("Expected a tools array");
  const raw = value as RawManifest;
  if (raw.tools.length > 5000 || Buffer.byteLength(JSON.stringify(raw)) > 2 * 1024 * 1024) throw new Error("Manifest exceeds the 5,000 tool / 2 MiB review limit");
  const names = new Set<string>();
  for (const tool of raw.tools) {
    if (!tool || typeof tool !== "object" || typeof tool.name !== "string" || !tool.name || names.has(tool.name)) throw new Error("Tool names must be nonempty and unique");
    if (tool.description !== undefined && typeof tool.description !== "string") throw new Error("Invalid tool description");
    if (!tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) throw new Error("Tool inputSchema must be an object");
    names.add(tool.name);
  }
  const manifest = { tools: normalizeManifest(raw) };
  return { manifest, fingerprint: computeFingerprint(manifest) };
}
