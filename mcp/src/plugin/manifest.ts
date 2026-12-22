import fs from "node:fs";
import path from "node:path";
import type { HandlerKind, PluginManifest, PluginToolDef } from "./types.js";

const HANDLER_KINDS = new Set<HandlerKind>(["preset_load", "link_state", "inventory"]);

export class PluginManifestError extends Error {
  readonly code = "plugin_manifest_invalid";
  constructor(message: string) {
    super(message);
    this.name = "PluginManifestError";
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateManifest(raw: unknown): PluginManifest {
  if (!isPlainObject(raw)) throw new PluginManifestError("plugin.json must be an object");
  if (typeof raw.id !== "string" || !raw.id) throw new PluginManifestError("id must be a non-empty string");
  if (typeof raw.version !== "string" || !raw.version) throw new PluginManifestError("version must be a non-empty string");
  if (!Array.isArray(raw.tools) || raw.tools.length === 0) {
    throw new PluginManifestError("tools must be a non-empty array");
  }
  if (!Array.isArray(raw.layouts)) throw new PluginManifestError("layouts must be an array");
  if (!isPlainObject(raw.symbols)) throw new PluginManifestError("symbols must be an object");
  if (typeof raw.presets !== "string" || !raw.presets) {
    throw new PluginManifestError("presets must be a non-empty string path");
  }
  if (!isPlainObject(raw.capabilities) || typeof raw.capabilities.shuffle_remap !== "boolean") {
    throw new PluginManifestError("capabilities.shuffle_remap must be a boolean");
  }

  const tools: PluginToolDef[] = raw.tools.map((t, i) => {
    if (!isPlainObject(t)) throw new PluginManifestError(`tools[${i}] must be an object`);
    if (typeof t.name !== "string" || !t.name) throw new PluginManifestError(`tools[${i}].name required`);
    if (typeof t.description !== "string") throw new PluginManifestError(`tools[${i}].description required`);
    if (!isPlainObject(t.params)) throw new PluginManifestError(`tools[${i}].params must be an object`);
    if (!isPlainObject(t.handler) || typeof t.handler.kind !== "string") {
      throw new PluginManifestError(`tools[${i}].handler.kind required`);
    }
    if (!HANDLER_KINDS.has(t.handler.kind as HandlerKind)) {
      throw new PluginManifestError(`tools[${i}].handler.kind must be preset_load|link_state|inventory`);
    }
    return {
      name: t.name,
      description: t.description,
      params: t.params,
      handler: { kind: t.handler.kind as HandlerKind },
    };
  });

  return {
    id: raw.id,
    version: raw.version,
    tools,
    layouts: raw.layouts.map((p, i) => {
      if (typeof p !== "string") throw new PluginManifestError(`layouts[${i}] must be a string`);
      return p;
    }),
    symbols: raw.symbols,
    presets: raw.presets,
    capabilities: { shuffle_remap: raw.capabilities.shuffle_remap },
  };
}

export function loadPluginManifest(pluginDir: string): PluginManifest {
  const file = path.join(pluginDir, "plugin.json");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new PluginManifestError(`cannot read ${file}: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new PluginManifestError(`invalid JSON in ${file}: ${(err as Error).message}`);
  }
  return validateManifest(raw);
}
