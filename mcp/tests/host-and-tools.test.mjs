import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attachStdioTransport, HostClient, MemoryTransport } from "../dist/host.js";
import { MesenLauncher } from "../dist/launcher.js";
import { handleToolCall, listTools } from "../dist/tools.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_HOST = path.resolve(HERE, "fake-host.mjs");

function memoryHost(overrides = {}) {
  const ram = Buffer.alloc(0x200, 0);
  ram[0] = 0x11;
  ram[1] = 0x22;
  ram[2] = 0x33;
  ram[3] = 0x44;
  let frame = 0;
  let paused = true;
  let masterClock = 1000;
  const status = () => ({
    console: "snes",
    rom: "fake.sfc",
    frame,
    paused,
    master_clock: masterClock,
    stop: { reason: "none", breakpoint_id: null },
  });
  const transport = new MemoryTransport(async (req) => {
    if (overrides[req.method]) return overrides[req.method](req);
    switch (req.method) {
      case "ping":
        return { pong: true, protocol_version: 2 };
      case "get_info":
        return {
          console: "snes",
          rom_name: "fake.sfc",
          frame_count: frame,
          frame,
          paused,
          master_clock: masterClock,
          domains: ["snesWorkRam", "snesVideoRam", "snesCgRam"],
          buttons: ["a", "b", "x", "y", "l", "r", "up", "down", "left", "right", "select", "start"],
          status: status(),
        };
      case "read_range": {
        const { address, length } = req.params;
        return { data: ram.subarray(address, address + length).toString("base64") };
      }
      case "write_range": {
        const { address, data } = req.params;
        const bytes = Buffer.from(String(data ?? ""), "base64");
        bytes.copy(ram, address);
        return { length: bytes.length, status: status() };
      }
      case "frame_advance":
        frame += req.params.count ?? 1;
        masterClock += (req.params.count ?? 1) * 100;
        ram[0] = (ram[0] + (req.params.count ?? 1)) & 0xff;
        paused = true;
        return { frame_count: frame, frames_advanced: req.params.count ?? 1, paused, debugger_break: false, status: status() };
      case "pause":
        paused = true;
        return { status: status() };
      case "unpause":
        paused = false;
        return { status: status() };
      case "reset":
      case "set_input":
      case "shutdown":
        return { status: status() };
      case "screenshot":
        return {
          png_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z4BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          width: 256,
          height: 224,
          frame_index: frame,
        };
      case "state":
        if (req.params.action === "list") return { states: [], total: 0, has_more: false };
        return { name: req.params.name, saved: true, status: status() };
      case "get_registers":
        return { registers: { A: 0x12, PC: 0x8030, K: 0 }, cycles: 1, master_clock: masterClock };
      case "disassemble":
        return { instructions: [{ address: req.params.address ?? 0x8030, disasm: "WAI", length: 1 }] };
      case "get_breakpoint_hits":
        return { hits: [{ id: "bp-1", master_clock: masterClock, cycle: 12, scanline: 20 }], dropped: 0, remaining: 0 };
      case "get_speed":
        return { percent: 100, frameskip: 0, unthrottled: true };
      default:
        throw new Error(`unknown method: ${req.method}`);
    }
  });
  const client = new HostClient({ timeoutMs: 2000 });
  client.attach(transport);
  client.setSystemId("snes");
  return { client, ram, transport };
}

test("HostClient round-trips ping over MemoryTransport", async () => {
  const { client } = memoryHost();
  const r = await client.call("ping");
  assert.equal(r.pong, true);
  client.detach();
});

test("tools/list has only mesen_* names", () => {
  const names = listTools().map((t) => t.name);
  assert.ok(names.every((n) => n.startsWith("mesen_")));
});

test("consolidated mesen_read and mesen_write return structured values", async () => {
  const { client } = memoryHost();
  const read = await handleToolCall("mesen_read", { address: 0, width: "bytes", length: 4, format: "hex" }, client);
  assert.equal(read.structuredContent.domain, "snesWorkRam");
  assert.deepEqual(read.structuredContent.data, [0x11, 0x22, 0x33, 0x44]);
  assert.equal(read.structuredContent.hex, "11 22 33 44");
  const one = await handleToolCall("mesen_read", { address: 1, width: "u8" }, client);
  assert.equal(one.structuredContent.value, 0x22);
  const wrote = await handleToolCall("mesen_write", { address: 1, width: "u8", value: 0x55 }, client);
  assert.equal(wrote.structuredContent.status.console, "snes");
  const after = await handleToolCall("mesen_read", { address: 1 }, client);
  assert.equal(after.structuredContent.value, 0x55);
  client.detach();
});

test("inspect and run return status plus requested slices", async () => {
  const { client } = memoryHost();
  const inspect = await handleToolCall(
    "mesen_inspect",
    { reads: [{ address: 0, width: "u8" }], registers: ["A", "PC"], screenshot: true },
    client,
  );
  assert.equal(inspect.structuredContent.status.console, "snes");
  assert.equal(inspect.structuredContent.reads[0].value, 0x11);
  assert.equal(inspect.structuredContent.registers.A, 0x12);
  assert.equal(inspect.structuredContent.screenshot.width, 256);
  assert.equal(inspect.content[1].type, "image");

  const run = await handleToolCall(
    "mesen_run",
    { max_frames: 2, reads: [{ address: 0, width: "u8" }] },
    client,
  );
  assert.equal(run.structuredContent.status.paused, true);
  assert.ok(run.structuredContent.frames_advanced >= 2);
  assert.equal(typeof run.structuredContent.reads[0].value, "number");
  client.detach();
});

test("screenshot writes PNG and returns inline image plus structured size", async () => {
  const { client } = memoryHost();
  const target = path.join(os.tmpdir(), `mesen-mcp-shot-${Date.now()}.png`);
  const res = await handleToolCall("mesen_screenshot", { path: target }, client);
  assert.equal(res.structuredContent.width, 256);
  assert.equal(res.structuredContent.height, 224);
  assert.equal(res.content[1].type, "image");
  assert.equal(res.content[1].mimeType, "image/png");
  assert.ok(fs.existsSync(target));
  fs.unlinkSync(target);
  client.detach();
});

test("get_registers returns host CPU state", async () => {
  const { client } = memoryHost();
  const res = await handleToolCall("mesen_get_registers", {}, client);
  assert.equal(res.structuredContent.registers.A, 18);
  assert.equal(res.structuredContent.registers.PC, 32816);
  client.detach();
});

test("speed get is wired to the host", async () => {
  const { client } = memoryHost();
  const res = await handleToolCall("mesen_speed", { action: "get" }, client);
  assert.equal(res.structuredContent.frameskip, 0);
  client.detach();
});

test("visible:true launch is rejected", async () => {
  const client = new HostClient();
  const launcher = new MesenLauncher(client, {
    existsSync: () => true,
    spawn: () => {
      throw new Error("spawn should not be called");
    },
  });
  await assert.rejects(
    () => handleToolCall("mesen_launch", { action: "start", rom: "x.sfc", visible: true }, client, { launcher }),
    /headless/i,
  );
});

test("fake host process can be launched, pinged, and stopped", async (t) => {
  const client = new HostClient({ timeoutMs: 5000 });
  const launcher = new MesenLauncher(client);
  t.after(async () => {
    await launcher.stop();
  });
  const rom = path.join(os.tmpdir(), `mesen-mcp-fake-${Date.now()}.sfc`);
  fs.writeFileSync(rom, Buffer.alloc(16, 1));
  t.after(() => fs.rmSync(rom, { force: true }));

  const status = launcher.start({ exe: FAKE_HOST, rom });
  assert.equal(status.running, true);
  assert.ok(status.home);
  const ping = await handleToolCall("mesen_ping", {}, client, { launcher });
  assert.equal(ping.content[0].text, "pong");
  const info = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(info.structuredContent.console, "snes");
  const stopped = await launcher.stop();
  assert.equal(stopped.stopped, true);
});

test("stdio fake host attachStdioTransport works independently of launcher", async (t) => {
  const child = spawn(process.execPath, [FAKE_HOST, "--home", fs.mkdtempSync(path.join(os.tmpdir(), "mesen-fh-"))], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill();
  });
  const client = new HostClient({ timeoutMs: 5000 });
  client.attach(attachStdioTransport(child));
  const pong = await client.call("ping");
  assert.equal(pong.pong, true);
  assert.equal(pong.protocol_version, 2);
  await client.call("shutdown");
});

function buttonsPressed(buttons) {
  if (!buttons || typeof buttons !== "object") return false;
  return Object.values(buttons).some((v) => v === true);
}

function scriptedHost(opts = {}) {
  const ram = Buffer.alloc(0x200, 0);
  ram[0] = 0x11;
  let frame = 0;
  let paused = true;
  let masterClock = 1000;
  const ports = new Map();
  const breakpoints = new Map();
  const hits = [];
  const calls = [];
  let bpSeq = 1;
  let stop = { reason: "none", breakpoint_id: null };

  const status = () => ({
    console: "snes",
    rom: "fake.sfc",
    frame,
    paused,
    master_clock: masterClock,
    stop: { ...stop },
  });

  const advanceFrames = (count) => {
    frame += count;
    masterClock += count * 100;
    ram[0] = (ram[0] + count) & 0xff;
    if (opts.autoMatchAddress !== undefined && frame >= (opts.autoMatchAfter ?? 1)) {
      ram[opts.autoMatchAddress] = opts.autoMatchValue ?? 1;
    }
  };

  const transport = new MemoryTransport(async (req) => {
    calls.push({ method: req.method, params: { ...(req.params ?? {}) } });
    if (opts.failOn === req.method) {
      throw new Error(opts.failMessage ?? `injected ${req.method} failure`);
    }
    if (typeof opts.onRequest === "function") {
      const overridden = await opts.onRequest(req, { ram, ports, breakpoints, hits, calls, status });
      if (overridden !== undefined) return overridden;
    }
    switch (req.method) {
      case "ping":
        return { pong: true, protocol_version: 2 };
      case "get_info":
        return {
          console: "snes",
          rom_name: "fake.sfc",
          frame_count: frame,
          frame,
          paused,
          master_clock: masterClock,
          domains: ["snesWorkRam"],
          buttons: ["a", "b", "x", "y", "l", "r", "up", "down", "left", "right", "select", "start"],
          status: status(),
        };
      case "read_range": {
        const { address, length } = req.params;
        return { data: ram.subarray(address, address + length).toString("base64") };
      }
      case "write_range": {
        const { address, data, bytes } = req.params;
        const buf = Array.isArray(bytes)
          ? Buffer.from(bytes)
          : Buffer.from(String(data ?? ""), "base64");
        buf.copy(ram, address);
        return { length: buf.length, status: status() };
      }
      case "set_input": {
        const port = req.params.port ?? 0;
        ports.set(port, { ...(req.params.buttons ?? {}) });
        return { port, once: req.params.once === true, status: status() };
      }
      case "frame_advance": {
        const count = req.params.count ?? 1;
        if (opts.breakOnAdvance) {
          const br = opts.breakOnAdvance({ count, frame, ports, breakpoints });
          if (br) {
            const advanced = br.frames_advanced ?? 0;
            if (advanced > 0) advanceFrames(advanced);
            paused = true;
            stop = {
              reason: "breakpoint",
              breakpoint_id: br.breakpoint_id ?? null,
            };
            if (br.hit) hits.push(br.hit);
            return {
              frame_count: frame,
              frames_advanced: advanced,
              paused,
              debugger_break: true,
              status: status(),
            };
          }
        }
        advanceFrames(count);
        paused = true;
        stop = { reason: "frame_advance", breakpoint_id: null };
        return {
          frame_count: frame,
          frames_advanced: count,
          paused,
          debugger_break: false,
          status: status(),
        };
      }
      case "pause":
        paused = true;
        stop = { reason: "pause", breakpoint_id: null };
        return { status: status() };
      case "unpause":
        paused = false;
        return { status: status() };
      case "reset":
        frame = 0;
        ram.fill(0);
        stop = { reason: "reset", breakpoint_id: null };
        return { status: status() };
      case "add_breakpoint": {
        const id = `bp-${bpSeq++}`;
        breakpoints.set(id, { id, ...req.params });
        return { id, ...req.params };
      }
      case "remove_breakpoint": {
        const removed = [];
        if (req.params.all === true) {
          removed.push(...breakpoints.keys());
          breakpoints.clear();
        } else if (typeof req.params.id === "string" && breakpoints.delete(req.params.id)) {
          removed.push(req.params.id);
        }
        return { removed, remaining: breakpoints.size };
      }
      case "list_breakpoints":
        return { breakpoints: Array.from(breakpoints.values()), scopes: ["snesMemory"] };
      case "get_breakpoint_hits":
        return { hits: [...hits], dropped: 0, remaining: 0 };
      case "screenshot":
        return {
          png_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z4BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          width: 256,
          height: 224,
          frame_index: frame,
        };
      default:
        throw new Error(`unknown method: ${req.method}`);
    }
  });
  const client = new HostClient({ timeoutMs: 2000, hostFrameTimeoutMs: opts.hostFrameTimeoutMs });
  client.attach(transport);
  client.setSystemId("snes");
  return { client, ram, transport, ports, breakpoints, hits, calls, status };
}

function methodsOf(calls) {
  return calls.map((c) => c.method);
}

function lastSetInput(calls, port = 0) {
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i].method === "set_input" && (calls[i].params.port ?? 0) === port) return calls[i];
  }
  return null;
}

test("mesen_run hold_buttons is released without an extra frame", async () => {
  const { client, ports, calls } = scriptedHost();
  const run = await handleToolCall("mesen_run", { hold_buttons: ["b"], max_frames: 2 }, client);
  assert.equal(run.structuredContent.frames_advanced, 2);
  assert.equal(buttonsPressed(ports.get(0)), false);
  const last = lastSetInput(calls, 0);
  assert.ok(last);
  assert.equal(buttonsPressed(last.params.buttons), false);
  const lastAdvance = [...calls].reverse().find((c) => c.method === "frame_advance");
  const lastReleaseIdx = calls.lastIndexOf(last);
  const lastAdvanceIdx = calls.lastIndexOf(lastAdvance);
  assert.ok(lastReleaseIdx > lastAdvanceIdx, "release must not advance a frame");
  assert.equal(calls.filter((c) => c.method === "frame_advance").length, 1);
  client.detach();
});

test("mesen_wait_for releases hold_buttons on match, immediate match, timeout, and error", async () => {
  {
    const { client, ports } = scriptedHost({ autoMatchAddress: 1, autoMatchAfter: 2, autoMatchValue: 7 });
    const matched = await handleToolCall(
      "mesen_wait_for",
      { address: 1, op: "eq", value: 7, max_frames: 10, hold_buttons: ["a"] },
      client,
    );
    assert.equal(matched.structuredContent.matched, true);
    assert.equal(buttonsPressed(ports.get(0)), false);
    client.detach();
  }
  {
    const { client, ports, ram } = scriptedHost();
    ram[1] = 9;
    const immediate = await handleToolCall(
      "mesen_wait_for",
      { address: 1, op: "eq", value: 9, max_frames: 5, hold_buttons: ["a"] },
      client,
    );
    assert.equal(immediate.structuredContent.matched, true);
    assert.equal(immediate.structuredContent.frames, 0);
    assert.equal(buttonsPressed(ports.get(0)), false);
    client.detach();
  }
  {
    const { client, ports } = scriptedHost();
    const timed = await handleToolCall(
      "mesen_wait_for",
      { address: 1, op: "eq", value: 99, max_frames: 3, hold_buttons: ["a"] },
      client,
    );
    assert.equal(timed.structuredContent.matched, false);
    assert.equal(timed.structuredContent.timeout, true);
    assert.equal(buttonsPressed(ports.get(0)), false);
    client.detach();
  }
  {
    const { client, ports } = scriptedHost({ failOn: "frame_advance", failMessage: "advance boom" });
    await assert.rejects(
      () => handleToolCall("mesen_wait_for", { address: 1, op: "eq", value: 1, max_frames: 2, hold_buttons: ["a"] }, client),
      /advance boom/,
    );
    assert.equal(buttonsPressed(ports.get(0)), false);
    client.detach();
  }
});

test("mesen_play_input_sequence releases touched ports and press_buttons stays a poke", async () => {
  const { client, ports, calls } = scriptedHost();
  const played = await handleToolCall(
    "mesen_play_input_sequence",
    { frames: [{ port: 0, buttons: { a: true } }, { port: 1, buttons: { b: true } }] },
    client,
  );
  assert.equal(played.structuredContent.played, 2);
  assert.equal(buttonsPressed(ports.get(0)), false);
  assert.equal(buttonsPressed(ports.get(1)), false);
  assert.equal(calls.filter((c) => c.method === "frame_advance").length, 2);

  await handleToolCall("mesen_press_buttons", { port: 0, buttons: { start: true } }, client);
  assert.equal(ports.get(0).start, true);
  client.detach();
});

test("mesen_run nested wait_for.hold_buttons takes precedence and is applied", async () => {
  const { client, ports, calls } = scriptedHost({ autoMatchAddress: 1, autoMatchAfter: 1, autoMatchValue: 1 });
  const run = await handleToolCall(
    "mesen_run",
    {
      hold_buttons: ["a"],
      port: 0,
      wait_for: { address: 1, op: "eq", value: 1, max_frames: 5, hold_buttons: ["b"], port: 1 },
    },
    client,
  );
  assert.equal(run.structuredContent.stop_reason, "wait");
  const holdCalls = calls.filter((c) => c.method === "set_input" && buttonsPressed(c.params.buttons));
  assert.ok(holdCalls.some((c) => (c.params.port ?? 0) === 1 && c.params.buttons.b === true));
  assert.equal(holdCalls.some((c) => (c.params.port ?? 0) === 0 && c.params.buttons.a === true), false);
  assert.equal(buttonsPressed(ports.get(1)), false);
  client.detach();
});

test("mesen_run validates wait_for before mutating input or breakpoints", async () => {
  const { client, calls } = scriptedHost();
  await assert.rejects(
    () =>
      handleToolCall(
        "mesen_run",
        {
          hold_buttons: ["a"],
          breakpoint: { type: "exec", address: 0x8030 },
          wait_for: { op: "eq", value: 1, max_frames: 3 },
        },
        client,
      ),
    /address|layout/i,
  );
  assert.equal(calls.some((c) => c.method === "set_input"), false);
  assert.equal(calls.some((c) => c.method === "add_breakpoint"), false);
  client.detach();
});

test("mesen_run wait uses wait_for.max_frames over top-level max_frames fallback", async () => {
  const { client, calls } = scriptedHost();
  const fallback = await handleToolCall(
    "mesen_run",
    { max_frames: 3, wait_for: { address: 1, op: "eq", value: 99 } },
    client,
  );
  assert.equal(fallback.structuredContent.stop_reason, "timeout");
  assert.equal(fallback.structuredContent.frames_advanced, 3);
  const fallbackCounts = calls.filter((c) => c.method === "frame_advance").map((c) => c.params.count ?? 1);
  assert.deepEqual(fallbackCounts, [1, 1, 1]);

  const preferred = scriptedHost();
  const run = await handleToolCall(
    "mesen_run",
    { max_frames: 99, wait_for: { address: 1, op: "eq", value: 99, max_frames: 2 } },
    preferred.client,
  );
  assert.equal(run.structuredContent.stop_reason, "timeout");
  assert.equal(run.structuredContent.frames_advanced, 2);
  assert.equal(
    preferred.calls.filter((c) => c.method === "frame_advance").some((c) => (c.params.count ?? 1) === 99),
    false,
  );
  preferred.client.detach();
  client.detach();
});

test("waits and sequences count actual frames_advanced and stop on debugger_break", async () => {
  const host = scriptedHost({
    breakOnAdvance: ({ count, frame }) => {
      if (frame === 0) {
        return {
          frames_advanced: 1,
          breakpoint_id: "other-bp",
          hit: { id: "other-bp", master_clock: 1100 },
        };
      }
      return { frames_advanced: count };
    },
  });
  // First advance is a partial debugger break of 1 frame out of poll/count.
  host.client.detach();

  const partial = scriptedHost({
    breakOnAdvance: () => ({ frames_advanced: 1, breakpoint_id: "bp-user", hit: { id: "bp-user" } }),
  });
  const waited = await handleToolCall(
    "mesen_wait_for",
    { address: 1, op: "eq", value: 50, max_frames: 10, poll_interval: 5 },
    partial.client,
  );
  assert.equal(waited.structuredContent.frames, 1);
  assert.equal(partial.calls.filter((c) => c.method === "frame_advance").length, 1);
  partial.client.detach();

  const seq = scriptedHost({
    breakOnAdvance: () => ({ frames_advanced: 0, breakpoint_id: "bp-user" }),
  });
  const played = await handleToolCall(
    "mesen_play_input_sequence",
    { frames: [{ buttons: { a: true } }, { buttons: { b: true } }] },
    seq.client,
  );
  assert.equal(played.structuredContent.played, 0);
  assert.equal(seq.calls.filter((c) => c.method === "frame_advance").length, 1);
  assert.equal(buttonsPressed(seq.ports.get(0)), false);
  seq.client.detach();
});

test("mesen_run removes its temporary breakpoint and does not report it for unrelated stops", async () => {
  const miss = scriptedHost();
  const timed = await handleToolCall(
    "mesen_run",
    { max_frames: 2, breakpoint: { type: "exec", address: 0x8030 } },
    miss.client,
  );
  assert.equal(timed.structuredContent.stop_reason, "max_frames");
  assert.equal(timed.structuredContent.status.stop.breakpoint_id, null);
  assert.equal(miss.breakpoints.size, 0);
  assert.ok(miss.calls.some((c) => c.method === "remove_breakpoint" && c.params.id === "bp-1"));
  miss.client.detach();

  const hit = scriptedHost({
    breakOnAdvance: () => ({ frames_advanced: 1, breakpoint_id: "bp-1", hit: { id: "bp-1" } }),
  });
  const stopped = await handleToolCall(
    "mesen_run",
    { max_frames: 4, breakpoint: { type: "exec", address: 0x8030, pause_mode: "exact" } },
    hit.client,
  );
  assert.equal(stopped.structuredContent.stop_reason, "breakpoint");
  assert.equal(stopped.structuredContent.frames_advanced, 1);
  assert.equal(stopped.structuredContent.status.stop.breakpoint_id, "bp-1");
  assert.equal(hit.breakpoints.size, 0);
  hit.client.detach();

  const unrelated = scriptedHost({
    breakOnAdvance: () => ({ frames_advanced: 1, breakpoint_id: "caller-bp", hit: { id: "caller-bp" } }),
  });
  unrelated.breakpoints.set("caller-bp", { id: "caller-bp" });
  const other = await handleToolCall(
    "mesen_run",
    { max_frames: 4, breakpoint: { type: "exec", address: 0x1111 } },
    unrelated.client,
  );
  assert.equal(other.structuredContent.stop_reason, "breakpoint");
  assert.notEqual(other.structuredContent.status.stop.breakpoint_id, "bp-1");
  assert.equal(unrelated.breakpoints.has("caller-bp"), true);
  assert.equal(unrelated.breakpoints.has("bp-1"), false);
  unrelated.client.detach();
});

test("cleanup failure preserves the primary wait error", async () => {
  const { client } = scriptedHost({
    failOn: "frame_advance",
    failMessage: "primary advance failure",
    onRequest: async (req) => {
      if (req.method === "set_input" && !buttonsPressed(req.params.buttons)) {
        throw new Error("cleanup release failed");
      }
      return undefined;
    },
  });
  await assert.rejects(
    () => handleToolCall("mesen_wait_for", { address: 1, op: "eq", value: 1, max_frames: 2, hold_buttons: ["a"] }, client),
    /primary advance failure/,
  );
  client.detach();
});

test("frame_advance client timeout exceeds host per-frame budget", () => {
  const client = new HostClient({ timeoutMs: 10000 });
  const timeout = client.getTimeoutForCall("frame_advance", { count: 60 });
  assert.ok(timeout > 30000, `expected host-first timeout, got ${timeout}`);
  assert.ok(timeout >= 60 * 30000, `expected per-frame host budget, got ${timeout}`);
});

test("rewind and step client timeouts exceed the host budget", () => {
  const client = new HostClient({ timeoutMs: 10000 });
  const rewindTimeout = client.getTimeoutForCall("rewind", { frames: 6, timeout_ms: 20000 });
  const stepTimeout = client.getTimeoutForCall("step", { type: "back_frame", count: 1, timeout_ms: 15000 });
  assert.ok(rewindTimeout > 20000, `rewind client timeout must outlive the host budget, got ${rewindTimeout}`);
  assert.ok(stepTimeout > 15000, `step client timeout must outlive the host budget, got ${stepTimeout}`);
});

test("transport timeout does not retry, poisons the connection, and ignores late responses", async () => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  let writes = 0;
  const transport = new MemoryTransport(async (req) => {
    writes += 1;
    if (req.method === "frame_advance") {
      await late;
      return { frames_advanced: 1, debugger_break: false };
    }
    return { pong: true, protocol_version: 2 };
  });
  const client = new HostClient({ timeoutMs: 50, hostFrameTimeoutMs: 20, hostFrameTimeoutSlackMs: 30 });
  client.attach(transport);
  await assert.rejects(() => client.call("frame_advance", { count: 1 }), /timed out|restart|reconnect/i);
  assert.equal(writes, 1);
  resolveLate({ ok: true });
  await new Promise((r) => setTimeout(r, 30));
  await assert.rejects(() => client.call("ping"), /timed out|uncertain|restart|reconnect/i);
  assert.equal(writes, 1);
  client.detach();
  const recovered = new MemoryTransport(async (req) => {
    if (req.method === "ping") return { pong: true, protocol_version: 2 };
    return {};
  });
  client.attach(recovered);
  const pong = await client.call("ping");
  assert.equal(pong.pong, true);
  client.detach();
});

test("overlapping handleToolCall sequences do not interleave set_input cleanup", async () => {
  const host = scriptedHost({
    onRequest: async () => {
      await new Promise((r) => setImmediate(r));
      return undefined;
    },
  });
  const first = handleToolCall("mesen_run", { hold_buttons: ["a"], max_frames: 1 }, host.client);
  const second = handleToolCall("mesen_run", { hold_buttons: ["b"], max_frames: 1 }, host.client);
  await Promise.all([first, second]);
  const inputs = host.calls.filter((c) => c.method === "set_input");
  const aHold = inputs.findIndex((c) => c.params.buttons?.a === true);
  const aRelease = inputs.findIndex((c, i) => i > aHold && !buttonsPressed(c.params.buttons) && (c.params.port ?? 0) === 0);
  const bHold = inputs.findIndex((c) => c.params.buttons?.b === true);
  assert.ok(aHold >= 0 && aRelease > aHold && bHold >= 0, JSON.stringify(inputs));
  assert.ok(
    bHold > aRelease,
    `overlapping calls interleaved input: ${JSON.stringify(inputs.map((c) => c.params.buttons))}`,
  );
  host.client.detach();
});

test("pause reset and load_state do not invent frame counts", async () => {
  const { client } = scriptedHost();
  const paused = await handleToolCall("mesen_pause", {}, client);
  assert.equal(paused.structuredContent.status.frame, 0);
  const reset = await handleToolCall("mesen_reset", {}, client);
  assert.equal(reset.structuredContent.status.frame, 0);
  client.detach();
});
