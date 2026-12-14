/** Tool definitions are untrusted JSON; preserve all exposed fields for hashing. */
export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
  [key: string]: unknown;
}
export interface RawManifest { tools: ToolDefinition[] }
export type Decision =
  | { kind: "forward"; reason: string }
  | { kind: "block"; reason: string };
export interface ManifestDiff {
  addedTools: string[];
  removedTools: string[];
  changedTools: Array<{ name: string; changedFields: string[] }>;
}
