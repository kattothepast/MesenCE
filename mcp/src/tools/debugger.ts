import type { Tool } from "@modelcontextprotocol/server";
import {
  currentStatus,
  hostCall,
  inlinePngFromBase64,
  okStructured,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const DEBUGGER_TOOLS: Tool[] = [
  {
    name: "mesen_step",
    description: "Step the main CPU. type instruction|over|out|cpu_cycle|scanline|frame|nmi|irq|back_instruction|back_scanline|back_frame. Returns status.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["instruction", "over", "out", "cpu_cycle", "scanline", "frame", "nmi", "irq", "back_instruction", "back_scanline", "back_frame"], default: "instruction" },
        count: { type: "integer", minimum: 1, default: 1 },
        timeout_ms: { type: "integer", minimum: 1, default: 5000, description: "Host timeout. back_* steps default to 15000 when omitted." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_eval",
    description: "Evaluate a debugger expression. Returns value and result_type.",
    inputSchema: {
      type: "object",
      required: ["expression"],
      properties: { expression: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_callstack",
    description: "Read the debugger call stack.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "mesen_cpu_state",
    description: "Get or set the SNES CPU register file.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "set"] },
        state: { type: "object", additionalProperties: { type: "integer" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_ppu_state",
    description: "Get or set SNES PPU cycle, scanline, mode, blank, brightness.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "set"] },
        bg_mode: { type: "integer", minimum: 0 },
        forced_blank: { type: "boolean" },
        brightness: { type: "integer", minimum: 0, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_trace",
    description: "Execution trace start|stop|read|clear. read paginates.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["start", "stop", "read", "clear"] },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_freeze",
    description: "Freeze, unfreeze, or list frozen addresses.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["freeze", "unfreeze", "list"] },
        address: { type: "integer", minimum: 0 },
        length: { type: "integer", minimum: 1, default: 1 },
        domain: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_access_counts",
    description: "Memory access counts get|reset for a domain range. Paginated.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "reset"] },
        domain: { type: "string" },
        address: { type: "integer", minimum: 0, default: 0 },
        length: { type: "integer", minimum: 1, default: 16 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_cdl",
    description: "Code/data logger stats or paginated ranges.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["stats", "ranges"] },
        domain: { type: "string" },
        offset: { type: "integer", minimum: 0, default: 0 },
        length: { type: "integer", minimum: 1, default: 256 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_events",
    description: "Event viewer snapshot|list|get. Default list is compact and paginated. preview:true attaches an event bitmap.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["snapshot", "list", "get"] },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
        preview: { type: "boolean", default: false },
        scanline: { type: "integer", minimum: 0 },
        cycle: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_assemble",
    description: "Assemble CPU text at address. Returns bytes and errors. write:true writes bytes and returns status.",
    inputSchema: {
      type: "object",
      required: ["code", "address"],
      properties: {
        code: { type: "string" },
        address: { type: "integer", minimum: 0 },
        write: { type: "boolean", default: false },
        domain: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_cheats",
    description: "Cheats list|set|clear|convert. set and clear return status.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "set", "clear", "convert"] },
        cheats: {
          type: "array",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                required: ["code"],
                additionalProperties: false,
                properties: { code: { type: "string" }, type: { type: "string" } },
              },
            ],
          },
        },
        type: { type: "string" },
        code: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_profiler",
    description: "Profiler get|reset. get paginates { address, name?, call_count, cycle_count }.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "reset"] },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
];

export async function handleDebuggerTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  switch (name) {
    case "step": {
      const stepType = typeof p.type === "string" ? p.type : "instruction";
      const back = stepType.startsWith("back_");
      const r = await hostCall<Record<string, unknown>>(ctx, "step", "step", {
        type: stepType,
        count: p.count ?? 1,
        timeout_ms: p.timeout_ms ?? (back ? 15000 : 5000),
      });
      return okStructured(`step ${String(p.type ?? "instruction")}`, { ...r, status: r.status ?? await currentStatus(ctx) });
    }
    case "eval": {
      const r = await hostCall<Record<string, unknown>>(ctx, "eval", "eval", { expression: p.expression });
      return okStructured(`eval ${String(r.value ?? "")}`, r);
    }
    case "callstack": {
      const r = await hostCall<Record<string, unknown>>(ctx, "callstack", "callstack");
      return okStructured(`${r.total ?? 0} frame(s)`, r);
    }
    case "cpu_state": {
      if (p.action === "get") {
        const r = await hostCall<Record<string, unknown>>(ctx, "cpu_state", "get_cpu_state");
        return okStructured("cpu state", r);
      }
      if (p.action === "set") {
        const r = await hostCall<Record<string, unknown>>(ctx, "cpu_state", "set_cpu_state", { state: p.state ?? {} });
        return okStructured("cpu state set", { ...r, status: r.status ?? await currentStatus(ctx) });
      }
      throw new Error(`cpu_state requires action get or set (got ${String(p.action)})`);
    }
    case "ppu_state": {
      if (p.action === "get") {
        const r = await hostCall<Record<string, unknown>>(ctx, "ppu_state", "get_ppu_state");
        return okStructured("ppu state", r);
      }
      if (p.action === "set") {
        const params: Record<string, unknown> = {};
        if (p.bg_mode !== undefined) params.bg_mode = p.bg_mode;
        if (p.forced_blank !== undefined) params.forced_blank = p.forced_blank;
        if (p.brightness !== undefined) params.brightness = p.brightness;
        const r = await hostCall<Record<string, unknown>>(ctx, "ppu_state", "set_ppu_state", params);
        return okStructured("ppu state set", { ...r, status: r.status ?? await currentStatus(ctx) });
      }
      throw new Error(`ppu_state requires action get or set (got ${String(p.action)})`);
    }
    case "trace": {
      const r = await hostCall<Record<string, unknown>>(ctx, "trace", "trace", {
        action: p.action,
        limit: p.limit ?? 50,
        offset: p.offset ?? 0,
      });
      return okStructured(`trace ${String(p.action)}`, r);
    }
    case "freeze": {
      const r = await hostCall<Record<string, unknown>>(ctx, "freeze", "freeze", {
        action: p.action,
        address: p.address ?? 0,
        length: p.length ?? 1,
        domain: p.domain,
      });
      return okStructured(`freeze ${String(p.action)}`, { ...r, status: r.status ?? await currentStatus(ctx) });
    }
    case "access_counts": {
      const r = await hostCall<Record<string, unknown>>(ctx, "access_counts", "access_counts", {
        action: p.action,
        domain: p.domain,
        address: p.address ?? 0,
        length: p.length ?? 16,
        limit: p.limit ?? 50,
        offset: p.offset ?? 0,
      });
      return okStructured(`access_counts ${String(p.action)}`, r);
    }
    case "cdl": {
      const r = await hostCall<Record<string, unknown>>(ctx, "cdl", "cdl", {
        action: p.action,
        domain: p.domain,
        offset: p.offset ?? 0,
        length: p.length ?? 256,
        limit: p.limit ?? 50,
      });
      return okStructured(`cdl ${String(p.action)}`, r);
    }
    case "events": {
      const r = await hostCall<Record<string, unknown>>(ctx, "events", "events", {
        action: p.action,
        limit: p.limit ?? 50,
        offset: p.offset ?? 0,
        preview: p.preview === true,
        scanline: p.scanline,
        cycle: p.cycle,
      });
      const png = typeof r.png_base64 === "string" ? r.png_base64 : "";
      const image = png ? inlinePngFromBase64(png).image : undefined;
      const payload = { ...r };
      delete payload.png_base64;
      return okStructured(`events ${String(p.action)}`, payload, image);
    }
    case "assemble": {
      const r = await hostCall<Record<string, unknown>>(ctx, "assemble", "assemble", {
        code: p.code,
        address: p.address,
        write: p.write === true,
        domain: p.domain,
      });
      return okStructured(
        r.ok === false ? "assemble failed" : `assemble ${String(r.length ?? 0)} byte(s)`,
        p.write === true ? { ...r, status: r.status ?? await currentStatus(ctx) } : r,
      );
    }
    case "cheats": {
      const r = await hostCall<Record<string, unknown>>(ctx, "cheats", "cheats", {
        action: p.action,
        cheats: p.cheats,
        type: p.type,
        code: p.code,
      });
      const mutating = p.action === "set" || p.action === "clear";
      return okStructured(`cheats ${String(p.action)}`, mutating ? { ...r, status: r.status ?? await currentStatus(ctx) } : r);
    }
    case "profiler": {
      const r = await hostCall<Record<string, unknown>>(ctx, "profiler", "profiler", {
        action: p.action,
        limit: p.limit ?? 50,
        offset: p.offset ?? 0,
      });
      return okStructured(`profiler ${String(p.action)}`, p.action === "reset" ? { ...r, status: r.status ?? await currentStatus(ctx) } : r);
    }
    default:
      return null;
  }
}
