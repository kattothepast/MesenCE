import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parsePokeMaps } from "../dist/plugin/engine.js";
import { dispatchHandler } from "../dist/plugin/engine.js";
import { validateManifest } from "../dist/plugin/manifest.js";
import { loadPluginOrThrow } from "../dist/plugin/register.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/alttp-poke-maps.json", import.meta.url));

function loadFixture() {
  const raw = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  return { raw, maps: parsePokeMaps(raw) };
}

function u16(ram, addr) {
  return ram[addr] | (ram[addr + 1] << 8);
}

function fakeHost(ram = Buffer.alloc(0x10000, 0)) {
  const calls = [];
  return {
    calls,
    ram,
    async readU8(addr) {
      return ram[addr];
    },
    async readU16le(addr) {
      return u16(ram, addr);
    },
    async writeU8(addr, value) {
      calls.push(["writeU8", addr, value]);
      ram[addr] = value & 0xff;
    },
    async writeU16le(addr, value) {
      calls.push(["writeU16le", addr, value]);
      ram[addr] = value & 0xff;
      ram[addr + 1] = (value >> 8) & 0xff;
    },
    async writeBytes(addr, data) {
      calls.push(["writeBytes", addr, data]);
      Buffer.from(data).copy(ram, addr);
    },
    async pause() {
      calls.push(["pause"]);
    },
    async frameAdvance(n) {
      calls.push(["frameAdvance", n]);
    },
    async step(count = 1, type = "instruction") {
      calls.push(["step", count, type]);
      if (ram[0x0225] === 0) ram[0x0225] = 0x80;
    },
    async assembleWrite(code, address) {
      calls.push(["assembleWrite", code, address]);
      return { ok: true, address: address ?? 0x7ebeb0 };
    },
    async setPc(pc, k = 0x7e) {
      calls.push(["setPc", pc, k]);
    },
    async setCpuState(state) {
      calls.push(["setCpuState", state]);
    },
    async getCpu() {
      return { registers: { PC: 0, K: 0, SP: 0x1ff, S: 0x1ff } };
    },
  };
}

function pluginClient(ram) {
  const calls = [];
  const bh = {
    calls,
    getSystemId() {
      return "snes";
    },
    async readBytes(_domain, address, length) {
      return [...ram.subarray(address, address + length)];
    },
    async writeBytes(_domain, address, bytes) {
      calls.push(["writeBytes", address, [...bytes]]);
      Buffer.from(bytes).copy(ram, address);
      return bytes.length;
    },
    async call(method, params = {}) {
      calls.push([method, params]);
      if (method === "assemble") return { ok: true, address: params.address ?? 0 };
      if (method === "get_cpu_state") return { registers: { PC: 0, K: 0, SP: 0x1ff, S: 0x1ff } };
      if (method === "step" && ram[0x0225] === 0) ram[0x0225] = 0x80;
      return {};
    },
  };
  return {
    bh,
    ctx: { bh, opts: {}, layoutsDir: "", symbols: {} },
  };
}

function writePlugin(dir, { pokeMaps, presetName = "links_bed", presetRel = "uw/links_bed.json", preset }) {
  fs.mkdirSync(path.join(dir, "presets", "uw"), { recursive: true });
  fs.mkdirSync(path.join(dir, "presets", "ow"), { recursive: true });
  fs.mkdirSync(path.join(dir, "handlers"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      id: "alttp-baserom",
      version: "0.1.0",
      tools: [
        {
          name: "load_preset",
          description: "Load preset",
          params: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
          handler: { kind: "preset_load" },
        },
      ],
      layouts: [],
      symbols: {
        load_helper: 0x908000,
        trampoline_addr: 0x7ebeb0,
        mailbox_mode: 0x0224,
        mailbox_status: 0x0225,
      },
      presets: "presets/index.json",
      capabilities: { shuffle_remap: false },
    }),
  );
  fs.writeFileSync(path.join(dir, "presets", "index.json"), JSON.stringify({ [presetName]: presetRel }));
  fs.writeFileSync(path.join(dir, "presets", presetRel), JSON.stringify(preset));
  if (pokeMaps !== undefined) {
    fs.writeFileSync(path.join(dir, "handlers", "poke_maps.json"), JSON.stringify(pokeMaps));
  }
}

function presetManifest(kind = "preset_load") {
  return validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: kind === "link_state" ? "set_link_state" : "load_preset",
        description: "p",
        params: { type: "object" },
        handler: { kind },
      },
    ],
    layouts: [],
    symbols: {
      load_helper: 0x908000,
      trampoline_addr: 0x7ebeb0,
      mailbox_mode: 0x0224,
      mailbox_status: 0x0225,
    },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
}

function wrote(calls, addr) {
  return calls.some((c) => (c[0] === "writeU8" || c[0] === "writeU16le" || c[0] === "writeBytes") && c[1] === addr);
}

test("plugin loader applies poke maps from handlers/poke_maps.json", async () => {
  const { raw, maps } = loadFixture();
  const xWrite = maps.common.find((w) => w.field === "x");
  const roomWrite = maps.uw.find((w) => w.field === "room_id");
  assert.ok(xWrite, "fixture common map includes x");
  assert.ok(roomWrite, "fixture uw map includes room_id");
  const sentinel = 0x5a5a;
  assert.notEqual(sentinel, xWrite.address);

  const patched = structuredClone(raw);
  const xEntries = patched.common.filter((w) => w.field === "x");
  assert.equal(xEntries.length, 1);
  xEntries[0].address = sentinel;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poke-plugin-"));
  const x = 0x0940;
  const room = 0x104;
  writePlugin(dir, {
    pokeMaps: patched,
    preset: {
      area: "uw",
      room_id: room,
      x,
      y: 2,
      camera_h: 1,
      camera_v: 2,
      direction: 0,
      equipped_item: 0,
      entrance: 0,
      layout_floor: 0,
      door_peg_layer: 0,
      verify: { module: 7, room_or_ow: room },
    },
  });

  const ram = Buffer.alloc(0x10000, 0);
  ram[0x10] = 7;
  const { bh, ctx } = pluginClient(ram);
  const plugin = loadPluginOrThrow(dir);
  const result = await plugin.call("load_preset", { name: "links_bed" }, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.invoke, "helper");
  assert.equal(u16(ram, sentinel), x);
  assert.equal(ram[xWrite.address], 0);
  assert.equal(ram[xWrite.address + 1], 0);
  assert.equal(u16(ram, roomWrite.address), room);
  assert.ok(bh.calls.some((c) => c[0] === "assemble" && /^\s*stp\s*$/i.test(String(c[1]?.code ?? ""))));
});

test("plugin without poke_maps.json does not write fixture poke addresses", async () => {
  const { maps } = loadFixture();
  const xWrite = maps.common.find((w) => w.field === "x");
  const roomWrite = maps.uw.find((w) => w.field === "room_id");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poke-empty-"));
  const room = 0x104;
  writePlugin(dir, {
    preset: {
      area: "uw",
      room_id: room,
      x: 0x0940,
      y: 0x215a,
      camera_h: 1,
      camera_v: 2,
      direction: 2,
      equipped_item: 4,
      entrance: 1,
      layout_floor: 1,
      door_peg_layer: 1,
      verify: { module: 7, room_or_ow: room },
    },
  });
  const ram = Buffer.alloc(0x10000, 0);
  ram[0x10] = 7;
  // Verify still reads the engine probe at $A0. Seed that slot so a missing map can pass verify.
  ram[0xa0] = room & 0xff;
  ram[0xa1] = (room >> 8) & 0xff;
  assert.equal(roomWrite.address, 0xa0);
  const { bh, ctx } = pluginClient(ram);
  const result = await loadPluginOrThrow(dir).call("load_preset", { name: "links_bed" }, ctx);
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.invoke, "helper");
  assert.equal(ram[xWrite.address], 0);
  assert.equal(ram[xWrite.address + 1], 0);
  assert.equal(
    bh.calls.some((c) => c[0] === "writeBytes" && c[1] === xWrite.address),
    false,
  );
  const poked = maps.common.some((w) => bh.calls.some((c) => c[0] === "writeBytes" && c[1] === w.address));
  assert.equal(poked, false);
});

test("invalid poke_maps.json is a plugin_recipe_error", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poke-bad-"));
  writePlugin(dir, {
    pokeMaps: { common: [{ width: "u8" }], uw: [], ow: [] },
    preset: {
      area: "uw",
      room_id: 1,
      x: 0,
      y: 0,
      camera_h: 0,
      camera_v: 0,
      direction: 0,
      equipped_item: 0,
      verify: { module: 7, room_or_ow: 1 },
    },
  });
  const ram = Buffer.alloc(0x10000, 0);
  const { ctx } = pluginClient(ram);
  const result = await loadPluginOrThrow(dir).call("load_preset", { name: "links_bed" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "plugin_recipe_error");
});

test("UW poke path follows fixture map masks and mirrors", async () => {
  const { maps } = loadFixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poke-uw-"));
  fs.mkdirSync(path.join(dir, "presets", "uw"), { recursive: true });
  const preset = {
    area: "uw",
    room_id: 0x104,
    x: 0x0940,
    y: 0x215a,
    camera_h: 0x0900,
    camera_v: 0x2110,
    direction: 2,
    equipped_item: 3,
    entrance: 7,
    layout_floor: 0x2a,
    door_peg_layer: 0x0e,
    verify: { module: 7, room_or_ow: 0x104 },
  };
  fs.writeFileSync(path.join(dir, "presets", "index.json"), JSON.stringify({ links_bed: "uw/links_bed.json" }));
  fs.writeFileSync(path.join(dir, "presets", "uw", "links_bed.json"), JSON.stringify(preset));
  const host = fakeHost();
  host.ram[0x10] = 7;
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "links_bed" },
    pluginDir: dir,
    manifest: presetManifest(),
    host,
    recipes: { preloadClears: [], inventoryFields: {}, pokeMaps: maps },
  });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.invoke, "helper");
  assert.equal(u16(host.ram, maps.common.find((w) => w.field === "x").address), preset.x);
  assert.equal(u16(host.ram, maps.common.find((w) => w.field === "y").address), preset.y);
  for (const w of maps.common.filter((entry) => entry.field === "camera_h")) {
    assert.equal(u16(host.ram, w.address), preset.camera_h);
  }
  for (const w of maps.uw.filter((entry) => entry.field === "room_id")) {
    assert.equal(u16(host.ram, w.address), preset.room_id);
  }
  assert.equal(host.ram[maps.uw.find((w) => w.field === "entrance").address], preset.entrance);
  assert.equal(host.ram[maps.uw.find((w) => w.value === 1).address], 1);
  assert.equal(host.ram[maps.uw.find((w) => w.field === "layout_floor").address], preset.layout_floor & 0x0f);
  const door = Object.fromEntries(
    maps.uw.filter((w) => w.field === "door_peg_layer").map((w) => [w.shift ?? 0, w.address]),
  );
  assert.equal(host.ram[door[0]], preset.door_peg_layer & 0x03);
  assert.equal(host.ram[door[2]], (preset.door_peg_layer >> 2) & 0x01);
  assert.equal(host.ram[door[3]], (preset.door_peg_layer >> 3) & 0x01);
});

test("OW poke path follows fixture fallbacks, scroll adjust, and optional skips", async () => {
  const { maps } = loadFixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poke-ow-"));
  fs.mkdirSync(path.join(dir, "presets", "ow"), { recursive: true });
  const wide = {
    area: "ow",
    overworld_area: 0x11b,
    x: 10,
    y: 20,
    camera_h: 10,
    camera_v: 20,
    direction: 4,
    equipped_item: 1,
    scroll_x: 0,
    verify: { module: 9, room_or_ow: 0x1b },
  };
  fs.writeFileSync(path.join(dir, "presets", "index.json"), JSON.stringify({
    wide: "ow/wide.json",
    fallback: "ow/fallback.json",
  }));
  fs.writeFileSync(path.join(dir, "presets", "ow", "wide.json"), JSON.stringify(wide));
  fs.writeFileSync(
    path.join(dir, "presets", "ow", "fallback.json"),
    JSON.stringify({
      area: "ow",
      room_id: 0x22,
      x: 1,
      y: 1,
      camera_h: 1,
      camera_v: 1,
      direction: 0,
      equipped_item: 0,
      verify: { module: 9, room_or_ow: 0x22 },
    }),
  );

  const areaByte = maps.ow.find((w) => Array.isArray(w.field) && w.width === "u8");
  const areaWord = maps.ow.find((w) => Array.isArray(w.field) && w.width === "u16le");
  const scrollX = maps.ow.filter((w) => w.field === "scroll_x");
  const scrollY = maps.ow.filter((w) => w.field === "scroll_y");
  const tilemap = maps.ow.find((w) => w.field === "tilemap");
  const indoor = maps.ow.find((w) => w.value === 0);

  const host = fakeHost();
  host.ram[0x10] = 9;
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "wide" },
    pluginDir: dir,
    manifest: presetManifest(),
    host,
    recipes: { preloadClears: [], inventoryFields: {}, pokeMaps: maps },
  });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(host.ram[areaByte.address], 0x1b);
  assert.equal(u16(host.ram, areaWord.address), 0x11b);
  assert.equal(host.ram[indoor.address], 0);
  const plainScroll = scrollX.find((w) => w.add === undefined);
  const adjustedScroll = scrollX.find((w) => w.add === -2);
  assert.equal(u16(host.ram, plainScroll.address), 0);
  assert.equal(u16(host.ram, adjustedScroll.address), 0xfffe);
  for (const w of scrollY) assert.equal(wrote(host.calls, w.address), false);
  assert.equal(wrote(host.calls, tilemap.address), false);

  const fallbackHost = fakeHost();
  fallbackHost.ram[0x10] = 9;
  const fallback = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "fallback" },
    pluginDir: dir,
    manifest: presetManifest(),
    host: fallbackHost,
    recipes: { preloadClears: [], inventoryFields: {}, pokeMaps: maps },
  });
  assert.equal(fallback.structuredContent.ok, true);
  assert.equal(fallbackHost.ram[areaByte.address], 0x22);
  assert.equal(u16(fallbackHost.ram, areaWord.address), 0x22);
  for (const w of scrollX) assert.equal(wrote(fallbackHost.calls, w.address), false);
});

test("link_state coordinate poke uses the common map and skips the area map", async () => {
  const { maps } = loadFixture();
  const host = fakeHost();
  const x = 0x1111;
  const result = await dispatchHandler({
    kind: "link_state",
    toolArgs: { x, y: 0x2222 },
    pluginDir: "/tmp",
    manifest: presetManifest("link_state"),
    host,
    recipes: { preloadClears: [], inventoryFields: {}, pokeMaps: maps },
  });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.notes, "write-only (no location load)");
  assert.equal(u16(host.ram, maps.common.find((w) => w.field === "x").address), x);
  const room = maps.uw.find((w) => w.field === "room_id");
  assert.equal(wrote(host.calls, room.address), false);
  assert.equal(host.calls.some((c) => c[0] === "assembleWrite"), false);
});
