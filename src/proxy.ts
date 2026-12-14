#!/usr/bin/env node
import { resolve } from "node:path";
import { ApprovalClient } from "./approvalClient.js";
import { defaultDataDir } from "./dashboard.js";
import { runRelay } from "./relay.js";
import { createHash } from "node:crypto";
import { httpEndpoint, httpHeaders } from "./httpTransport.js";

async function main() {
  const argv = process.argv.slice(2), sep = argv.indexOf("--");
  const flags = sep < 0 ? argv : argv.slice(0, sep);
  const value = (key: string) => flags.includes(key) ? flags[flags.indexOf(key) + 1] : undefined;
  const serverId = value("--server-id"), command = value("--real-cmd");
  const endpoint = value("--http-url");
  if (!serverId || (!!command === !!endpoint)) throw new Error("Specify --server-id NAME and exactly one of --real-cmd COMMAND or --http-url URL");
  const headersEnv = value("--http-headers-env");
  if (headersEnv && !endpoint) throw new Error("--http-headers-env requires --http-url");
  if (headersEnv && !process.env[headersEnv]) throw new Error("HTTP headers environment variable is missing");
  const http = endpoint ? { url: httpEndpoint(endpoint), headers: httpHeaders(headersEnv ? JSON.parse(process.env[headersEnv]!) : {}) } : undefined;
  const args = sep < 0 ? [] : argv.slice(sep + 1);
  const cwd = resolve(value("--cwd") ?? process.cwd());
  const client = ApprovalClient.fromDirectory(resolve(value("--data-dir") ?? defaultDataDir()));
  const digest = http ? createHash("sha256").update(JSON.stringify([value("--config-digest"), Object.entries(http.headers).sort()])).digest("hex") : value("--config-digest");
  await client.register({ serverId, command: command ?? "streamable-http", args: http ? [http.url] : args, cwd, configDigest: digest });
  process.stderr.write("[MCP Review] Connected to the local approval dashboard. Tool calls are blocked until approved.\n");
  try {
    process.exitCode = await runRelay({
      serverId, realCommand: command ?? "streamable-http", realArgs: args, cwd, decisionEngine: client, http,
      authorize: (manifest, name) => client.authorize(manifest, name), onInvalidate: () => client.cancel(),
      onEvent: (kind, detail) => { void client.event(kind, detail); },
      onLog: line => process.stderr.write(line + "\n"),
    });
  } finally { await client.close(); }
}
main().catch(err => { process.stderr.write(`[MCP Review] ${err.message}\n`); process.exitCode = 1; });
