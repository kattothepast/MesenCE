import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { tryLoadPlugin, loadPluginOrThrow } from "../dist/plugin/register.js";
import { listTools, handleToolCall } from "../dist/tools.js";
import { PluginManifestError } from "../dist/plugin/manifest.js";

function writeMinimalPlugin(dir) {
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      id: "alttp-baserom",
      version: "0.1.0",
      tools: [
        {
          name: "load_preset",
          description: "Load preset",
          params: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
            additionalProperties: false,
          },
          handler: { kind: "preset_load" },
        },
      ],
      layouts: [],
      symbols: {},
      presets: "presets/index.json",
      capabilities: { shuffle_remap: false },
    }),
  );
}

test("tryLoadPlugin returns null when dir is null", () => {
  assert.equal(tryLoadPlugin(null), null);
});

test("tryLoadPlugin returns null when directory missing", () => {
  assert.equal(tryLoadPlugin("/no/such/plugin/dir-xyz"), null);
});

test("loadPluginOrThrow throws structured error for invalid manifest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bad-plugin-"));
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ id: "x" }));
  assert.throws(() => loadPluginOrThrow(dir), (e) => e instanceof PluginManifestError);
});

test("listTools includes plugin tools when plugin loaded", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ok-plugin-"));
  writeMinimalPlugin(dir);
  const plugin = loadPluginOrThrow(dir);
  const names = listTools({ plugin }).map((t) => t.name);
  assert.ok(names.includes("mesen_read"));
  assert.ok(names.includes("load_preset"));
});
