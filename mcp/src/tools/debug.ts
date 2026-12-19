import type { Tool } from "@modelcontextprotocol/server";
import { SYMBOL_FORMATS, type SymbolFormat } from "../symbols.js";
import {
  currentStatus,
  hostCall,
  okStructured,
  paginate,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const DEBUG_TOOLS: Tool[] = [
  {
    name: "mesen_get_registers",
    description: "Read CPU registers. Pass names for a subset. Full files stay opt-in by default returning the host set.",
    inputSchema: {
      type: "object",
      properties: {
        names: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_set_register",
    description: "Write a named CPU register. Returns status.",
    inputSchema: {
      type: "object",
      required: ["name", "value"],
      properties: {
        name: { type: "string" },
        value: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_disassemble",
    description: "Disassemble instructions at address or symbol. count defaults to 16.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "integer", minimum: 0 },
        symbol: { type: "string" },
        count: { type: "integer", minimum: 1, maximum: 64, default: 16 },
        domain: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_breakpoint",
    description: "Breakpoint add|remove|list|hits. Hits include master_clock, cycle, and scanline.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["add", "remove", "list", "hits"] },
        type: { type: "string", enum: ["exec", "read", "write"] },
        address: { type: "integer", minimum: 0 },
        symbol: { type: "string" },
        name: { type: "string" },
        scope: { type: "string" },
        pause_on_hit: { type: "boolean", default: true },
        pause_mode: { type: "string", enum: ["frame_end", "exact"], default: "frame_end" },
        capture_registers: { type: "boolean", default: true },
        capture_disasm: { type: "boolean", default: false },
        once: { type: "boolean", default: false },
        value: { type: "integer" },
        mask: { type: "integer" },
        op: { type: "string", enum: ["eq", "ne", "lt", "le", "gt", "ge"], default: "eq" },
        id: { type: "string" },
        all: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
        clear: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_symbols",
    description: "Symbol files load|lookup|list|clear, plus native label_set|label_clear|label_lookup.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["load", "lookup", "list", "clear", "label_set", "label_clear", "label_lookup"] },
        path: { type: "string" },
        format: { type: "string", enum: [...SYMBOL_FORMATS], default: "auto" },
        query: { type: "string" },
        address: { type: "integer", minimum: 0 },
        domain: { type: "string" },
        label: { type: "string" },
        comment: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
];

function resolveAddress(p: Record<string, unknown>, ctx: ToolContext, tool: string): number {
  if (typeof p.symbol === "string" && p.symbol.length > 0) {
    return ctx.symbols.resolve(p.symbol);
  }
  if (typeof p.address === "number" && Number.isInteger(p.address) && p.address >= 0) {
    return p.address;
  }
  throw new Error(`${tool} requires a non-negative integer address or a symbol`);
}

export async function handleDebugTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  const { symbols } = ctx;

  switch (name) {
    case "get_registers": {
      const params: Record<string, unknown> = {};
      if (p.names !== undefined) params.names = p.names;
      const r = await hostCall<Record<string, unknown>>(ctx, "get_registers", "get_registers", params);
      return okStructured("registers", r);
    }
    case "set_register": {
      const r = await hostCall<Record<string, unknown>>(ctx, "set_register", "set_register", {
        name: p.name,
        value: p.value,
      });
      return okStructured(`set ${String(p.name)}`, { ...r, status: r.status ?? await currentStatus(ctx) });
    }
    case "disassemble": {
      const address = resolveAddress(p, ctx, "disassemble");
      const rawCount = typeof p.count === "number" ? Math.floor(p.count) : 16;
      const count = Math.max(1, Math.min(64, rawCount));
      const params: Record<string, unknown> = { address, count };
      if (typeof p.domain === "string" && p.domain.length > 0) params.domain = p.domain;
      const r = await hostCall<{ instructions?: { address: number; disasm: string; length: number }[] }>(
        ctx,
        "disassemble",
        "disassemble",
        params,
      );
      const rawInsns = Array.isArray(r.instructions) ? r.instructions : [];
      const instructions = rawInsns.map((insn, idx) => {
        const label = idx === 0 ? symbols.formatAddress(insn.address) : symbols.exactLabel(insn.address);
        return label ? { ...insn, symbol: label } : insn;
      });
      return okStructured(`${instructions.length} instruction(s)`, { address, instructions });
    }
    case "breakpoint": {
      if (p.action === "add") {
        if (p.type !== "exec" && p.type !== "read" && p.type !== "write") {
          throw new Error("breakpoint(action='add') requires type exec, read, or write");
        }
        const address = resolveAddress(p, ctx, "breakpoint");
        const params: Record<string, unknown> = {
          type: p.type,
          address,
          pause_on_hit: p.pause_on_hit ?? true,
          pause_mode: p.pause_mode ?? "frame_end",
          capture_registers: p.capture_registers ?? true,
          capture_disasm: p.capture_disasm ?? false,
          once: p.once ?? false,
        };
        if (typeof p.name === "string" && p.name.length > 0) params.name = p.name;
        if (typeof p.scope === "string" && p.scope.length > 0) params.scope = p.scope;
        if (p.value !== undefined) {
          params.value = p.value;
          if (p.mask !== undefined) params.mask = p.mask;
          if (p.op !== undefined) params.op = p.op;
        }
        const r = await hostCall<Record<string, unknown>>(ctx, "breakpoint", "add_breakpoint", params);
        return okStructured(`breakpoint ${String(r.id ?? "")}`, { ...r, status: await currentStatus(ctx) });
      }
      if (p.action === "remove") {
        if (p.all !== true && (typeof p.id !== "string" || p.id.length === 0)) {
          throw new Error("breakpoint(action='remove') requires id or all: true");
        }
        const params: Record<string, unknown> = p.all === true ? { all: true } : { id: p.id };
        const r = await hostCall<{ removed?: string[]; remaining?: number }>(
          ctx,
          "breakpoint",
          "remove_breakpoint",
          params,
        );
        return okStructured(`removed ${(r.removed ?? []).length}`, {
          removed: Array.isArray(r.removed) ? r.removed : [],
          remaining: r.remaining ?? 0,
          status: await currentStatus(ctx),
        });
      }
      if (p.action === "list") {
        const r = await hostCall<{ breakpoints?: unknown[]; scopes?: string[] }>(
          ctx,
          "breakpoint",
          "list_breakpoints",
        );
        const page = paginate(Array.isArray(r.breakpoints) ? r.breakpoints : [], p.limit, p.offset);
        return okStructured(`${page.total} breakpoint(s)`, {
          breakpoints: page.items,
          scopes: Array.isArray(r.scopes) ? r.scopes : [],
          limit: page.limit,
          offset: page.offset,
          total: page.total,
          has_more: page.has_more,
        });
      }
      if (p.action === "hits") {
        const rawLimit = typeof p.limit === "number" ? Math.floor(p.limit) : 50;
        const limit = Math.max(1, Math.min(200, rawLimit));
        const r = await hostCall<{ hits?: Record<string, unknown>[]; dropped?: number; remaining?: number }>(
          ctx,
          "breakpoint",
          "get_breakpoint_hits",
          { limit, clear: p.clear !== false },
        );
        const rawHits = Array.isArray(r.hits) ? r.hits : [];
        const hits = symbols.size > 0
          ? rawHits.map((h) => {
              const addr = h.addr;
              if (typeof addr !== "number") return h;
              const label = symbols.formatAddress(addr);
              return label ? { ...h, symbol: label } : h;
            })
          : rawHits;
        return okStructured(`${hits.length} hit(s)`, {
          hits,
          dropped: r.dropped ?? 0,
          remaining: r.remaining ?? 0,
          status: await currentStatus(ctx),
        });
      }
      throw new Error(`breakpoint requires action add, remove, list, or hits (got ${String(p.action)})`);
    }
    case "symbols": {
      if (p.action === "load") {
        if (typeof p.path !== "string" || p.path.length === 0) {
          throw new Error("symbols(action='load') requires path");
        }
        return okStructured("symbols loaded", symbols.loadFile(p.path, (p.format as SymbolFormat | undefined) ?? "auto") as unknown as Record<string, unknown>);
      }
      if (p.action === "clear") {
        symbols.clear();
        return okStructured("symbols cleared", { cleared: true });
      }
      if (p.action === "list") {
        return okStructured(`${symbols.size} symbol(s)`, { ...symbols.status });
      }
      if (p.action === "lookup") {
        const rawLimit = typeof p.limit === "number" ? Math.floor(p.limit) : 20;
        const limit = Math.max(1, Math.min(100, rawLimit));
        if (typeof p.query === "string" && p.query.length > 0) {
          const matches = symbols.lookupByName(p.query, limit);
          return okStructured(`${matches.length} match(es)`, { matches });
        }
        if (typeof p.address === "number" && Number.isInteger(p.address) && p.address >= 0) {
          const matches = symbols.lookupByAddress(p.address, limit);
          return okStructured(`${matches.length} match(es)`, { matches });
        }
        throw new Error("symbols(action='lookup') requires query or a non-negative integer address");
      }
      if (p.action === "label_set") {
        const r = await hostCall(ctx, "symbols", "labels", {
          action: "set",
          address: p.address,
          domain: p.domain,
          label: p.label,
          comment: p.comment,
        });
        return okStructured("label set", r as Record<string, unknown>);
      }
      if (p.action === "label_clear") {
        const r = await hostCall(ctx, "symbols", "labels", { action: "clear" });
        return okStructured("labels cleared", r as Record<string, unknown>);
      }
      if (p.action === "label_lookup") {
        const r = await hostCall(ctx, "symbols", "labels", {
          action: "lookup",
          address: p.address,
          domain: p.domain,
        });
        return okStructured("label lookup", r as Record<string, unknown>);
      }
      throw new Error(`symbols requires action load, lookup, list, clear, label_set, label_clear, or label_lookup (got ${String(p.action)})`);
    }
    default:
      return null;
  }
}
