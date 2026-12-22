import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HostClient } from "../host.js";
import type { MesenLauncher } from "../launcher.js";
import type { LoadedPlugin } from "../plugin/register.js";
import type { SymbolTable } from "../symbols.js";
import { defaultDomainFor, resolveDomain } from "../domains.js";
import {
  extractStatus,
  hostNotRunningError,
  unimplementedHostMethodError,
  HOST_METHOD_SET,
  type HostStatus,
} from "../host-protocol.js";

export const MAX_IMAGE_BYTES = 1_572_864;

export interface ToolOptions {
  layoutsDir?: string;
  symbols?: SymbolTable;
  launcher?: MesenLauncher;
  plugin?: LoadedPlugin;
}

export interface EmulatorClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  getSystemId(): string | null;
  setSystemId?(id: string | null): void;
  isConnected?(): boolean;
  isBridgeReady?(): boolean;
  readBytes?(domain: string, address: number, length: number): Promise<number[]>;
  writeBytes?(domain: string, address: number, bytes: number[]): Promise<number>;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: "image/png" };

export type ToolResult = {
  content: ContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface ToolContext {
  bh: EmulatorClient;
  opts: ToolOptions;
  layoutsDir: string;
  symbols: SymbolTable;
}

export const VALID_BUTTONS = [
  "a", "b", "x", "y",
  "l", "r",
  "up", "down", "left", "right",
  "select", "start",
];

export const DOMAIN_PARAM_DESC =
  "Optional Mesen memory domain (for example snesWorkRam). Omit to use get_info.default_domain.";

export function okStructured(
  summary: string,
  data: Record<string, unknown>,
  image?: { type: "image"; data: string; mimeType: "image/png" },
): ToolResult {
  const content: ContentBlock[] = [{ type: "text", text: summary }];
  if (image) content.push(image);
  return { content, structuredContent: data };
}

export function errResult(message: string, code = "error", hint = "Call mesen_get_info."): ToolResult {
  const structured = { code, message, hint };
  return {
    content: [{ type: "text", text: `${code}: ${message}` }],
    structuredContent: structured,
    isError: true,
  };
}

export function tempScreenshotPath(prefix = "mesen-screenshot"): string {
  return path.join(os.tmpdir(), `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`);
}

export function readInlinePng(
  filePath: string,
): { image?: { type: "image"; data: string; mimeType: "image/png" }; error?: string } {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_IMAGE_BYTES) {
      return {
        error: `screenshot at ${filePath} is ${stat.size} bytes, exceeding the ${MAX_IMAGE_BYTES}-byte inline cap`,
      };
    }
    const bytes = fs.readFileSync(filePath);
    return {
      image: {
        type: "image",
        data: bytes.toString("base64"),
        mimeType: "image/png",
      },
    };
  } catch (err) {
    return {
      error: `failed to read screenshot at ${filePath}: ${(err as Error).message}`,
    };
  }
}

export function inlinePngFromBase64(
  b64: string,
): { image?: { type: "image"; data: string; mimeType: "image/png" }; error?: string; bytes?: Buffer } {
  try {
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length > MAX_IMAGE_BYTES) {
      return {
        error: `screenshot is ${bytes.length} bytes, exceeding the ${MAX_IMAGE_BYTES}-byte inline cap`,
        bytes,
      };
    }
    return {
      bytes,
      image: {
        type: "image",
        data: bytes.toString("base64"),
        mimeType: "image/png",
      },
    };
  } catch (err) {
    return { error: `failed to decode screenshot PNG: ${(err as Error).message}` };
  }
}

export async function requireHost(ctx: ToolContext, family: string): Promise<void> {
  if (ctx.bh.isConnected && !ctx.bh.isConnected()) {
    throw hostNotRunningError(`mesen_${family}`);
  }
}

export async function hostCall<T>(
  ctx: ToolContext,
  family: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  await requireHost(ctx, family);
  try {
    return await ctx.bh.call<T>(method, params);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!HOST_METHOD_SET.has(method) && /not implement|unknown method|unimplemented/i.test(message)) {
      throw unimplementedHostMethodError(`mesen_${family}`, method);
    }
    throw err;
  }
}

export function resolvedDomain(ctx: ToolContext, domain: unknown): string {
  const systemId = ctx.bh.getSystemId();
  if (typeof domain === "string" && domain.length > 0) {
    return resolveDomain(domain, systemId) ?? domain;
  }
  return defaultDomainFor(systemId);
}

export async function readDomainBytes(
  ctx: ToolContext,
  domain: string,
  address: number,
  length: number,
): Promise<number[]> {
  if (ctx.bh.readBytes) {
    return ctx.bh.readBytes(domain, address, length);
  }
  const result = await ctx.bh.call("read_range", { domain, address, length });
  const { coerceBytes } = await import("../host-protocol.js");
  return coerceBytes(result);
}

export async function writeDomainBytes(
  ctx: ToolContext,
  domain: string,
  address: number,
  bytes: number[],
): Promise<number> {
  if (ctx.bh.writeBytes) {
    return ctx.bh.writeBytes(domain, address, bytes);
  }
  await ctx.bh.call("write_range", { domain, address, bytes });
  return bytes.length;
}

export async function currentStatus(ctx: ToolContext): Promise<HostStatus> {
  const info = await hostCall<Record<string, unknown>>(ctx, "get_info", "get_info");
  if (typeof info.console === "string") ctx.bh.setSystemId?.(info.console);
  return extractStatus(info) ?? {
    console: typeof info.console === "string" ? info.console : null,
    rom: typeof info.rom_name === "string" ? info.rom_name : null,
    frame: typeof info.frame_count === "number" ? info.frame_count : null,
    paused: typeof info.paused === "boolean" ? info.paused : null,
    master_clock: typeof info.master_clock === "number" ? info.master_clock : null,
    stop: { reason: "none", breakpoint_id: null },
  };
}

export function paginate<T>(items: T[], limitRaw: unknown, offsetRaw: unknown, defaultLimit = 50): {
  items: T[];
  limit: number;
  offset: number;
  total: number;
  has_more: boolean;
} {
  const limit = typeof limitRaw === "number" ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : defaultLimit;
  const offset = typeof offsetRaw === "number" ? Math.max(0, Math.floor(offsetRaw)) : 0;
  const slice = items.slice(offset, offset + limit);
  return {
    items: slice,
    limit,
    offset,
    total: items.length,
    has_more: offset + slice.length < items.length,
  };
}

export function asHostClient(client: EmulatorClient): HostClient | null {
  return client as HostClient;
}

export function statusSummary(status: HostStatus | null): string {
  if (!status) return "ok";
  const frame = status.frame ?? "?";
  const paused = status.paused === true ? "paused" : "running";
  return `frame ${frame}, ${paused}`;
}
