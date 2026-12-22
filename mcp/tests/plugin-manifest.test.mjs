import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadPluginManifest, validateManifest, PluginManifestError } from "../dist/plugin/manifest.js";
import { resolvePluginDir, parsePluginArgv } from "../dist/plugin/config.js";

test("parsePluginArgv reads --plugin and --plugin=", () => {
  assert.equal(parsePluginArgv(["--plugin", "/tmp/p"]).pluginDir, "/tmp/p");
  assert.equal(parsePluginArgv(["--plugin=/tmp/q"]).pluginDir, "/tmp/q");
  assert.equal(parsePluginArgv([]).pluginDir, null);
});

test("resolvePluginDir prefers CLI over MESEN_MCP_PLUGIN_PATH", () => {
  assert.equal(
    resolvePluginDir({ MESEN_MCP_PLUGIN_PATH: "/env/p" }, ["--plugin", "/cli/p"]),
    "/cli/p",
  );
  assert.equal(resolvePluginDir({ MESEN_MCP_PLUGIN_PATH: "/env/p" }, []), "/env/p");
  assert.equal(resolvePluginDir({}, []), null);
});

test("validateManifest accepts minimal valid plugin.json shape", () => {
  const m = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "load_preset",
        description: "Load a named Link preset",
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
  });
  assert.equal(m.id, "alttp-baserom");
  assert.equal(m.tools[0].handler.kind, "preset_load");
});

test("validateManifest rejects unknown handler kind", () => {
  assert.throws(
    () =>
      validateManifest({
        id: "x",
        version: "1.0.0",
        tools: [{ name: "t", description: "d", params: { type: "object" }, handler: { kind: "lua" } }],
        layouts: [],
        symbols: {},
        presets: "presets/index.json",
        capabilities: { shuffle_remap: false },
      }),
    (err) => err instanceof PluginManifestError && /handler\.kind/.test(err.message),
  );
});

test("loadPluginManifest reads plugin.json from directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-plugin-"));
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      id: "demo",
      version: "0.0.1",
      tools: [
        {
          name: "set_inventory",
          description: "Set inventory",
          params: { type: "object", properties: {} },
          handler: { kind: "inventory" },
        },
      ],
      layouts: [],
      symbols: {},
      presets: "presets/index.json",
      capabilities: { shuffle_remap: false },
    }),
  );
  const m = loadPluginManifest(dir);
  assert.equal(m.id, "demo");
});
