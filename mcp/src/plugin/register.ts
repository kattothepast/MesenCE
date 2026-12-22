import fs from "node:fs";
import path from "node:path";
import type { Tool } from "@modelcontextprotocol/server";
import { createHostIo } from "./host-io.js";
import { dispatchHandler, type EngineRecipes } from "./engine.js";
import { loadPluginManifest, PluginManifestError } from "./manifest.js";
import type { PluginManifest } from "./types.js";
import { errResult, type ToolContext, type ToolResult } from "../tools/shared.js";

export interface LoadedPlugin {
  dir: string;
  manifest: PluginManifest;
  tools: Tool[];
  call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

function loadRecipes(dir: string): EngineRecipes {
  const clearsPath = path.join(dir, "handlers", "preload_clears.json");
  const invPath = path.join(dir, "handlers", "inventory_fields.json");
  const preloadClears = fs.existsSync(clearsPath)
    ? (JSON.parse(fs.readFileSync(clearsPath, "utf8")) as EngineRecipes["preloadClears"])
    : [];
  const inventoryFields = fs.existsSync(invPath)
    ? (JSON.parse(fs.readFileSync(invPath, "utf8")) as EngineRecipes["inventoryFields"])
    : {};
  return { preloadClears, inventoryFields };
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
    async call(name, args, ctx) {
      const def = byName.get(name);
      if (!def) return errResult(`Unknown plugin tool: ${name}`, "plugin_tool_unknown");
      const host = createHostIo(ctx);
      const recipes = loadRecipes(dir);
      return dispatchHandler({
        kind: def.handler.kind,
        toolArgs: args,
        pluginDir: dir,
        manifest,
        host,
        recipes,
      });
    },
  };
}

export { PluginManifestError };
