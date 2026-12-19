import type { Tool } from "@modelcontextprotocol/server";
import { decodeWidth, widthBytes } from "../memory-ops.js";
import {
  actualFramesAdvanced,
  debuggerBroke,
  hostStopBreakpointId,
  waitUntilMemory,
  withReleasedPorts,
} from "../run-scope.js";
import { buildWaitForParams, parseHoldButtons, WAIT_OPS } from "../wait-for.js";
import { captureScreenshot } from "./core.js";
import { observeLayout } from "./layouts.js";
import {
  currentStatus,
  hostCall,
  okStructured,
  readDomainBytes,
  resolvedDomain,
  tempScreenshotPath,
  VALID_BUTTONS,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

const INSPECT_PROPS = {
  observe: {
    oneOf: [
      {
        type: "object",
        required: ["layout", "group"],
        additionalProperties: false,
        properties: { layout: { type: "string" }, group: { type: "string" }, raw: { type: "boolean" } },
      },
      {
        type: "array",
        items: {
          type: "object",
          required: ["layout", "group"],
          additionalProperties: false,
          properties: { layout: { type: "string" }, group: { type: "string" }, raw: { type: "boolean" } },
        },
      },
    ],
  },
  reads: {
    type: "array",
    items: {
      type: "object",
      required: ["address"],
      additionalProperties: false,
      properties: {
        address: { type: "integer", minimum: 0 },
        domain: { type: "string" },
        width: { type: "string", enum: ["u8", "u16", "u32", "bytes"], default: "u8" },
        length: { type: "integer", minimum: 1, maximum: 4096 },
      },
    },
  },
  registers: {
    oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }],
  },
  disassemble: {
    oneOf: [
      { type: "boolean" },
      {
        type: "object",
        additionalProperties: false,
        properties: {
          address: { type: "integer", minimum: 0 },
          count: { type: "integer", minimum: 1, maximum: 64 },
        },
      },
    ],
  },
  hits: { type: "boolean" },
  screenshot: { type: "boolean" },
  events: { type: "boolean" },
  sprites: { type: "boolean" },
  palette: { type: "boolean" },
};

export const WORKFLOW_TOOLS: Tool[] = [
  {
    name: "mesen_inspect",
    description: "Read-only snapshot. Optional observe, reads, registers, disassemble, hits, screenshot, events, sprites, palette. Event/sprite/palette slices return summaries only.",
    inputSchema: {
      type: "object",
      properties: INSPECT_PROPS,
      additionalProperties: false,
    } as unknown as Tool["inputSchema"],
  },
  {
    name: "mesen_run",
    description: "Run with optional input, max_frames, wait_for, or breakpoint stop. hold_buttons and frame input apply only during this call and are released afterward without an extra frame. Returns inspect slices plus status and stop reason.",
    inputSchema: {
      type: "object",
      properties: {
        ...INSPECT_PROPS,
        frames: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              buttons: { type: "object", additionalProperties: { type: "boolean" } },
              port: { type: "integer", minimum: 0, default: 0 },
            },
          },
        },
        hold_buttons: {
          oneOf: [
            { type: "array", items: { type: "string" } },
            { type: "object", additionalProperties: { type: "boolean" } },
          ],
        },
        port: { type: "integer", minimum: 0, default: 0 },
        max_frames: { type: "integer", minimum: 1, maximum: 36000 },
        wait_for: {
          type: "object",
          additionalProperties: true,
          properties: {
            address: { type: "integer", minimum: 0 },
            domain: { type: "string" },
            width: { type: "string" },
            op: { type: "string", enum: [...WAIT_OPS] },
            value: { type: "integer" },
            max_frames: { type: "integer", minimum: 1, maximum: 36000 },
            hold_buttons: {
              oneOf: [
                { type: "array", items: { type: "string" } },
                { type: "object", additionalProperties: { type: "boolean" } },
              ],
            },
            port: { type: "integer", minimum: 0 },
            poll_interval: { type: "integer", minimum: 1, maximum: 60 },
          },
        },
        breakpoint: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { type: "string", enum: ["exec", "read", "write"] },
            address: { type: "integer", minimum: 0 },
            pause_mode: { type: "string", enum: ["frame_end", "exact"] },
          },
        },
      },
      additionalProperties: false,
    } as unknown as Tool["inputSchema"],
  },
];

function normalizeButtons(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") out[item.toLowerCase()] = true;
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      out[k.toLowerCase()] = v === true;
    }
  }
  return out;
}

async function collectInspect(
  ctx: ToolContext,
  p: Record<string, unknown>,
): Promise<{ payload: Record<string, unknown>; image?: { type: "image"; data: string; mimeType: "image/png" }; summary: string }> {
  const payload: Record<string, unknown> = { status: await currentStatus(ctx) };
  const slices: string[] = [];
  let image: { type: "image"; data: string; mimeType: "image/png" } | undefined;

  if (p.observe !== undefined) {
    const items = Array.isArray(p.observe) ? p.observe : [p.observe];
    const observed: Array<Record<string, unknown>> = [];
    for (const item of items as Array<{ layout: string; group: string; raw?: boolean }>) {
      const obs = await observeLayout(ctx, item.layout, item.group, { raw: item.raw === true, screenshot: false });
      observed.push({ layout: item.layout, group: item.group, fields: obs.fields });
    }
    payload.observe = observed.length === 1 ? observed[0] : observed;
    slices.push("observe");
  }

  if (Array.isArray(p.reads)) {
    const reads: Array<Record<string, unknown>> = [];
    for (const item of p.reads as Array<{ address: number; domain?: string; width?: string; length?: number }>) {
      const domain = resolvedDomain(ctx, item.domain);
      const width = item.width ?? "u8";
      const length = width === "bytes" ? (item.length ?? 1) : widthBytes(width);
      const bytes = await readDomainBytes(ctx, domain, item.address, length);
      reads.push({
        domain,
        address: item.address,
        width,
        ...(width === "bytes" ? { data: bytes } : { value: decodeWidth(bytes, width) }),
      });
    }
    payload.reads = reads;
    slices.push("reads");
  }

  if (p.registers) {
    const names = Array.isArray(p.registers) ? p.registers : undefined;
    const r = await hostCall<Record<string, unknown>>(ctx, "inspect", "get_registers", names ? { names } : {});
    payload.registers = r.registers ?? r;
    slices.push("registers");
  }

  if (p.disassemble) {
    const spec = p.disassemble === true ? {} : (p.disassemble as { address?: number; count?: number });
    let address = spec.address;
    if (address === undefined) {
      const regs = await hostCall<{ registers?: Record<string, number> }>(ctx, "inspect", "get_registers", { names: ["PC", "K"] });
      const pc = regs.registers?.PC ?? 0;
      const k = regs.registers?.K ?? 0;
      address = ((k & 0xff) << 16) | (pc & 0xffff);
    }
    const count = spec.count ?? 8;
    const d = await hostCall<{ instructions?: unknown[] }>(ctx, "inspect", "disassemble", { address, count });
    payload.disassemble = d.instructions ?? [];
    slices.push("disassemble");
  }

  if (p.hits === true) {
    const h = await hostCall<Record<string, unknown>>(ctx, "inspect", "get_breakpoint_hits", { limit: 50, clear: false });
    payload.hits = h.hits ?? [];
    slices.push("hits");
  }

  if (p.screenshot === true) {
    const shot = await captureScreenshot(ctx, tempScreenshotPath("mesen-inspect"));
    payload.screenshot = { path: shot.path, width: shot.width, height: shot.height, frame: shot.frame };
    if (shot.image) image = shot.image;
    else payload.screenshot_error = shot.error;
    slices.push("screenshot");
  }

  if (p.events === true) {
    const snap = await hostCall<Record<string, unknown>>(ctx, "inspect", "events", { action: "snapshot" });
    payload.events = { total: snap.count ?? 0 };
    slices.push("events");
  }

  if (p.sprites === true) {
    const view = await hostCall<Record<string, unknown>>(ctx, "inspect", "ppu_view", { kind: "sprites", limit: 1, offset: 0 });
    payload.sprites = { total: view.total ?? 0, visible: view.visible_count ?? 0 };
    slices.push("sprites");
  }

  if (p.palette === true) {
    const view = await hostCall<Record<string, unknown>>(ctx, "inspect", "ppu_view", { kind: "palette" });
    payload.palette = { color_count: view.color_count ?? 0, cgram_size: view.cgram_size ?? 0 };
    slices.push("palette");
  }

  return {
    payload,
    image,
    summary: slices.length > 0 ? `inspect ${slices.join(",")}` : "inspect status",
  };
}

async function resolveRunBreakpointId(
  ctx: ToolContext,
  ownedId: string | null,
  hostStatus: Record<string, unknown> | undefined,
): Promise<string | null> {
  const hits = await hostCall<{ hits?: Array<{ id?: string }> }>(ctx, "run", "get_breakpoint_hits", {
    limit: 20,
    clear: false,
  });
  const hitIds = (hits.hits ?? []).map((h) => h.id).filter((id): id is string => typeof id === "string");
  const statusId = hostStopBreakpointId(hostStatus);
  if (ownedId && (hitIds.includes(ownedId) || statusId === ownedId)) return ownedId;
  if (statusId && statusId !== ownedId) return statusId;
  const unrelated = hitIds.find((id) => id !== ownedId);
  return unrelated ?? statusId;
}

export async function handleWorkflowTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  if (name === "inspect") {
    const inspect = await collectInspect(ctx, p);
    return okStructured(inspect.summary, inspect.payload, inspect.image);
  }

  if (name !== "run") return null;

  const usingFrames = Array.isArray(p.frames) && p.frames.length > 0;
  const usingWait = !usingFrames && p.wait_for && typeof p.wait_for === "object";
  const waitRaw = usingWait ? (p.wait_for as Record<string, unknown>) : null;
  const topPort = typeof p.port === "number" ? p.port : 0;
  const waitHoldRaw = waitRaw ? (waitRaw.hold_buttons ?? p.hold_buttons) : undefined;
  const waitPort = waitRaw
    ? (typeof waitRaw.port === "number" ? waitRaw.port : topPort)
    : topPort;
  const waitParams = waitRaw
    ? await buildWaitForParams(
        {
          ...waitRaw,
          max_frames: waitRaw.max_frames ?? p.max_frames ?? 600,
          ...(waitHoldRaw !== undefined ? { hold_buttons: waitHoldRaw } : {}),
          port: waitPort,
        },
        {
          layoutsDir: ctx.layoutsDir,
          validButtons: VALID_BUTTONS,
          getSystemId: async () => ctx.bh.getSystemId(),
        },
      )
    : null;

  const topHold =
    !usingWait && p.hold_buttons !== undefined
      ? parseHoldButtons(p.hold_buttons, VALID_BUTTONS)
      : waitParams?.hold_buttons;

  const touched = new Set<number>();
  let ownedBpId: string | null = null;
  let primary: unknown;
  let result: ToolResult | undefined;

  try {
    result = await withReleasedPorts(ctx, "run", touched, async () => {
      let stopReason = "max_frames";
      let framesAdvanced = 0;
      let waitResult: Record<string, unknown> | undefined;
      let debuggerBreak = false;

      if (usingFrames) {
        if (topHold) {
          touched.add(topPort);
          await hostCall(ctx, "run", "set_input", { port: topPort, buttons: topHold });
        }
      } else if (waitParams?.hold_buttons) {
        const port = waitParams.port ?? waitPort;
        touched.add(port);
        await hostCall(ctx, "run", "set_input", { port, buttons: waitParams.hold_buttons });
      } else if (topHold) {
        touched.add(topPort);
        await hostCall(ctx, "run", "set_input", { port: topPort, buttons: topHold });
      }

      if (p.breakpoint && typeof p.breakpoint === "object") {
        const bp = p.breakpoint as { type?: string; address?: number; pause_mode?: string };
        const added = await hostCall<{ id?: string }>(ctx, "run", "add_breakpoint", {
          type: bp.type ?? "exec",
          address: bp.address ?? 0,
          pause_on_hit: true,
          pause_mode: bp.pause_mode ?? "frame_end",
          once: true,
        });
        ownedBpId = typeof added.id === "string" ? added.id : null;
      }

      if (usingFrames) {
        for (const fr of p.frames as Array<{ buttons?: Record<string, boolean>; port?: number }>) {
          const port = fr.port ?? topPort;
          touched.add(port);
          await hostCall(ctx, "run", "set_input", {
            port,
            buttons: normalizeButtons(fr.buttons ?? {}),
          });
          const adv = await hostCall<Record<string, unknown>>(ctx, "run", "frame_advance", { count: 1 });
          framesAdvanced += actualFramesAdvanced(adv);
          if (debuggerBroke(adv)) {
            debuggerBreak = true;
            stopReason = "breakpoint";
            break;
          }
        }
        if (stopReason !== "breakpoint") stopReason = "sequence";
      } else if (waitParams) {
        const wait = await waitUntilMemory(ctx, "run", waitParams);
        framesAdvanced = wait.frames;
        waitResult = { ...wait };
        if (wait.debugger_break) {
          debuggerBreak = true;
          stopReason = "breakpoint";
        } else {
          stopReason = wait.matched ? "wait" : "timeout";
        }
      } else {
        const maxFrames = typeof p.max_frames === "number" ? p.max_frames : 1;
        const adv = await hostCall<Record<string, unknown>>(ctx, "run", "frame_advance", { count: maxFrames });
        framesAdvanced = actualFramesAdvanced(adv);
        if (debuggerBroke(adv)) {
          debuggerBreak = true;
          stopReason = "breakpoint";
        }
      }

      if (!debuggerBreak && ownedBpId) {
        const hits = await hostCall<{ hits?: Array<{ id?: string }> }>(ctx, "run", "get_breakpoint_hits", {
          limit: 20,
          clear: false,
        });
        if ((hits.hits ?? []).some((h) => h.id === ownedBpId)) {
          debuggerBreak = true;
          stopReason = "breakpoint";
        }
      }

      await hostCall(ctx, "run", "pause");
      const inspect = await collectInspect(ctx, p);
      const status = inspect.payload.status as Record<string, unknown>;
      let reportedBp: string | null = null;
      if (stopReason === "breakpoint") {
        reportedBp = await resolveRunBreakpointId(ctx, ownedBpId, status);
      }
      if (status && typeof status === "object") {
        status.stop = { reason: stopReason, breakpoint_id: reportedBp };
      }
      return okStructured(`run stopped: ${stopReason}`, {
        ...inspect.payload,
        frames_advanced: framesAdvanced,
        stop_reason: stopReason,
        wait: waitResult,
        status,
      }, inspect.image);
    });
  } catch (err) {
    primary = err;
  } finally {
    if (ownedBpId) {
      try {
        await hostCall(ctx, "run", "remove_breakpoint", { id: ownedBpId });
      } catch (cleanupErr) {
        if (primary === undefined) primary = cleanupErr;
      }
    }
  }
  if (primary !== undefined) throw primary;
  return result!;
}
