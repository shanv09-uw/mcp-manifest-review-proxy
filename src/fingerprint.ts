import { createHash } from "node:crypto";
import type { RawManifest, ToolDefinition, ManifestDiff } from "./types.js";

/**
 * Recursively sort object keys so that two JSON-equivalent objects with
 * different key insertion order produce identical stringified output.
 * Arrays keep their order (schema arrays are order-sensitive); only
 * object key order is canonicalized.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sortedEntries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, canonicalize(v)] as const);
    return Object.fromEntries(sortedEntries);
  }
  return value;
}

/**
 * Normalize a raw tools/list manifest:
 *  - sort tools by name, so two connections returning the same tool
 *    set in a different order fingerprint identically
 *  - canonicalize each tool's JSON (key order, whitespace) so
 *    formatting-only differences don't produce spurious drift
 */
export function normalizeManifest(raw: RawManifest): ToolDefinition[] {
  const tools = [...raw.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return tools.map((t) => canonicalize(t) as ToolDefinition);
}

/** Stable JSON stringification of an already-canonicalized value. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Compute a SHA-256 fingerprint over the normalized manifest.
 * This is what gets compared connection-to-connection to detect drift.
 */
export function computeFingerprint(raw: RawManifest): string {
  const normalized = normalizeManifest(raw);
  const canonical = stableStringify(normalized);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Produce a human-readable diff between two manifests, for the
 * drift-notification UI (Section 4.3 of the design: "diff manifests,
 * notify user" — not just a hash mismatch).
 */
export function diffManifests(oldRaw: RawManifest, newRaw: RawManifest): ManifestDiff {
  const oldTools = new Map(normalizeManifest(oldRaw).map((t) => [t.name, t]));
  const newTools = new Map(normalizeManifest(newRaw).map((t) => [t.name, t]));

  const addedTools = [...newTools.keys()].filter((n) => !oldTools.has(n));
  const removedTools = [...oldTools.keys()].filter((n) => !newTools.has(n));

  const changedTools: ManifestDiff["changedTools"] = [];
  for (const [name, newTool] of newTools) {
    const oldTool = oldTools.get(name);
    if (!oldTool) continue;
    const changedFields: string[] = [];
    const keys = new Set([...Object.keys(oldTool), ...Object.keys(newTool)]);
    for (const key of keys) {
      if (stableStringify((oldTool as any)[key]) !== stableStringify((newTool as any)[key])) {
        changedFields.push(key);
      }
    }
    if (changedFields.length > 0) {
      changedTools.push({ name, changedFields });
    }
  }

  return { addedTools, removedTools, changedTools };
}
