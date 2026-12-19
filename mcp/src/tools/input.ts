import type { Tool } from "@modelcontextprotocol/server";
import { decodeWidth, widthBytes } from "../memory-ops.js";
import { captureScreenshot } from "./core.js";
import { actualFramesAdvanced, debuggerBroke, withReleasedPorts } from "../run-scope.js";
import {
  hostCall,
  okStructured,
  readDomainBytes,
  resolvedDomain,
  tempScreenshotPath,
  currentStatus,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const INPUT_TOOLS: Tool[] = [
  {
    name: "mesen_press_buttons",
    description: "One-frame button poke on a 0-based port. Does not advance a frame. Returns status.",
    inputSchema: {
      type: "object",
      required: ["buttons"],
      properties: {
        buttons: { type: "object", additionalProperties: { type: "boolean" } },
        port: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_press_buttons_multi",
    description: "One-frame poke for multiple 0-based ports. Does not advance a frame.",
    inputSchema: {
      type: "object",
      required: ["ports"],
      properties: {
        ports: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["port", "buttons"],
            additionalProperties: false,
            properties: {
              port: { type: "integer", minimum: 0 },
              buttons: { type: "object", additionalProperties: { type: "boolean" } },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_play_input_sequence",
    description: "Play per-frame input and advance one frame per entry. Input applies only during this call and is released afterward without an extra frame. Returns status.",
    inputSchema: {
      type: "object",
      required: ["frames"],
      properties: {
        frames: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              buttons: { type: "object", additionalProperties: { type: "boolean" } },
              port: { type: "integer", minimum: 0, default: 0 },
            },
          },
        },
        screenshot_every: { type: "integer", minimum: 1 },
        observe_memory: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "address", "width"],
            additionalProperties: false,
            properties: {
              name: { type: "string" },
              domain: { type: "string" },
              address: { type: "integer", minimum: 0 },
              width: { type: "string", enum: ["u8", "u16", "u32"] },
            },
          },
        },
        stop_on_memory_change: {
          type: "object",
          required: ["address", "width"],
          additionalProperties: false,
          properties: {
            domain: { type: "string" },
            address: { type: "integer", minimum: 0 },
            width: { type: "string", enum: ["u8", "u16", "u32"] },
          },
        },
      },
      additionalProperties: false,
    },
  },
];

function normalizeButtons(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k.toLowerCase()] = v === true;
  }
  return out;
}

async function observeMemory(
  ctx: ToolContext,
  entries: Array<{ name: string; domain?: string; address: number; width: string }>,
): Promise<Record<string, number>> {
  const memory: Record<string, number> = {};
  for (const e of entries) {
    const domain = resolvedDomain(ctx, e.domain);
    const bytes = await readDomainBytes(ctx, domain, e.address, widthBytes(e.width));
    memory[e.name] = decodeWidth(bytes, e.width);
  }
  return memory;
}

export async function handleInputTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  switch (name) {
    case "press_buttons": {
      const port = typeof p.port === "number" ? p.port : 0;
      const buttons = normalizeButtons(p.buttons);
      await hostCall(ctx, "press_buttons", "set_input", { buttons, port, once: true });
      const pressed = Object.entries(buttons).filter(([, v]) => v).map(([k]) => k);
      const status = await currentStatus(ctx);
      return okStructured(`poked port ${port}: ${pressed.join("+") || "released"}`, {
        port, buttons, once: true, status,
      });
    }

    case "press_buttons_multi": {
      const ports = p.ports as Array<{ port: number; buttons: Record<string, boolean> }>;
      for (const e of ports) {
        await hostCall(ctx, "press_buttons_multi", "set_input", {
          port: e.port,
          buttons: normalizeButtons(e.buttons),
          once: true,
        });
      }
      const status = await currentStatus(ctx);
      return okStructured(`poked ${ports.length} port(s)`, { ports: ports.length, status });
    }

    case "play_input_sequence": {
      const frames = p.frames as Array<{ buttons?: Record<string, boolean>; port?: number }>;
      const observe = Array.isArray(p.observe_memory)
        ? (p.observe_memory as Array<{ name: string; domain?: string; address: number; width: string }>)
        : [];
      const screenshotEvery = typeof p.screenshot_every === "number" ? p.screenshot_every : undefined;
      const stop = p.stop_on_memory_change as
        | { domain?: string; address: number; width: string }
        | undefined;

      let baseline: number | undefined;
      if (stop) {
        const domain = resolvedDomain(ctx, stop.domain);
        const bytes = await readDomainBytes(ctx, domain, stop.address, widthBytes(stop.width));
        baseline = decodeWidth(bytes, stop.width);
      }

      const observations: Array<Record<string, unknown>> = [];
      let played = 0;
      let stopReason: string | undefined;
      let image: { type: "image"; data: string; mimeType: "image/png" } | undefined;
      const touched = new Set<number>();

      return await withReleasedPorts(ctx, "play_input_sequence", touched, async () => {
        for (let i = 0; i < frames.length; i++) {
          const fr = frames[i];
          const port = fr.port ?? 0;
          touched.add(port);
          await hostCall(ctx, "play_input_sequence", "set_input", {
            port,
            buttons: normalizeButtons(fr.buttons ?? {}),
          });
          const adv = await hostCall<Record<string, unknown>>(ctx, "play_input_sequence", "frame_advance", { count: 1 });
          played += actualFramesAdvanced(adv);
          const broke = debuggerBroke(adv);

          let changed = false;
          if (stop) {
            const domain = resolvedDomain(ctx, stop.domain);
            const bytes = await readDomainBytes(ctx, domain, stop.address, widthBytes(stop.width));
            const now = decodeWidth(bytes, stop.width);
            if (baseline !== undefined && now !== baseline) {
              changed = true;
              stopReason = "memory_changed";
            }
          }
          if (broke) stopReason = "breakpoint";

          const isLast = i === frames.length - 1 || changed || broke;
          if (screenshotEvery !== undefined || observe.length > 0) {
            if (changed || broke || isLast || (screenshotEvery !== undefined && played % screenshotEvery === 0)) {
              const rec: Record<string, unknown> = { frame_offset: played };
              if (observe.length > 0) rec.memory = await observeMemory(ctx, observe);
              if (screenshotEvery !== undefined && (changed || broke || isLast || played % screenshotEvery === 0)) {
                const shot = await captureScreenshot(ctx, tempScreenshotPath("obs"));
                rec.path = shot.path;
                rec.width = shot.width;
                rec.height = shot.height;
                if (shot.image && !image) image = shot.image;
              }
              observations.push(rec);
            }
          }
          if (changed || broke) break;
        }

        const status = await currentStatus(ctx);
        return okStructured(
          `played ${played} frame(s)${stopReason ? `, stopped: ${stopReason}` : ""}`,
          { played, stop_reason: stopReason ?? null, observations, status },
          image,
        );
      });
    }

    default:
      return null;
  }
}
