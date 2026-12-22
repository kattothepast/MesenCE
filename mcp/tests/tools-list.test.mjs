import assert from "node:assert/strict";
import test from "node:test";
import { listTools, MESEN_TOOL_NAMES, TOOL_FAMILIES } from "../dist/tools.js";

// Base case (no plugin): exact MESEN_TOOL_NAMES. Plugin-augmented lists are in plugin-register.test.mjs.
test("tools/list exposes only mesen_ names", () => {
  const tools = listTools();
  const names = tools.map((t) => t.name);
  assert.deepEqual(names, MESEN_TOOL_NAMES);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every((n) => n.startsWith("mesen_")));
  assert.ok(names.includes("mesen_read"));
  assert.ok(names.includes("mesen_write"));
  assert.ok(names.includes("mesen_inspect"));
  assert.ok(names.includes("mesen_run"));
  assert.ok(names.includes("mesen_events"));
  assert.ok(names.includes("mesen_ppu_view"));
  assert.ok(names.includes("mesen_assemble"));
  assert.ok(names.includes("mesen_cheats"));
  assert.ok(names.includes("mesen_profiler"));
  assert.equal(names.includes("mesen_script"), false);
  assert.ok(TOOL_FAMILIES.includes("step"));
  assert.ok(TOOL_FAMILIES.includes("rewind"));
  assert.ok(names.includes("mesen_rewind"));
  assert.ok(TOOL_FAMILIES.includes("events"));
});
