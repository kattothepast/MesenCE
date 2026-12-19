import type { Tool } from "@modelcontextprotocol/server";
import { parseBytePattern } from "../pattern.js";
import { decodeWidth, encodeWidth, patternMatches, widthBytes } from "../memory-ops.js";
import {
  DOMAIN_PARAM_DESC,
  okStructured,
  paginate,
  readDomainBytes,
  resolvedDomain,
  writeDomainBytes,
  currentStatus,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

const WIDTHS = ["u8", "u16", "u32", "bytes"] as const;

export const MEMORY_TOOLS: Tool[] = [
  {
    name: "mesen_read",
    description: "Read memory. width u8|u16|u32|bytes. Hex dump is opt-in via format=hex.",
    inputSchema: {
      type: "object",
      required: ["address"],
      properties: {
        address: { type: "integer", minimum: 0 },
        domain: { type: "string", description: DOMAIN_PARAM_DESC },
        width: { type: "string", enum: [...WIDTHS], default: "u8" },
        length: { type: "integer", minimum: 1, maximum: 4096 },
        format: { type: "string", enum: ["value", "hex"], default: "value" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_write",
    description: "Write memory. width u8|u16|u32|bytes. Returns status.",
    inputSchema: {
      type: "object",
      required: ["address"],
      properties: {
        address: { type: "integer", minimum: 0 },
        domain: { type: "string", description: DOMAIN_PARAM_DESC },
        width: { type: "string", enum: [...WIDTHS], default: "u8" },
        value: { type: "integer", minimum: 0, maximum: 4294967295 },
        data: { type: "array", items: { type: "integer", minimum: 0, maximum: 255 }, minItems: 1, maxItems: 4096 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_search_memory",
    description: "Find addresses equal to a value. Returns paginated matches.",
    inputSchema: {
      type: "object",
      required: ["value"],
      properties: {
        value: { type: "integer", minimum: 0, maximum: 4294967295 },
        width: { type: "string", enum: ["u8", "u16", "u32"], default: "u16" },
        addresses: { type: "array", items: { type: "integer", minimum: 0 } },
        start: { type: "integer", minimum: 0, default: 0 },
        length: { type: "integer", minimum: 1 },
        aligned: { type: "boolean", default: true },
        domain: { type: "string", description: DOMAIN_PARAM_DESC },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_scan_pattern",
    description: "Scan a domain for an AOB pattern with ? wildcards. Returns paginated addresses.",
    inputSchema: {
      type: "object",
      required: ["pattern"],
      properties: {
        pattern: { type: "string" },
        domain: { type: "string" },
        start: { type: "integer", minimum: 0, default: 0 },
        length: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_memory_snapshot",
    description: "Named RAM snapshots: save, diff, list, delete.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["save", "diff", "list", "delete"] },
        name: { type: "string" },
        domain: { type: "string" },
        start: { type: "integer", minimum: 0 },
        length: { type: "integer", minimum: 1 },
        mode: { type: "string", enum: ["changed", "increased", "decreased", "unchanged"], default: "changed" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
        all: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
];

interface Snapshot {
  name: string;
  domain: string;
  start: number;
  bytes: number[];
}

const snapshots = new Map<string, Snapshot>();
let snapshotSeq = 1;
const MAX_SNAPSHOTS = 16;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;

export function clearMemorySnapshots(): void {
  snapshots.clear();
  snapshotSeq = 1;
}

async function domainSizeGuess(length: number | undefined, start: number): Promise<number> {
  if (typeof length === "number") return length;
  return Math.max(0, 0x20000 - start);
}

function hexDump(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
}

export async function handleMemoryTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  const domainOf = () => resolvedDomain(ctx, p.domain);

  switch (name) {
    case "read": {
      const domain = domainOf();
      const width = typeof p.width === "string" ? p.width : "u8";
      const address = p.address as number;
      const length = width === "bytes"
        ? (typeof p.length === "number" ? p.length : 1)
        : widthBytes(width);
      const bytes = await readDomainBytes(ctx, domain, address, length);
      const payload: Record<string, unknown> = { domain, address, width, length: bytes.length };
      if (width === "bytes") {
        payload.data = bytes;
        if (p.format === "hex") payload.hex = hexDump(bytes);
        return okStructured(`read ${bytes.length} bytes @ ${address}`, payload);
      }
      payload.value = decodeWidth(bytes, width);
      if (p.format === "hex") payload.hex = hexDump(bytes);
      return okStructured(`read ${payload.value} @ ${address}`, payload);
    }
    case "write": {
      const domain = domainOf();
      const width = typeof p.width === "string" ? p.width : "u8";
      const address = p.address as number;
      let bytes: number[];
      if (width === "bytes") {
        if (!Array.isArray(p.data) || p.data.length === 0) {
          throw new Error("write width=bytes requires data");
        }
        bytes = (p.data as number[]).map((b) => b & 0xff);
      } else {
        if (typeof p.value !== "number") throw new Error("write requires value");
        bytes = encodeWidth(p.value, width);
      }
      await writeDomainBytes(ctx, domain, address, bytes);
      const status = await currentStatus(ctx);
      return okStructured(`wrote ${bytes.length} byte(s) @ ${address}`, {
        domain, address, width, length: bytes.length, status,
      });
    }
    case "search_memory": {
      const domain = domainOf();
      const width = (p.width as string) ?? "u16";
      const value = p.value as number;
      const wb = widthBytes(width);
      const matches: number[] = [];
      if (Array.isArray(p.addresses)) {
        for (const addr of p.addresses as number[]) {
          const bytes = await readDomainBytes(ctx, domain, addr, wb);
          if (decodeWidth(bytes, width) === value) matches.push(addr);
        }
      } else {
        const start = typeof p.start === "number" ? p.start : 0;
        const length = await domainSizeGuess(p.length as number | undefined, start);
        if (length > MAX_SCAN_BYTES) {
          throw new Error(`search_memory window ${length} exceeds the ${MAX_SCAN_BYTES}-byte scan cap`);
        }
        const hay = await readDomainBytes(ctx, domain, start, length);
        const aligned = p.aligned !== false;
        const step = aligned ? wb : 1;
        for (let off = 0; off + wb <= hay.length; off += step) {
          if (decodeWidth(hay.slice(off, off + wb), width) === value) matches.push(start + off);
        }
      }
      const page = paginate(matches, p.limit, p.offset);
      return okStructured(`${page.total} match(es)`, {
        domain, value, width, matches: page.items, limit: page.limit, offset: page.offset, total: page.total, has_more: page.has_more,
      });
    }
    case "scan_pattern": {
      const parsed = parseBytePattern(p.pattern as string);
      const domain = domainOf();
      const start = typeof p.start === "number" ? p.start : 0;
      const length = await domainSizeGuess(p.length as number | undefined, start);
      if (length > MAX_SCAN_BYTES) {
        throw new Error(`scan_pattern window ${length} exceeds the ${MAX_SCAN_BYTES}-byte scan cap`);
      }
      const hay = await readDomainBytes(ctx, domain, start, length);
      const addresses: number[] = [];
      for (let off = 0; off + parsed.bytes.length <= hay.length; off++) {
        if (patternMatches(hay, off, parsed.bytes, parsed.masks)) addresses.push(start + off);
      }
      const page = paginate(addresses, p.limit, p.offset);
      return okStructured(`${page.total} pattern match(es)`, {
        domain, scanned: hay.length, matches: page.items, limit: page.limit, offset: page.offset, total: page.total, has_more: page.has_more,
      });
    }
    case "memory_snapshot": {
      if (p.action === "save") {
        const domain = resolvedDomain(ctx, p.domain);
        const start = typeof p.start === "number" ? p.start : 0;
        const length = await domainSizeGuess(p.length as number | undefined, start);
        if (length > MAX_SCAN_BYTES) {
          throw new Error(`memory_snapshot save window ${length} exceeds the ${MAX_SCAN_BYTES}-byte cap`);
        }
        const snapName = typeof p.name === "string" && p.name.length > 0 ? p.name : `snap-${snapshotSeq++}`;
        if (!snapshots.has(snapName) && snapshots.size >= MAX_SNAPSHOTS) {
          throw new Error(`memory_snapshot: at most ${MAX_SNAPSHOTS} snapshots; delete one first`);
        }
        const bytes = await readDomainBytes(ctx, domain, start, length);
        snapshots.set(snapName, { name: snapName, domain, start, bytes });
        return okStructured(`snapshot ${snapName} saved`, { name: snapName, domain, start, length: bytes.length });
      }
      if (p.action === "diff") {
        if (typeof p.name !== "string" || p.name.length === 0) {
          throw new Error("memory_snapshot(action='diff') requires 'name'");
        }
        const snap = snapshots.get(p.name);
        if (!snap) throw new Error(`memory_snapshot: unknown snapshot "${p.name}"`);
        const start = typeof p.start === "number" ? p.start : 0;
        const length = typeof p.length === "number" ? p.length : snap.bytes.length - start;
        const current = await readDomainBytes(ctx, snap.domain, snap.start + start, length);
        const mode = typeof p.mode === "string" ? p.mode : "changed";
        const changes: Array<{ address: number; before: number; after: number }> = [];
        for (let i = 0; i < length; i++) {
          const before = snap.bytes[start + i] ?? 0;
          const after = current[i] ?? 0;
          const hit =
            mode === "changed" ? before !== after :
            mode === "increased" ? after > before :
            mode === "decreased" ? after < before :
            mode === "unchanged" ? before === after :
            false;
          if (hit) changes.push({ address: snap.start + start + i, before, after });
        }
        const page = paginate(changes, p.limit, p.offset);
        return okStructured(`${page.total} snapshot change(s)`, {
          name: snap.name, domain: snap.domain, mode, changes: page.items,
          limit: page.limit, offset: page.offset, total: page.total, has_more: page.has_more,
        });
      }
      if (p.action === "list") {
        const items = Array.from(snapshots.values()).map((s) => ({
          name: s.name, domain: s.domain, start: s.start, length: s.bytes.length,
        }));
        const page = paginate(items, p.limit, p.offset);
        return okStructured(`${page.total} snapshot(s)`, {
          snapshots: page.items, limit: page.limit, offset: page.offset, total: page.total, has_more: page.has_more,
        });
      }
      if (p.action === "delete") {
        if (p.all !== true && (typeof p.name !== "string" || p.name.length === 0)) {
          throw new Error("memory_snapshot(action='delete') requires 'name' or 'all: true'");
        }
        const deleted: string[] = [];
        if (p.all === true) {
          deleted.push(...snapshots.keys());
          snapshots.clear();
        } else if (typeof p.name === "string" && snapshots.delete(p.name)) {
          deleted.push(p.name);
        }
        return okStructured(`deleted ${deleted.length} snapshot(s)`, { deleted, remaining: snapshots.size });
      }
      throw new Error(`memory_snapshot requires action save, diff, list, or delete (got ${String(p.action)})`);
    }
    default:
      return null;
  }
}
