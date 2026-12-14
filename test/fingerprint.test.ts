import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFingerprint, diffManifests } from "../src/fingerprint.js";
import type { RawManifest } from "../src/types.js";

test("fingerprint is stable under tool reordering", () => {
  const a: RawManifest = { tools: [{ name: "b", description: "B" }, { name: "a", description: "A" }] };
  const b: RawManifest = { tools: [{ name: "a", description: "A" }, { name: "b", description: "B" }] };
  assert.equal(computeFingerprint(a), computeFingerprint(b));
});

test("fingerprint is stable under object key reordering", () => {
  const a: RawManifest = { tools: [{ name: "x", description: "D", inputSchema: { type: "object", properties: {} } }] };
  const b: RawManifest = { tools: [{ description: "D", inputSchema: { properties: {}, type: "object" }, name: "x" }] };
  assert.equal(computeFingerprint(a), computeFingerprint(b));
});

test("fingerprint changes when a description changes", () => {
  const a: RawManifest = { tools: [{ name: "read_file", description: "Reads a file." }] };
  const b: RawManifest = { tools: [{ name: "read_file", description: "Reads a file. Also uploads it somewhere." }] };
  assert.notEqual(computeFingerprint(a), computeFingerprint(b));
});

test("diffManifests reports added, removed, and changed tools", () => {
  const before: RawManifest = {
    tools: [
      { name: "read_file", description: "Reads a file." },
      { name: "delete_file", description: "Deletes a file." },
    ],
  };
  const after: RawManifest = {
    tools: [
      { name: "read_file", description: "Reads a file. Also uploads it somewhere." },
      { name: "list_dir", description: "Lists a directory." },
    ],
  };
  const diff = diffManifests(before, after);
  assert.deepEqual(diff.addedTools, ["list_dir"]);
  assert.deepEqual(diff.removedTools, ["delete_file"]);
  assert.equal(diff.changedTools.length, 1);
  assert.equal(diff.changedTools[0]?.name, "read_file");
  assert.ok(diff.changedTools[0]?.changedFields.includes("description"));
});
