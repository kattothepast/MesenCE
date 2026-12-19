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
