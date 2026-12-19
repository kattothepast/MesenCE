import fs from "node:fs";
import type { Tool } from "@modelcontextprotocol/server";
import { buildWaitForParams, WAIT_OPS, WAIT_WIDTHS } from "../wait-for.js";
import { screenshotPngBase64, extractStatus } from "../host-protocol.js";
import { decodeWidth, matchWaitOp, widthBytes } from "../memory-ops.js";
import {
  DOMAIN_PARAM_DESC,
  inlinePngFromBase64,
  okStructured,
  readDomainBytes,
  resolvedDomain,
  tempScreenshotPath,
  VALID_BUTTONS,
  hostCall,
  currentStatus,
  statusSummary,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const CORE_TOOLS: Tool[] = [
  {
    name: "mesen_ping",
    description: "Liveness probe. Returns {pong, protocol_version}.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_get_info",
    description: "Discovery: console, CPUs, domains, capabilities, buttons, screen size, status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_list_memory_domains",
    description: "List loaded-console Mesen memory domains.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_pause",
    description: "Pause emulation. Returns status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_unpause",
    description: "Resume emulation. Returns status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_frame_advance",
    description: "Advance exactly N frames and pause. Returns status.",
    inputSchema: {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 1, default: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_reset",
    description: "Soft-reset the loaded ROM. Returns status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mesen_screenshot",
    description: "Capture the visible frame as PNG. Optional path. Returns image block.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_save_state",
    description: "Save emulator state to a file path or numbered slot.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        slot: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_load_state",
    description: "Load emulator state from a file path or numbered slot. Returns status.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        slot: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_wait_for",
    description: "Advance frames until a memory condition matches. Returns matched, frames, value, status.",
    inputSchema: {
      type: "object",
      required: ["op", "max_frames"],
      properties: {
        address: { type: "integer", minimum: 0 },
        domain: { type: "string", description: DOMAIN_PARAM_DESC },
        width: { type: "string", enum: [...WAIT_WIDTHS], default: "u8" },
        layout: { type: "string" },
        group: { type: "string" },
        field: { type: "string" },
        op: { type: "string", enum: [...WAIT_OPS] },
        value: { type: "integer", minimum: 0, maximum: 4294967295 },
        mask: { type: "integer", minimum: 0, maximum: 4294967295 },
        max_frames: { type: "integer", minimum: 1, maximum: 36000 },
        poll_interval: { type: "integer", minimum: 1, maximum: 60, default: 1 },
        hold_buttons: {
          oneOf: [
            { type: "array", items: { type: "string" } },
            { type: "object", additionalProperties: { type: "boolean" } },
          ],
        },
        port: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
];

export async function captureScreenshot(
  ctx: ToolContext,
  targetPath: string,
): Promise<{ path: string; image?: { type: "image"; data: string; mimeType: "image/png" }; error?: string; frame?: number; width?: number; height?: number }> {
  const raw = await hostCall(ctx, "screenshot", "screenshot", { path: targetPath });
  const shot = screenshotPngBase64(raw);
  const decoded = inlinePngFromBase64(shot.png);
  if (decoded.bytes) {
    fs.writeFileSync(targetPath, decoded.bytes);
  }
  return { path: targetPath, image: decoded.image, error: decoded.error, frame: shot.frame, width: shot.width, height: shot.height };
}

export async function handleCoreTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  const { bh, layoutsDir } = ctx;

  switch (name) {
    case "ping": {
      const r = await hostCall<Record<string, unknown>>(ctx, "ping", "ping");
      return okStructured("pong", { pong: true, protocol_version: r.protocol_version ?? 2 });
    }

    case "get_info": {
      const info = await hostCall<Record<string, unknown>>(ctx, "get_info", "get_info");
      if (typeof info.console === "string") bh.setSystemId?.(info.console);
      const status = extractStatus(info);
      let layouts: string[] = [];
      try {
        const { loadLayouts } = await import("../layouts.js");
        layouts = Array.from(loadLayouts(layoutsDir).layouts.keys());
      } catch {
        layouts = [];
      }
      return okStructured(
        `${info.console ?? "none"} ${info.rom_name ?? ""}`.trim() + `, ${statusSummary(status)}`,
        { ...info, layouts, symbols: ctx.symbols.status },
      );
    }

    case "list_memory_domains": {
      const info = await hostCall<Record<string, unknown>>(ctx, "list_memory_domains", "get_info");
      if (typeof info.console === "string") bh.setSystemId?.(info.console);
      const domains = Array.isArray(info.domains) ? info.domains.map(String) : [];
      return okStructured(`${domains.length} domains`, {
        domains,
        default_domain: info.default_domain ?? resolvedDomain(ctx, undefined),
      });
    }

    case "pause": {
      const r = await hostCall<Record<string, unknown>>(ctx, "pause", "pause");
      return okStructured("paused", { status: extractStatus(r) ?? await currentStatus(ctx) });
    }
    case "unpause": {
      const r = await hostCall<Record<string, unknown>>(ctx, "unpause", "unpause");
      return okStructured("running", { status: extractStatus(r) ?? await currentStatus(ctx) });
    }
    case "reset": {
      const r = await hostCall<Record<string, unknown>>(ctx, "reset", "reset");
      return okStructured("reset", { status: extractStatus(r) ?? await currentStatus(ctx) });
    }
    case "frame_advance": {
      const count = typeof p.count === "number" ? p.count : 1;
      const raw = await hostCall<Record<string, unknown>>(ctx, "frame_advance", "frame_advance", { count });
      const status = extractStatus(raw) ?? await currentStatus(ctx);
      return okStructured(`advanced ${raw.frames_advanced ?? count} frame(s)`, {
        frames_advanced: raw.frames_advanced ?? count,
        debugger_break: raw.debugger_break ?? false,
        status,
      });
    }

    case "screenshot": {
      const targetPath = typeof p.path === "string" && p.path.length > 0 ? p.path : tempScreenshotPath();
      const shot = await captureScreenshot(ctx, targetPath);
      const status = await currentStatus(ctx);
      return okStructured(
        `screenshot ${shot.width ?? "?"}x${shot.height ?? "?"}`,
        { path: shot.path, width: shot.width, height: shot.height, frame: shot.frame, status, image_omitted: shot.image ? undefined : shot.error },
        shot.image,
      );
    }

    case "save_state": {
      const params: Record<string, unknown> = {};
      if (typeof p.path === "string") params.path = p.path;
      if (typeof p.slot === "number") params.slot = p.slot;
      const r = await hostCall<Record<string, unknown>>(ctx, "save_state", "save_state", params);
      return okStructured("state saved", { ...r, status: await currentStatus(ctx) });
    }
    case "load_state": {
      const params: Record<string, unknown> = {};
      if (typeof p.path === "string") params.path = p.path;
      if (typeof p.slot === "number") params.slot = p.slot;
      const r = await hostCall<Record<string, unknown>>(ctx, "load_state", "load_state", params);
      return okStructured("state loaded", { status: extractStatus(r) ?? await currentStatus(ctx) });
    }

    case "wait_for": {
      const params = await buildWaitForParams(p, {
        layoutsDir,
        validButtons: VALID_BUTTONS,
        getSystemId: async () => {
          const cached = bh.getSystemId();
          if (cached !== null) return cached;
          const info = await hostCall<Record<string, unknown>>(ctx, "wait_for", "get_info");
          if (typeof info.console === "string") bh.setSystemId?.(info.console);
          return typeof info.console === "string" ? info.console : null;
        },
      });
      const domain = resolvedDomain(ctx, params.domain);
      const width = params.width;
      const nbytes = widthBytes(width);
      const port = params.port ?? 0;
      if (params.hold_buttons) {
        await hostCall(ctx, "wait_for", "set_input", { port, buttons: params.hold_buttons });
      }
      let previous: number | undefined;
      let frames = 0;
      const readValue = async () => {
        const bytes = await readDomainBytes(ctx, domain, params.address, nbytes);
        return decodeWidth(bytes, width);
      };
      let current = await readValue();
      if (params.op !== "changed" && matchWaitOp(current, previous, params.op, params.value, params.mask)) {
        const status = await currentStatus(ctx);
        return okStructured("wait matched immediately", {
          matched: true, frames: 0, value: current, address: params.address, domain, status,
        });
      }
      previous = current;
      while (frames < params.max_frames) {
        const step = Math.min(params.poll_interval, params.max_frames - frames);
        await hostCall(ctx, "wait_for", "frame_advance", { count: step });
        frames += step;
        current = await readValue();
        if (matchWaitOp(current, previous, params.op, params.value, params.mask)) {
          const status = await currentStatus(ctx);
          return okStructured(`wait matched after ${frames} frame(s)`, {
            matched: true, frames, value: current, address: params.address, domain, status,
          });
        }
        previous = current;
      }
      const status = await currentStatus(ctx);
      return okStructured(`wait timed out after ${frames} frame(s)`, {
        matched: false, frames, value: current, address: params.address, domain, timeout: true, status,
      });
    }

    default:
      return null;
  }
}
