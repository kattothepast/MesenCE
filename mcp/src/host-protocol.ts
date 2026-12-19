/**
 * AutomationHost protocol v2. Authoritative details live in
 * AutomationHost/PROTOCOL.md.
 */

export const HOST_METHODS = [
  "ping",
  "get_info",
  "load_rom",
  "close_rom",
  "pause",
  "unpause",
  "frame_advance",
  "reset",
  "read_range",
  "write_range",
  "screenshot",
  "save_state",
  "load_state",
  "mem_state",
  "state",
  "set_input",
  "get_registers",
  "set_register",
  "disassemble",
  "add_breakpoint",
  "remove_breakpoint",
  "list_breakpoints",
  "get_breakpoint_hits",
  "layers_get",
  "layers_set",
  "get_speed",
  "set_speed",
  "movie_status",
  "movie_play",
  "movie_stop",
  "movie_save",
  "movie_record",
  "step",
  "rewind",
  "eval",
  "callstack",
  "get_cpu_state",
  "set_cpu_state",
  "get_ppu_state",
  "set_ppu_state",
  "trace",
  "freeze",
  "access_counts",
  "cdl",
  "labels",
  "events",
  "ppu_view",
  "assemble",
  "cheats",
  "profiler",
  "shutdown",
] as const;

export type HostMethod = (typeof HOST_METHODS)[number];

export const HOST_METHOD_SET = new Set<string>(HOST_METHODS);

export interface HostRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export function isHostFailure(msg: unknown): boolean {
  if (typeof msg !== "object" || msg === null) return false;
  const rec = msg as Record<string, unknown>;
  if (rec.ok === false) return true;
  return "error" in rec && typeof rec.error === "object" && rec.error !== null;
}

export function unimplementedHostMethodError(tool: string, method: string): Error {
  return new Error(
    `${tool} requires host method "${method}", which this AutomationHost does not implement. See AutomationHost/PROTOCOL.md.`,
  );
}

export function hostNotRunningError(tool: string): Error {
  return new Error(
    `${tool} needs a running Mesen AutomationHost. Call mesen_launch with action "start".`,
  );
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function coerceBytes(result: unknown): number[] {
  if (Array.isArray(result)) {
    return result.map((v) => Number(v) & 0xff);
  }
  const rec = asRecord(result);
  if (!rec) {
    throw new Error(`read_range returned an unexpected result: ${JSON.stringify(result)}`);
  }
  if (typeof rec.data === "string") {
    return Array.from(Buffer.from(rec.data, "base64"));
  }
  if (Array.isArray(rec.data)) {
    return rec.data.map((v) => Number(v) & 0xff);
  }
  throw new Error(`read_range result is missing data: ${JSON.stringify(result)}`);
}

export function screenshotPngBase64(result: unknown): {
  png: string;
  width?: number;
  height?: number;
  frame?: number;
} {
  const rec = asRecord(result);
  if (!rec) {
    throw new Error(`screenshot returned an unexpected result: ${JSON.stringify(result)}`);
  }
  const png = typeof rec.png_base64 === "string" ? rec.png_base64 : "";
  if (!png) {
    throw new Error(`screenshot result is missing PNG data: ${JSON.stringify(result)}`);
  }
  return {
    png,
    width: typeof rec.width === "number" ? rec.width : undefined,
    height: typeof rec.height === "number" ? rec.height : undefined,
    frame: typeof rec.frame_index === "number" ? rec.frame_index : undefined,
  };
}

export function looksLikeUnknownMethod(message: string): boolean {
  return /unknown method|not implemented|unimplemented|unsupported method|method not found/i.test(message);
}

export interface HostStatus {
  console: string | null;
  rom: string | null;
  frame: number | null;
  paused: boolean | null;
  master_clock: number | null;
  stop: { reason: string; breakpoint_id: string | null };
}

export function extractStatus(result: unknown): HostStatus | null {
  const rec = asRecord(result);
  if (!rec) return null;
  const status = asRecord(rec.status) ?? rec;
  const stop = asRecord(status.stop);
  if (
    status.console === undefined &&
    status.frame === undefined &&
    status.frame_count === undefined &&
    status.paused === undefined
  ) {
    return rec.status ? extractStatus(rec.status) : null;
  }
  return {
    console: typeof status.console === "string" ? status.console : null,
    rom: typeof status.rom === "string" ? status.rom :
      typeof status.rom_name === "string" ? status.rom_name : null,
    frame: typeof status.frame === "number" ? status.frame :
      typeof status.frame_count === "number" ? status.frame_count : null,
    paused: typeof status.paused === "boolean" ? status.paused : null,
    master_clock: typeof status.master_clock === "number" ? status.master_clock : null,
    stop: {
      reason: typeof stop?.reason === "string" ? stop.reason : "none",
      breakpoint_id: typeof stop?.breakpoint_id === "string" ? stop.breakpoint_id : null,
    },
  };
}
