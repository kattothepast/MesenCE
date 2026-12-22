import type { Server, Tool } from "@modelcontextprotocol/server";
import { getLayoutsDir } from "./layouts.js";
import { defaultSymbols } from "./symbols.js";
import { CORE_TOOLS, handleCoreTool } from "./tools/core.js";
import { DEBUG_TOOLS, handleDebugTool } from "./tools/debug.js";
import { DEBUGGER_TOOLS, handleDebuggerTool } from "./tools/debugger.js";
import { handleInputTool, INPUT_TOOLS } from "./tools/input.js";
import { handleLayoutTool, LAYOUT_TOOLS } from "./tools/layouts.js";
import { handleLifecycleTool, LIFECYCLE_TOOLS } from "./tools/lifecycle.js";
import { handleMemoryTool, MEMORY_TOOLS } from "./tools/memory.js";
import { handlePpuTool, PPU_TOOLS } from "./tools/ppu.js";
import { handleWorkflowTool, WORKFLOW_TOOLS } from "./tools/workflow.js";
import {
  errResult,
  MAX_IMAGE_BYTES,
  readInlinePng,
  type EmulatorClient,
  type ToolContext,
  type ToolOptions,
  type ToolResult,
} from "./tools/shared.js";

export { MAX_IMAGE_BYTES, readInlinePng };
export type { EmulatorClient, ToolOptions };

export const TOOL_FAMILIES = [
  "ping",
  "get_info",
  "list_memory_domains",
  "pause",
  "unpause",
  "frame_advance",
  "reset",
  "screenshot",
  "save_state",
  "load_state",
  "wait_for",
  "read",
  "write",
  "search_memory",
  "scan_pattern",
  "memory_snapshot",
  "press_buttons",
  "press_buttons_multi",
  "play_input_sequence",
  "layout",
  "get_registers",
  "set_register",
  "disassemble",
  "breakpoint",
  "symbols",
  "state",
  "layers",
  "load_rom",
  "close_rom",
  "launch",
  "movie",
  "rewind",
  "speed",
  "inspect",
  "run",
  "step",
  "eval",
  "callstack",
  "cpu_state",
  "ppu_state",
  "trace",
  "freeze",
  "access_counts",
  "cdl",
  "events",
  "assemble",
  "cheats",
  "profiler",
  "ppu_view",
] as const

const BASE_TOOLS: Tool[] = [
  ...CORE_TOOLS,
  ...MEMORY_TOOLS,
  ...INPUT_TOOLS,
  ...LAYOUT_TOOLS,
  ...DEBUG_TOOLS,
  ...LIFECYCLE_TOOLS,
  ...WORKFLOW_TOOLS,
  ...DEBUGGER_TOOLS,
  ...PPU_TOOLS,
];

const HANDLERS = [
  handleCoreTool,
  handleMemoryTool,
  handleInputTool,
  handleLayoutTool,
  handleDebugTool,
  handleLifecycleTool,
  handleWorkflowTool,
  handleDebuggerTool,
  handlePpuTool,
];

export function listTools(opts: ToolOptions = {}): Tool[] {
  const pluginTools = opts.plugin?.tools ?? [];
  return [...BASE_TOOLS, ...pluginTools];
}

export const MESEN_TOOL_NAMES = TOOL_FAMILIES.map((f) => `mesen_${f}`);

export function registerTools(server: Server, bh: EmulatorClient, opts: ToolOptions = {}): void {
  server.setRequestHandler("tools/list", async () => ({ tools: listTools(opts) }));

  server.setRequestHandler("tools/call", async (req) => {
    const { name, arguments: args = {} } = req.params;
    try {
      return await handleToolCall(name, args as Record<string, unknown>, bh, opts);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return errResult(message, "tool_error", "Check the tool schema and mesen_get_info.");
    }
  });
}

const hostLocks = new WeakMap<object, Promise<void>>();

async function withHostLock<T>(host: object, fn: () => Promise<T>): Promise<T> {
  const previous = hostLocks.get(host) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  hostLocks.set(
    host,
    previous.then(
      () => gate,
      () => gate,
    ),
  );
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function handleToolCall(
  name: string,
  p: Record<string, unknown>,
  bh: EmulatorClient,
  opts: ToolOptions = {},
): Promise<ToolResult> {
  return withHostLock(bh, () => handleToolCallUnlocked(name, p, bh, opts));
}

async function handleToolCallUnlocked(
  name: string,
  p: Record<string, unknown>,
  bh: EmulatorClient,
  opts: ToolOptions = {},
): Promise<ToolResult> {
  const ctx: ToolContext = {
    bh,
    opts,
    layoutsDir: opts.layoutsDir ?? getLayoutsDir(),
    symbols: opts.symbols ?? defaultSymbols,
  };

  if (opts.plugin) {
    const pluginTool = opts.plugin.tools.find((t) => t.name === name);
    if (pluginTool) {
      return opts.plugin.call(name, p, ctx);
    }
  }

  if (!name.startsWith("mesen_")) {
    throw new Error(`Unknown tool: ${name}`);
  }
  const family = name.slice("mesen_".length);
  for (const handler of HANDLERS) {
    const result = await handler(family, p, ctx);
    if (result !== null) return result;
  }
  throw new Error(`Unknown tool: ${name}`);
}
