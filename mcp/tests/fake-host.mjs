#!/usr/bin/env node
/**
 * Minimal AutomationHost stand-in for unit tests.
 * Matches AutomationHost protocol v2. No ROM required.
 */
import fs from "node:fs";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z4BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const homeIdx = process.argv.indexOf("--home");
const romIdx = process.argv.indexOf("--rom");
const home = homeIdx >= 0 ? process.argv[homeIdx + 1] : null;
let rom = romIdx >= 0 ? process.argv[romIdx + 1] : null;

if (home) fs.mkdirSync(home, { recursive: true });

const ram = {
  snesWorkRam: Buffer.alloc(0x20000, 0),
  snesVideoRam: Buffer.alloc(0x10000, 0),
  snesCgRam: Buffer.alloc(0x200, 0),
  snesSaveRam: Buffer.alloc(0x2000, 0),
  snesPrgRom: Buffer.alloc(0x10000, 0),
  snesSpriteRam: Buffer.alloc(0x220, 0),
  snesMemory: Buffer.alloc(0x10000, 0),
};

let frame = 0;
let paused = true;
let masterClock = 0;
let buf = "";
const namedStates = new Map();
let stopReason = "none";

function domainBuf(name) {
  const key = String(name ?? "snesWorkRam");
  const b = ram[key];
  if (!b) throw Object.assign(new Error(`Unknown memory domain: ${name}`), { code: "invalid_domain" });
  return b;
}

function status() {
  return {
    console: rom ? "snes" : "unknown",
    rom: rom ?? null,
    frame,
    paused,
    master_clock: masterClock,
    stop: { reason: stopReason, breakpoint_id: null },
  };
}

function info() {
  return {
    protocol_version: 2,
    running: Boolean(rom),
    paused,
    frame_count: frame,
    frame,
    master_clock: masterClock,
    master_clock_rate: 21477270,
    console: rom ? "snes" : "unknown",
    rom_path: rom ?? "",
    rom_name: rom ?? "",
    rom: rom ?? "",
    screen_width: 256,
    screen_height: 224,
    domains: Object.keys(ram),
    default_domain: "snesWorkRam",
    buttons: ["a", "b", "x", "y", "l", "r", "up", "down", "left", "right", "select", "start"],
    cpus: rom ? ["snes"] : [],
    capabilities: { step: true, eval: true, callstack: true, trace: true, freeze: true, access_counts: true, cdl: true, labels: true, layers: true, ppu_state: true, cpu_state: true, events: true, ppu_view: true, assemble: true, cheats: true, profiler: true },
    status: status(),
  };
}

function withStatus(result, reason) {
  stopReason = reason;
  return { ...result, status: status() };
}

function handle(method, params = {}) {
  switch (method) {
    case "ping":
      return { pong: true, protocol_version: 2 };
    case "get_info":
      return info();
    case "load_rom":
      rom = params.path ?? rom;
      frame = 0;
      masterClock = 0;
      paused = true;
      return withStatus(info(), "load_rom");
    case "close_rom":
      rom = null;
      return withStatus(info(), "close_rom");
    case "pause":
      paused = true;
      return withStatus({}, "pause");
    case "unpause":
      paused = false;
      return withStatus({}, "unpause");
    case "reset":
      frame = 0;
      masterClock = 0;
      ram.snesWorkRam.fill(0);
      return withStatus(info(), "reset");
    case "frame_advance": {
      const count = Number(params.count ?? 1);
      frame += count;
      masterClock += count * 357366;
      ram.snesWorkRam[0] = (ram.snesWorkRam[0] + count) & 0xff;
      paused = true;
      return withStatus({ frames_advanced: count, frame_count: frame, paused, debugger_break: false }, "frame_advance");
    }
    case "read_range": {
      const b = domainBuf(params.domain ?? "snesWorkRam");
      const address = Number(params.address ?? 0);
      const length = Number(params.length ?? 1);
      if (address < 0 || address + length > b.length) throw new Error("read_range out of range");
      return {
        domain: params.domain,
        address,
        length,
        data: b.subarray(address, address + length).toString("base64"),
      };
    }
    case "write_range": {
      const b = domainBuf(params.domain ?? "snesWorkRam");
      const address = Number(params.address ?? 0);
      const bytes = Buffer.from(String(params.data ?? ""), "base64");
      if (address < 0 || address + bytes.length > b.length) throw new Error("write_range out of range");
      bytes.copy(b, address);
      return withStatus({ domain: params.domain, address, length: bytes.length }, "none");
    }
    case "screenshot":
      return { frame_index: frame, width: 256, height: 224, png_base64: PNG_1X1 };
    case "save_state":
      fs.writeFileSync(params.path, Buffer.from(JSON.stringify({ frame, ram: ram.snesWorkRam.toString("base64") })));
      return { path: params.path };
    case "load_state": {
      const raw = JSON.parse(fs.readFileSync(params.path, "utf8"));
      frame = raw.frame ?? 0;
      ram.snesWorkRam = Buffer.from(raw.ram, "base64");
      return withStatus(info(), "load_state");
    }
    case "mem_state": {
      if (params.op === "save") {
        return { op: "save", data: ram.snesWorkRam.toString("base64") };
      }
      if (params.op === "load") {
        ram.snesWorkRam = Buffer.from(String(params.data ?? ""), "base64");
        return withStatus(info(), "load_state");
      }
      throw new Error("mem_state op must be save or load");
    }
    case "state": {
      const action = params.action;
      if (action === "list") {
        const states = Array.from(namedStates.keys()).map((name) => ({ name }));
        return { states, total: states.length, has_more: false };
      }
      if (action === "save") {
        const name = params.name || `state-${namedStates.size + 1}`;
        namedStates.set(name, ram.snesWorkRam.toString("base64"));
        return withStatus({ name, saved: true }, "none");
      }
      if (action === "load") {
        const data = namedStates.get(params.name);
        if (!data) throw Object.assign(new Error(`Unknown named state: ${params.name}`), { code: "invalid_state" });
        ram.snesWorkRam = Buffer.from(data, "base64");
        return withStatus({ name: params.name }, "load_state");
      }
      if (action === "delete") {
        const deleted = [];
        if (params.all) {
          deleted.push(...namedStates.keys());
          namedStates.clear();
        } else if (params.name && namedStates.delete(params.name)) {
          deleted.push(params.name);
        }
        return withStatus({ deleted, remaining: namedStates.size }, "none");
      }
      throw new Error("state action must be save, load, list, or delete");
    }
    case "set_input":
      return withStatus({ port: params.port ?? 0, once: params.once === true, applied_on: params.once === true ? "next_frame_only" : "next_input_poll" }, "none");
    case "get_registers":
      return { registers: { A: 0, X: 0, Y: 0, SP: 0x1fff, D: 0, PC: 0x8000, K: 0, DBR: 0, PS: 0x34, E: 0 }, cycles: 0, master_clock: masterClock };
    case "set_register":
      return withStatus({ name: params.name, value: params.value ?? 0 }, "none");
    case "disassemble":
      return { instructions: [{ address: Number(params.address ?? 0), disasm: "WAI", length: 1 }] };
    case "add_breakpoint":
      return { id: "bp-1", type: params.type ?? "exec", address: params.address ?? 0, pause_on_hit: params.pause_on_hit !== false, pause_mode: params.pause_mode ?? "frame_end" };
    case "remove_breakpoint":
      return { removed: params.id ? [params.id] : [], remaining: 0 };
    case "list_breakpoints":
      return { breakpoints: [], scopes: ["snesMemory"] };
    case "get_breakpoint_hits":
      return { hits: [], dropped: 0, remaining: 0 };
    case "layers_get":
      return { system: "snes", layers: { bg1: true, bg2: true, bg3: true, bg4: true, sprites: true } };
    case "layers_set":
      return { system: "snes", layers: { ...(params.layers ?? {}), sprites: true } };
    case "get_speed":
      return { percent: 100, frameskip: 0, unthrottled: true, frame_skipping_disabled: true, maximum_speed: true };
    case "set_speed":
      if (Number(params.frameskip ?? 0) > 0) throw Object.assign(new Error("Frame skipping is disabled in the deterministic AutomationHost profile."), { code: "unsupported" });
      return { percent: params.percent ?? 100, frameskip: 0, unthrottled: params.unthrottled !== false, frame_skipping_disabled: true, maximum_speed: true };
    case "movie_status":
      return { loaded: false, playing: false, recording: false, filename: null, mode: null };
    case "movie_play":
    case "movie_stop":
    case "movie_save":
    case "movie_record":
      return { loaded: false, playing: false, recording: false };
    case "step":
      return withStatus({ type: params.type ?? "instruction", count: params.count ?? 1 }, "step");
    case "eval":
      return { ok: true, value: 0, result_type: "numeric", expression: params.expression };
    case "callstack":
      return { frames: [], total: 0 };
    case "get_cpu_state":
      return { registers: { A: 0, PC: 0x8000 } };
    case "set_cpu_state":
      return withStatus({ registers: params.state ?? {} }, "none");
    case "get_ppu_state":
      return { cycle: 0, scanline: 0, hclock: 0, frame_count: frame, bg_mode: 1, forced_blank: false, brightness: 15, overscan: false };
    case "set_ppu_state":
      return withStatus({ bg_mode: params.bg_mode ?? 1 }, "none");
    case "trace":
      return { action: params.action, rows: [], total: 0, has_more: false, tracing: params.action === "start" };
    case "freeze":
      return withStatus({ action: params.action, address: params.address ?? 0, length: params.length ?? 1, frozen: [] }, "none");
    case "access_counts":
      return { action: params.action, counts: [], total: 0, has_more: false };
    case "cdl":
      return params.action === "stats"
        ? { code_bytes: 0, data_bytes: 0, total_bytes: 0, jump_target_count: 0, function_count: 0 }
        : { ranges: [], total: 0, has_more: false };
    case "labels":
      return { action: params.action, found: false, label: "" };
    case "events":
      return params.action === "snapshot"
        ? withStatus({ action: "snapshot", count: 1 }, "none")
        : { action: params.action, events: [{ type: "nmi", scanline: 225, cycle: 0 }], total: 1, has_more: false };
    case "ppu_view":
      return params.kind === "palette"
        ? { kind: "palette", color_count: 256, cgram_size: 512, cgram: Buffer.alloc(512).toString("base64") }
        : params.kind === "sprites"
          ? { kind: "sprites", sprites: [], total: 128, visible_count: 0, has_more: true }
          : { kind: params.kind, width: 128, height: 128 };
    case "assemble":
      return { ok: true, address: params.address ?? 0, bytes: [0xea], length: 1, errors: [], written: params.write === true, status: status() };
    case "cheats":
      return withStatus({ action: params.action, count: Array.isArray(params.cheats) ? params.cheats.length : 0, cheats: params.cheats ?? [] }, "none");
    case "profiler":
      return params.action === "reset"
        ? withStatus({ action: "reset", reset: true }, "none")
        : { action: "get", cpu_usage: 0, rows: [], total: 0, has_more: false };
    case "shutdown":
      setImmediate(() => process.exit(0));
      return { bye: true };
    default: {
      const err = new Error(`Unknown method: ${method}`);
      err.code = "unknown_method";
      throw err;
    }
  }
}

function writeOk(id, result) {
  process.stdout.write(JSON.stringify({ id, ok: true, result }) + "\n");
}
function writeErr(id, code, message) {
  process.stdout.write(JSON.stringify({ id, ok: false, error: { code, message, hint: "See AutomationHost/PROTOCOL.md." } }) + "\n");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  while (true) {
    const nl = buf.indexOf("\n");
    if (nl === -1) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch (err) {
      writeErr(null, "invalid_json", err.message);
      continue;
    }
    try {
      writeOk(req.id, handle(req.method, req.params ?? {}));
    } catch (err) {
      writeErr(req.id, err.code ?? "internal_error", err.message);
    }
  }
});
