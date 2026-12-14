import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { httpEndpoint, httpHeaders } from "./httpTransport.js";

// Produces a replacement configuration. It never reads or writes a live IDE config.
export function wrapAntigravity(config: any, serverName: string, dataDir: string, workspace: string) {
  if (!config || typeof config !== "object" || Array.isArray(config) || !config.mcpServers || !Object.hasOwn(config.mcpServers, serverName)) throw new Error("Select an existing mcpServers entry");
  const original = config.mcpServers[serverName];
  const remote = original?.serverUrl ?? original?.url;
  if (!original || (!remote && (typeof original.command !== "string" || !original.command))) throw new Error("Select a stdio command or Streamable HTTP URL entry");
  if (remote && (typeof remote !== "string" || original.command || original.serverUrl && original.url)) throw new Error("Specify one HTTP URL without a command");
  if (remote && original.oauth) throw new Error("Automatic OAuth is not supported; configure HTTP authentication headers instead");
  const endpoint = remote ? httpEndpoint(remote) : undefined;
  if (original.args !== undefined && (!Array.isArray(original.args) || original.args.some((a: any) => typeof a !== "string"))) throw new Error("Server args must be an array of strings");
  const proxyPath = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../dist/src/proxy.js" : "./proxy.js", import.meta.url));
  const originalArgs: string[] = original.args ?? [];
  if (originalArgs.some(a => /[\\/]proxy\.(?:js|ts)$/.test(a)) && (originalArgs.includes("--real-cmd") || originalArgs.includes("--http-url"))) throw new Error("This entry already appears to be wrapped");
  if (!isAbsolute(workspace)) throw new Error("Provide an absolute working-directory path");
  const cwd = typeof original.cwd === "string" ? original.cwd : workspace;
  if (!isAbsolute(cwd) || /\$\{/.test(cwd)) throw new Error("Resolve the original cwd to an absolute path before wrapping");
  const configDigest = createHash("sha256").update(JSON.stringify(original)).digest("hex");
  const next = structuredClone(config);
  next.mcpServers[serverName] = {
    ...original,
    command: process.execPath,
    args: [proxyPath, "--data-dir", dataDir, "--cwd", cwd, "--config-digest", configDigest, "--server-id", serverName, "--real-cmd", original.command, "--", ...originalArgs],
  };
  if (endpoint) {
    const entry = next.mcpServers[serverName];
    delete entry.url; delete entry.serverUrl; delete entry.headers; delete entry.type;
    const headers = httpHeaders(original.headers ?? {});
    entry.args = [proxyPath, "--data-dir", dataDir, "--cwd", cwd, "--config-digest", configDigest, "--server-id", serverName, "--http-url", endpoint];
    if (Object.keys(headers).length) {
      // Credentials stay in the IDE's environment config, not argv or SQLite.
      const envName = "MCP_REVIEW_HTTP_HEADERS";
      if (Object.hasOwn(original.env ?? {}, envName)) throw new Error("MCP_REVIEW_HTTP_HEADERS is reserved by the HTTP wrapper");
      entry.env = { ...(original.env ?? {}), [envName]: JSON.stringify(headers) };
      entry.args.push("--http-headers-env", envName);
    }
  }
  return { config: next, original, replacement: next.mcpServers[serverName], note: "Build with npm run build first. Replace the selected entry; do not keep a second direct entry enabled. Preserve a copy of the original file to restore it." };
}
