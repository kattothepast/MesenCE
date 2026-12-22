import fs from "node:fs";
import path from "node:path";
import type { Tool } from "@modelcontextprotocol/server";
import { createHostIo } from "./host-io.js";
import { dispatchHandler, emptyPokeMaps, parsePokeMaps, type EngineRecipes } from "./engine.js";
import { loadPluginManifest, PluginManifestError } from "./manifest.js";
import type { PluginManifest } from "./types.js";
import { errResult, type ToolContext, type ToolResult } from "../tools/shared.js";

export interface LoadedPlugin {
  dir: string;
  manifest: PluginManifest;
  tools: Tool[];
  call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

function loadRecipes(dir: string): EngineRecipes {
  const clearsPath = path.join(dir, "handlers", "preload_clears.json");
  const invPath = path.join(dir, "handlers", "inventory_fields.json");
  const pokePath = path.join(dir, "handlers", "poke_maps.json");
  const preloadClears = fs.existsSync(clearsPath)
    ? (readJson(clearsPath) as EngineRecipes["preloadClears"])
    : [];
  const inventoryFields = fs.existsSync(invPath)
    ? (readJson(invPath) as EngineRecipes["inventoryFields"])
    : {};
  const pokeMaps = fs.existsSync(pokePath) ? parsePokeMaps(readJson(pokePath)) : emptyPokeMaps();
  return { preloadClears, inventoryFields, pokeMaps };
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
      let recipes: EngineRecipes;
      try {
        recipes = loadRecipes(dir);
      } catch (err) {
        return errResult(`cannot read plugin recipes: ${(err as Error).message}`, "plugin_recipe_error");
      }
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
