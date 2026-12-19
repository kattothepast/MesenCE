import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HostClient } from "../dist/host.js";
import { MesenLauncher } from "../dist/launcher.js";
import { handleToolCall } from "../dist/tools.js";
import { buildSnesTestRom } from "./snes-fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const HOST_NAMES = ["AutomationHost.exe", "AutomationHost"];
const HOST_CANDIDATES = [
  process.env.MESEN_HOST,
  ...HOST_NAMES.flatMap((name) => [
    path.join(REPO, "AutomationHost", "bin", "Release", "net9.0", name),
    path.join(REPO, "AutomationHost", "bin", "Debug", "net9.0", name),
    path.join(REPO, "bin", "linux-x64", "Release", name),
    path.join(REPO, "bin", "linux-x64", "Debug", name),
    path.join(REPO, name),
  ]),
].filter(Boolean);
const ALTTP_ROM =
  process.env.MESEN_TEST_ROM && process.env.MESEN_TEST_ROM.length > 0
    ? process.env.MESEN_TEST_ROM
    : "C:\\Users\\cody\\Projects\\alttpr-baserom\\alttp_rando.sfc";

function findHost() {
  return HOST_CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
}

function requireLiveHost(t) {
  const host = findHost();
  if (host) return host;
  if (process.env.MESEN_HOST && process.env.MESEN_HOST.length > 0) {
    assert.fail(`MESEN_HOST is set but AutomationHost was not found: ${process.env.MESEN_HOST}`);
  }
  t.skip("AutomationHost is not built");
  return null;
}

test("live AutomationHost through MCP sidecar with SNES fixture", async (t) => {
  const host = requireLiveHost(t);
  if (!host) return;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mesen-mcp-live-"));
  const rom = path.join(work, "auto_a.sfc");
  fs.writeFileSync(rom, buildSnesTestRom("MESENCE AUTO A"));
  const shotPath = path.join(work, "shot.png");

  const client = new HostClient({ timeoutMs: 30000 });
  const launcher = new MesenLauncher(client);
  t.after(async () => {
    await launcher.stop();
    fs.rmSync(work, { recursive: true, force: true });
  });

  const launched = await handleToolCall(
    "mesen_launch",
    { action: "start", rom, exe: host, wait_ready: true, timeout_ms: 30000 },
    client,
    { launcher },
  );
  assert.equal(launched.structuredContent.ready, true);
  assert.equal(launcher.status().running, true);

  const info1 = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(info1.structuredContent.paused, true, JSON.stringify(info1.structuredContent));
  const frame1 = info1.structuredContent.frame_count;
  await new Promise((r) => setTimeout(r, 300));
  const infoIdle = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(infoIdle.structuredContent.frame_count, frame1, "idle hold must not advance frames");
  assert.equal(infoIdle.structuredContent.paused, true);

  const advanced = await handleToolCall("mesen_frame_advance", { count: 12 }, client, { launcher });
  assert.equal(advanced.structuredContent.frames_advanced, 12);
  const infoAfter = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.ok(infoAfter.structuredContent.frame_count >= frame1 + 12);

  const wram = await handleToolCall(
    "mesen_read",
    { domain: "snesWorkRam", address: 0x10, width: "u8" },
    client,
    { launcher },
  );
  const counter = wram.structuredContent.value;
  assert.ok(counter > 0, `WRAM frame counter should increment, got ${JSON.stringify(wram.structuredContent)}`);

  const ran = await handleToolCall(
    "mesen_run",
    {
      max_frames: 60,
      wait_for: { domain: "snesWorkRam", address: 0x10, width: "u8", op: "gt", value: counter, max_frames: 60 },
      reads: [{ domain: "snesWorkRam", address: 0x10, width: "u8" }],
    },
    client,
    { launcher },
  );
  assert.equal(ran.structuredContent.status.paused, true);
  assert.equal(ran.structuredContent.stop_reason, "wait");
  assert.ok(ran.structuredContent.reads[0].value > counter);

  const shot = await handleToolCall("mesen_screenshot", { path: shotPath }, client, { launcher });
  const png = fs.readFileSync(shotPath);
  assert.ok(png.length > 8);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(shot.structuredContent.width, infoAfter.structuredContent.screen_width);
  assert.equal(shot.structuredContent.height, infoAfter.structuredContent.screen_height);

  const inspect = await handleToolCall(
    "mesen_inspect",
    { screenshot: true, reads: [{ domain: "snesWorkRam", address: 0x10, width: "u8" }] },
    client,
    { launcher },
  );
  assert.equal(inspect.structuredContent.status.console, "snes");
  assert.equal(inspect.content[1].type, "image");

  const saved = await handleToolCall("mesen_state", { action: "save", name: "roundtrip" }, client, { launcher });
  assert.equal(saved.structuredContent.name, "roundtrip");
  await handleToolCall("mesen_write", { domain: "snesWorkRam", address: 0x10, width: "u8", value: (counter + 7) & 0xff }, client, { launcher });
  await handleToolCall("mesen_state", { action: "load", name: "roundtrip" }, client, { launcher });
  const restored = await handleToolCall(
    "mesen_read",
    { domain: "snesWorkRam", address: 0x10, width: "u8" },
    client,
    { launcher },
  );
  assert.equal(restored.structuredContent.value, ran.structuredContent.reads[0].value);

  const regs = await handleToolCall("mesen_get_registers", {}, client, { launcher });
  assert.ok(regs.structuredContent.registers.PC !== undefined);

  const disasm = await handleToolCall("mesen_disassemble", { address: 0x8030, count: 2 }, client, { launcher });
  assert.match(JSON.stringify(disasm.structuredContent), /WAI/i);

  const added = await handleToolCall(
    "mesen_breakpoint",
    { action: "add", type: "exec", address: 0x8030, pause_on_hit: true, pause_mode: "frame_end", name: "wai" },
    client,
    { launcher },
  );
  assert.match(String(added.structuredContent.id), /bp-/);
  const listed = await handleToolCall("mesen_breakpoint", { action: "list" }, client, { launcher });
  assert.ok(listed.structuredContent.breakpoints.some((b) => b.name === "wai"));
  await handleToolCall("mesen_frame_advance", { count: 4 }, client, { launcher });
  const hits = await handleToolCall("mesen_breakpoint", { action: "hits", clear: true }, client, { launcher });
  assert.ok(hits.structuredContent.hits.length > 0);
  assert.ok(hits.structuredContent.hits[0].master_clock > 0);
  await handleToolCall("mesen_breakpoint", { action: "remove", all: true }, client, { launcher });
  await handleToolCall("mesen_frame_advance", { count: 8 }, client, { launcher });

  const layers = await handleToolCall("mesen_layers", { action: "get" }, client, { launcher });
  assert.equal(layers.structuredContent.layers.bg1, true);

  const speed = await handleToolCall("mesen_speed", { action: "get" }, client, { launcher });
  assert.equal(speed.structuredContent.frameskip, 0);

  const movie = await handleToolCall("mesen_movie", { action: "status" }, client, { launcher });
  assert.equal(movie.structuredContent.playing, false);

  const events = await handleToolCall("mesen_events", { action: "snapshot" }, client, { launcher });
  assert.ok(events.structuredContent.count > 0, JSON.stringify(events.structuredContent));
  const sprites = await handleToolCall("mesen_inspect", { sprites: true, palette: true, events: true }, client, { launcher });
  assert.ok(sprites.structuredContent.sprites.total >= 0);
  assert.equal(sprites.structuredContent.palette.cgram_size, 512);

  const stepped = await handleToolCall("mesen_step", { type: "instruction", count: 1 }, client, { launcher });
  assert.equal(stepped.structuredContent.status.paused, true);

  const rewindInfo = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(rewindInfo.structuredContent.capabilities.rewind, true);
  assert.equal(rewindInfo.structuredContent.capabilities.step_back, true);
  assert.equal(rewindInfo.structuredContent.rewind.enabled, true);
  assert.equal(rewindInfo.structuredContent.rewind.buffer_mb, 64);
  assert.ok(rewindInfo.structuredContent.rewind.history_frames >= 8);

  const beforeBack = await handleToolCall("mesen_get_registers", {}, client, { launcher });
  const beforeBackInfo = await handleToolCall("mesen_get_info", {}, client, { launcher });
  await handleToolCall("mesen_step", { type: "instruction", count: 1 }, client, { launcher });
  const backed = await handleToolCall("mesen_step", { type: "back_instruction", count: 1, timeout_ms: 15000 }, client, { launcher });
  assert.equal(backed.structuredContent.status.paused, true);
  const afterBack = await handleToolCall("mesen_get_registers", {}, client, { launcher });
  const afterBackInfo = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(afterBack.structuredContent.registers.PC, beforeBack.structuredContent.registers.PC);
  assert.equal(afterBackInfo.structuredContent.master_clock, beforeBackInfo.structuredContent.master_clock);

  await handleToolCall("mesen_frame_advance", { count: 1 }, client, { launcher });
  const rewindCheckpoint = await handleToolCall("mesen_get_info", {}, client, { launcher });
  await handleToolCall("mesen_frame_advance", { count: 4 }, client, { launcher });
  const rewound = await handleToolCall("mesen_rewind", { frames: 4, timeout_ms: 20000 }, client, { launcher });
  assert.equal(rewound.structuredContent.frames_rewound, 4);
  assert.equal(rewound.structuredContent.status.paused, true);
  const rewindRestored = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(rewindRestored.structuredContent.frame_count, rewindCheckpoint.structuredContent.frame_count);
  assert.equal(rewindRestored.structuredContent.master_clock, rewindCheckpoint.structuredContent.master_clock);

  const stopped = await handleToolCall("mesen_launch", { action: "stop" }, client, { launcher });
  assert.equal(stopped.structuredContent.stopped, true);
  assert.equal(launcher.status().running, false);
});

async function startLiveFixture(t, title) {
  const host = requireLiveHost(t);
  if (!host) return null;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mesen-mcp-live-scope-"));
  const rom = path.join(work, "auto_scope.sfc");
  fs.writeFileSync(rom, buildSnesTestRom(title));
  const client = new HostClient({ timeoutMs: 30000 });
  const launcher = new MesenLauncher(client);
  t.after(async () => {
    await launcher.stop();
    fs.rmSync(work, { recursive: true, force: true });
  });
  const launched = await handleToolCall(
    "mesen_launch",
    { action: "start", rom, exe: host, wait_ready: true, timeout_ms: 30000 },
    client,
    { launcher },
  );
  assert.equal(launched.structuredContent.ready, true);
  await handleToolCall("mesen_frame_advance", { count: 2 }, client, { launcher });
  return { client, launcher };
}

test("live log-only NMI breakpoint advances exactly 4 frames", async (t) => {
  const live = await startLiveFixture(t, "MESENCE AUTO B");
  if (!live) return;
  const { client, launcher } = live;
  const logOnly = await handleToolCall(
    "mesen_breakpoint",
    { action: "add", type: "exec", address: 0x8100, pause_on_hit: false, name: "nmi-log" },
    client,
    { launcher },
  );
  assert.match(String(logOnly.structuredContent.id), /bp-/);
  const beforeLog = await handleToolCall("mesen_get_info", {}, client, { launcher });
  const logAdvance = await handleToolCall("mesen_frame_advance", { count: 4 }, client, { launcher });
  const afterLog = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(logAdvance.structuredContent.frames_advanced, 4);
  assert.equal(logAdvance.structuredContent.debugger_break, false);
  assert.equal(afterLog.structuredContent.frame_count, beforeLog.structuredContent.frame_count + 4);
  assert.equal(afterLog.structuredContent.paused, true);
});

test("live exact NMI breakpoint stops before 4 frames", async (t) => {
  const live = await startLiveFixture(t, "MESENCE AUTO C");
  if (!live) return;
  const { client, launcher } = live;
  const exact = await handleToolCall(
    "mesen_breakpoint",
    { action: "add", type: "exec", address: 0x8100, pause_on_hit: true, pause_mode: "exact", name: "nmi-exact" },
    client,
    { launcher },
  );
  const exactAdvance = await handleToolCall("mesen_frame_advance", { count: 4 }, client, { launcher });
  assert.equal(exactAdvance.structuredContent.debugger_break, true);
  assert.ok(exactAdvance.structuredContent.frames_advanced < 4);
  const exactHits = await handleToolCall("mesen_breakpoint", { action: "hits", clear: true }, client, { launcher });
  assert.ok(exactHits.structuredContent.hits.some((h) => h.id === exact.structuredContent.id || h.addr === 0x8100));
});

test("live scoped joypad hold writes WRAM 0x13 then releases", async (t) => {
  const live = await startLiveFixture(t, "MESENCE AUTO D");
  if (!live) return;
  const { client, launcher } = live;
  const held = await handleToolCall(
    "mesen_run",
    {
      hold_buttons: ["b"],
      max_frames: 6,
      reads: [{ domain: "snesWorkRam", address: 0x13, width: "u8" }],
    },
    client,
    { launcher },
  );
  assert.equal(held.structuredContent.stop_reason, "max_frames");
  assert.equal(held.structuredContent.frames_advanced, 6);
  assert.equal(held.structuredContent.reads[0].value, 128);

  await handleToolCall("mesen_frame_advance", { count: 6 }, client, { launcher });
  const released = await handleToolCall(
    "mesen_read",
    { domain: "snesWorkRam", address: 0x13, width: "u8" },
    client,
    { launcher },
  );
  assert.equal(released.structuredContent.value, 0);
});

test("ALTTP boot smoke through MCP when ROM exists", async (t) => {
  const host = requireLiveHost(t);
  if (!host) return;
  if (!fs.existsSync(ALTTP_ROM)) {
    t.skip("ALTTP ROM is not present");
    return;
  }

  const client = new HostClient({ timeoutMs: 30000 });
  const launcher = new MesenLauncher(client);
  t.after(async () => {
    await launcher.stop();
  });

  const launched = await handleToolCall(
    "mesen_launch",
    { action: "start", rom: ALTTP_ROM, exe: host, wait_ready: true, timeout_ms: 30000 },
    client,
    { launcher },
  );
  assert.equal(launched.structuredContent.ready, true);
  const info = await handleToolCall("mesen_get_info", {}, client, { launcher });
  assert.equal(info.structuredContent.console, "snes");
  assert.ok(info.structuredContent.domains.includes("snesWorkRam"));
  await handleToolCall("mesen_frame_advance", { count: 30 }, client, { launcher });
  const events = await handleToolCall("mesen_events", { action: "snapshot" }, client, { launcher });
  assert.ok(events.structuredContent.count > 0, JSON.stringify(events.structuredContent));
  const sprites = await handleToolCall("mesen_ppu_view", { kind: "sprites", limit: 8 }, client, { launcher });
  assert.ok(sprites.structuredContent.total >= 0);
  const shot = await handleToolCall("mesen_inspect", { screenshot: true }, client, { launcher });
  assert.equal(shot.structuredContent.screenshot.width, info.structuredContent.screen_width);
  assert.equal(shot.structuredContent.screenshot.height, info.structuredContent.screen_height);
  await handleToolCall("mesen_launch", { action: "stop" }, client, { launcher });
});
