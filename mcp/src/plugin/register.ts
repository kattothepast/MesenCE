import fs from "node:fs";
import path from "node:path";
import type { Tool } from "@modelcontextprotocol/server";
import { loadPluginManifest, PluginManifestError } from "./manifest.js";
import type { PluginManifest } from "./types.js";
import { errResult, okStructured, type ToolContext, type ToolResult } from "../tools/shared.js";

export interface LoadedPlugin {
  dir: string;
  manifest: PluginManifest;
  tools: Tool[];
  call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export function tryLoadPlugin(dir: string | null): LoadedPlugin | null {
  if (!dir) return null;
  if (!fs.existsSync(path.join(dir, "plugin.json"))) return null;
  return loadPluginOrThrow(dir);
}

export function loadPluginOrThrow(dir: string): LoadedPlugin {
  const manifest = loadPluginManifest(dir);
  const tools: Tool[] = manifest.tools.map((t) => ({
    name: t.name,
    description: `[plugin:${manifest.id}] ${t.description}`,
    inputSchema: t.params as Tool["inputSchema"],
  }));

  const byName = new Map(manifest.tools.map((t) => [t.name, t]));

  return {
    dir,
    manifest,
    tools,
    async call(name, args, _ctx) {
      const def = byName.get(name);
      if (!def) return errResult(`Unknown plugin tool: ${name}`, "plugin_tool_unknown");
      // Task 2 replaces this stub with engine.dispatch
      return okStructured(`plugin stub ${def.handler.kind}`, {
        ok: false,
        code: "plugin_engine_unimplemented",
        handler: def.handler.kind,
        args,
        plugin: manifest.id,
        hint: "Engine lands in Task 2",
      });
    },
  };
}

export { PluginManifestError };
