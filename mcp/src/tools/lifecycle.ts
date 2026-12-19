import fs from "node:fs";
import path from "node:path";
import type { Tool } from "@modelcontextprotocol/server";
import { clearMemorySnapshots } from "./memory.js";
import {
  currentStatus,
  hostCall,
  okStructured,
  paginate,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

function sameRomPath(a: string, b: string): boolean {
  const resolvedA = path.resolve(a);
  const resolvedB = path.resolve(b);
  return process.platform === "win32"
    ? resolvedA.toLowerCase() === resolvedB.toLowerCase()
    : resolvedA === resolvedB;
}

export const LIFECYCLE_TOOLS: Tool[] = [
  {
    name: "mesen_state",
    description: "Named savestate slots: save|load|list|delete, optional file path.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["save", "load", "list", "delete"] },
        name: { type: "string" },
        path: { type: "string" },
        slot: { type: "integer", minimum: 1 },
        all: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_layers",
    description: "SNES PPU layers get|set. Other consoles return unsupported.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "set"] },
        layers: { type: "object", additionalProperties: { type: "boolean" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_load_rom",
    description: "Load a ROM into the running AutomationHost. Returns status.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_close_rom",
    description: "Close the currently loaded ROM. Returns status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "mesen_launch",
    description: "Start, stop, restart, or status of a headless AutomationHost. visible:true is unsupported.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["start", "stop", "restart", "status"] },
        rom: { type: "string" },
        movie: { type: "string" },
        exe: { type: "string" },
        mute: { type: "boolean" },
        unthrottled: { type: "boolean" },
        visible: { type: "boolean" },
        reuse: { type: "boolean", default: false },
        wait_ready: { type: "boolean", default: false },
        timeout_ms: { type: "integer", minimum: 1000, maximum: 120000, default: 20000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_movie",
    description: "Movie status|play|stop|save|record using Mesen movies and the existing importer.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["status", "play", "stop", "save", "record"] },
        path: { type: "string" },
        save_changes: { type: "boolean" },
        filename: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_rewind",
    description: "Commit the live emulator back by frame count. Requires pause and recorded history. Returns status.",
    inputSchema: {
      type: "object",
      properties: {
        frames: { type: "integer", minimum: 1, maximum: 3600, default: 1 },
        timeout_ms: { type: "integer", minimum: 1, default: 20000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mesen_speed",
    description: "Speed get|set. frameskip other than 0 is rejected.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["get", "set"] },
        percent: { type: "integer", minimum: 1, maximum: 6400 },
        frameskip: { type: "integer", minimum: 0, maximum: 60 },
        unthrottled: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
];

export async function handleLifecycleTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  const { bh, opts } = ctx;

  switch (name) {
    case "state": {
      if (p.action === "save" || p.action === "load" || p.action === "list" || p.action === "delete") {
        if ((p.action === "load" || (p.action === "delete" && p.all !== true)) &&
            typeof p.name !== "string" && typeof p.path !== "string" && typeof p.slot !== "number") {
          throw new Error(`state(action='${p.action}') requires name, path, or slot`);
        }
        const params: Record<string, unknown> = { action: p.action };
        if (typeof p.name === "string" && p.name.length > 0) params.name = p.name;
        if (typeof p.path === "string" && p.path.length > 0) params.path = p.path;
        if (typeof p.slot === "number") params.slot = p.slot;
        if (p.all === true) params.all = true;
        const r = await hostCall<Record<string, unknown>>(ctx, "state", "state", params);
        if (p.action === "list") {
          const states = Array.isArray(r.states) ? r.states : [];
          const page = paginate(states, p.limit, p.offset);
          return okStructured(`${page.total} state(s)`, {
            states: page.items, limit: page.limit, offset: page.offset, total: page.total, has_more: page.has_more,
          });
        }
        return okStructured(`state ${String(p.action)}`, { ...r, status: r.status ?? await currentStatus(ctx) });
      }
      throw new Error(`state requires action save, load, list, or delete (got ${String(p.action)})`);
    }

    case "layers": {
      if (p.action === "get") {
        const r = await hostCall<Record<string, unknown>>(ctx, "layers", "layers_get");
        return okStructured("layers", r);
      }
      if (p.action === "set") {
        if (!p.layers || typeof p.layers !== "object" || Array.isArray(p.layers)) {
          throw new Error("layers(action='set') requires layers object");
        }
        const r = await hostCall<Record<string, unknown>>(ctx, "layers", "layers_set", { layers: p.layers });
        return okStructured("layers set", { ...r, status: await currentStatus(ctx) });
      }
      throw new Error(`layers requires action get or set (got ${String(p.action)})`);
    }

    case "load_rom": {
      if (typeof p.path !== "string" || p.path.length === 0) {
        throw new Error("load_rom requires a non-empty path");
      }
      if (!fs.existsSync(p.path)) {
        throw new Error(`ROM file not found: ${p.path}`);
      }
      const raw = await hostCall<Record<string, unknown>>(ctx, "load_rom", "load_rom", { path: p.path });
      if (typeof raw.console === "string") bh.setSystemId?.(raw.console);
      opts.launcher?.setRom(p.path);
      clearMemorySnapshots();
      return okStructured(`loaded ${path.basename(p.path)}`, raw);
    }

    case "close_rom": {
      const r = await hostCall<Record<string, unknown>>(ctx, "close_rom", "close_rom");
      bh.setSystemId?.(null);
      opts.launcher?.setRom(null);
      clearMemorySnapshots();
      return okStructured("rom closed", r ?? { closed: true });
    }

    case "launch": {
      const launcher = opts.launcher;
      if (!launcher) {
        throw new Error("launch is unavailable: no launcher configured");
      }
      if (p.visible === true) {
        throw new Error("Window visibility is unsupported: AutomationHost is headless.");
      }
      if (p.action === "status") {
        return okStructured("launch status", launcher.status() as unknown as Record<string, unknown>);
      }
      if (p.action === "stop") {
        const stopped = await launcher.stop();
        return okStructured("stopped", stopped as unknown as Record<string, unknown>);
      }
      if (p.action === "start" || p.action === "restart") {
        if (p.action === "restart" && (typeof p.rom !== "string" || p.rom.length === 0)) {
          throw new Error("launch(action='restart') requires rom");
        }
        const launchOpts = {
          ...(typeof p.rom === "string" && p.rom.length > 0 ? { rom: p.rom } : {}),
          ...(typeof p.exe === "string" && p.exe.length > 0 ? { exe: p.exe } : {}),
          ...(typeof p.mute === "boolean" ? { mute: p.mute } : {}),
          ...(typeof p.unthrottled === "boolean" ? { unthrottled: p.unthrottled } : {}),
          visible: false,
        };
        let status = launcher.status() as ReturnType<typeof launcher.status> & { reused?: boolean; ready?: boolean };
        if (p.action === "start" && p.reuse === true) {
          const current = launcher.status();
          if (current.running) {
            if (!p.rom || (current.rom && typeof p.rom === "string" && sameRomPath(current.rom, p.rom)) || (!current.rom && !p.rom)) {
              status = { ...current, reused: true };
            } else if (current.rom && typeof p.rom === "string" && !sameRomPath(current.rom, p.rom)) {
              throw new Error(
                `Managed AutomationHost is already running with a different ROM (${current.rom}). Use load_rom to switch, or launch with action restart.`,
              );
            } else {
              status = { ...current, reused: true };
            }
          } else {
            status = launcher.start(launchOpts);
          }
        } else {
          status = p.action === "start" ? launcher.start(launchOpts) : await launcher.restart(launchOpts);
        }
        if (typeof p.movie === "string" && p.movie.length > 0) {
          const movieDeadline = Date.now() + (typeof p.timeout_ms === "number" ? p.timeout_ms : 20000);
          while (true) {
            try {
              await bh.call("ping");
              break;
            } catch {
              if (Date.now() >= movieDeadline) {
                if (!status.reused) await launcher.stop();
                throw new Error("AutomationHost did not become ready before movie playback");
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
          await bh.call("movie_play", { path: p.movie });
        }
        if (p.wait_ready === true) {
          const timeoutMs = typeof p.timeout_ms === "number" ? p.timeout_ms : 20000;
          const deadline = Date.now() + timeoutMs;
          while (true) {
            try {
              await bh.call("ping");
              return okStructured("ready", { ...status, ready: true });
            } catch {
              const remaining = deadline - Date.now();
              if (remaining <= 0) {
                if (!status.reused) await launcher.stop();
                throw new Error(`AutomationHost did not become ready within ${timeoutMs}ms`);
              }
              await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
            }
          }
        }
        return okStructured("started", status as unknown as Record<string, unknown>);
      }
      throw new Error(`launch requires action start, stop, restart, or status (got ${String(p.action)})`);
    }

    case "movie": {
      if (p.action === "status") {
        return okStructured("movie status", await hostCall(ctx, "movie", "movie_status") as Record<string, unknown>);
      }
      if (p.action === "play") {
        if (typeof p.path !== "string" || p.path.length === 0) {
          throw new Error("movie(action='play') requires path");
        }
        return okStructured("movie playing", {
          ...(await hostCall(ctx, "movie", "movie_play", { path: p.path }) as Record<string, unknown>),
          status: await currentStatus(ctx),
        });
      }
      if (p.action === "stop") {
        return okStructured("movie stopped", {
          ...(await hostCall(ctx, "movie", "movie_stop", { save_changes: p.save_changes === true }) as Record<string, unknown>),
          status: await currentStatus(ctx),
        });
      }
      if (p.action === "save") {
        const params: Record<string, unknown> = {};
        if (typeof p.filename === "string" && p.filename.length > 0) params.filename = p.filename;
        return okStructured("movie saved", await hostCall(ctx, "movie", "movie_save", params) as Record<string, unknown>);
      }
      if (p.action === "record") {
        if (typeof p.path !== "string" || p.path.length === 0) {
          throw new Error("movie(action='record') requires path");
        }
        return okStructured("movie recording", {
          ...(await hostCall(ctx, "movie", "movie_record", { path: p.path }) as Record<string, unknown>),
          status: await currentStatus(ctx),
        });
      }
      throw new Error(`movie requires action status, play, stop, save, or record (got ${String(p.action)})`);
    }

    case "rewind": {
      const r = await hostCall<Record<string, unknown>>(ctx, "rewind", "rewind", {
        frames: p.frames ?? 1,
        timeout_ms: p.timeout_ms ?? 20000,
      });
      return okStructured(`rewind ${String(r.frames_rewound ?? p.frames ?? 1)}`, { ...r, status: r.status ?? await currentStatus(ctx) });
    }

    case "speed": {
      if (p.action === "get") {
        return okStructured("speed", await hostCall(ctx, "speed", "get_speed") as Record<string, unknown>);
      }
      if (p.action === "set") {
        if (p.percent === undefined && p.frameskip === undefined && p.unthrottled === undefined) {
          throw new Error("speed(action='set') requires percent, frameskip, or unthrottled");
        }
        const params: Record<string, unknown> = {};
        if (p.percent !== undefined) params.percent = p.percent;
        if (p.frameskip !== undefined) params.frameskip = p.frameskip;
        if (p.unthrottled !== undefined) params.unthrottled = p.unthrottled;
        return okStructured("speed set", {
          ...(await hostCall(ctx, "speed", "set_speed", params) as Record<string, unknown>),
          status: await currentStatus(ctx),
        });
      }
      throw new Error(`speed requires action get or set (got ${String(p.action)})`);
    }

    default:
      return null;
  }
}
