import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { dispatchHandler } from "../dist/plugin/engine.js";
import { validateManifest } from "../dist/plugin/manifest.js";

function fakeHost(ram = Buffer.alloc(0x10000, 0)) {
  const calls = [];
  return {
    calls,
    ram,
    async readU8(addr) {
      return ram[addr];
    },
    async readU16le(addr) {
      return ram[addr] | (ram[addr + 1] << 8);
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
      // Simulate freerom helper completing on first step batch.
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

test("inventory handler applies write list and optional fixer skip", async () => {
  const host = fakeHost();
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "set_inventory",
        description: "inv",
        params: { type: "object" },
        handler: { kind: "inventory" },
      },
    ],
    layouts: [],
    symbols: { equipment_fixer: null },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "inventory",
    toolArgs: { sword: 2, bow: 2 },
    pluginDir: "/tmp",
    manifest,
    host,
    recipes: {
      inventoryFields: {
        sword: { domain: "snesWorkRam", address: 0xf359, width: "u8" },
        bow: { domain: "snesWorkRam", address: 0xf340, width: "u8" },
      },
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.ok, true);
  assert.equal(host.ram[0xf359], 2);
  assert.equal(host.ram[0xf340], 2);
});

test("unknown preset returns known names", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-plugin-"));
  fs.mkdirSync(path.join(dir, "presets"));
  fs.writeFileSync(
    path.join(dir, "presets", "index.json"),
    JSON.stringify({
      "links_bed": "uw/links_bed.json",
      "ow_eastern": "ow/outside_eastern.json",
    }),
  );
  const host = fakeHost();
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "load_preset",
        description: "p",
        params: { type: "object" },
        handler: { kind: "preset_load" },
      },
    ],
    layouts: [],
    symbols: {},
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "nope" },
    pluginDir: dir,
    manifest,
    host,
    recipes: { preloadClears: [], inventoryFields: {} },
  });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "unknown_preset");
  assert.deepEqual(result.structuredContent.known_presets.sort(), ["links_bed", "ow_eastern"]);
});

test("shuffle remap required errors when capability false", async () => {
  const host = fakeHost();
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "set_link_state",
        description: "s",
        params: { type: "object" },
        handler: { kind: "link_state" },
      },
    ],
    layouts: [],
    symbols: {},
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "link_state",
    toolArgs: { room_id: 1, require_shuffle_remap: true },
    pluginDir: "/tmp",
    manifest,
    host,
    recipes: { preloadClears: [], inventoryFields: {} },
  });
  assert.equal(result.isError, true);
  assert.match(result.structuredContent.message, /vanilla IDs only/);
});

/** Assert STP-park + ROM setCpuState + step (not WRAM multi-byte / frameAdvance). */
function assertSafeRomInvoke(calls, { romEntry, trampolineAddr }) {
  const parkIdx = calls.findIndex(
    (c) => c[0] === "assembleWrite" && typeof c[1] === "string" && /^\s*stp\s*$/i.test(c[1]),
  );
  assert.ok(parkIdx >= 0, "must assemble STP park");
  assert.equal(calls[parkIdx][2], trampolineAddr);
  assert.equal(/\bjsl\b/i.test(String(calls[parkIdx][1])), false, "STP park must not be WRAM JSL");

  const setCpuIdx = calls.findIndex(
    (c, i) =>
      i > parkIdx &&
      c[0] === "setCpuState" &&
      c[1]?.PC === (romEntry & 0xffff) &&
      c[1]?.K === ((romEntry >> 16) & 0xff),
  );
  assert.ok(setCpuIdx > parkIdx, "setCpuState must target ROM entry after STP park");

  const names = calls.map((c) => c[0]);
  const stepIdx = names.indexOf("step", setCpuIdx);
  assert.ok(stepIdx > setCpuIdx, "must instruction-step after setCpuState");

  const window = calls.slice(parkIdx, stepIdx + 1);
  assert.equal(
    window.some((c) => c[0] === "frameAdvance"),
    false,
    "must not frameAdvance before ROM step completes",
  );
  assert.equal(
    window.some((c) => c[0] === "setPc"),
    false,
    "must not setPc into WRAM trampoline",
  );
  assert.equal(
    window.some((c) => c[0] === "assembleWrite" && /\bjsl\b/i.test(String(c[1]))),
    false,
    "must not assemble WRAM JSL payload for invoke",
  );
}

function writeUwPreset(dir) {
  fs.mkdirSync(path.join(dir, "presets", "uw"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "presets", "index.json"),
    JSON.stringify({ links_bed: "uw/links_bed.json" }),
  );
  fs.writeFileSync(
    path.join(dir, "presets", "uw", "links_bed.json"),
    JSON.stringify({
      area: "uw",
      room_id: 0x104,
      x: 0x0940,
      y: 0x215a,
      camera_h: 0x0900,
      camera_v: 0x2110,
      direction: 2,
      equipped_item: 0,
      entrance: 0,
      layout_floor: 0x20,
      door_peg_layer: 0,
      dead_sprites: 0,
      verify: { module: 7, room_or_ow: 0x104 },
    }),
  );
}

test("invoke uses trampoline when load_helper missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-plugin-"));
  writeUwPreset(dir);
  const uwLoad = 0x82d854;
  const host = fakeHost();
  host.ram[0x10] = 7;
  host.ram[0xa0] = 0x04;
  host.ram[0xa1] = 0x01;
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "load_preset",
        description: "p",
        params: { type: "object" },
        handler: { kind: "preset_load" },
      },
    ],
    layouts: [],
    symbols: {
      load_helper: null,
      // omit trampoline_addr — default must be $7EBEB0, never $7E1000
      uw_load: uwLoad,
      uw_rebuild: 0x828157,
      mailbox_mode: 0x0224,
      mailbox_status: 0x0225,
    },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "links_bed" },
    pluginDir: dir,
    manifest,
    host,
    recipes: {
      preloadClears: [{ domain: "snesWorkRam", address: 0x5d, width: "u8", value: 0 }],
      inventoryFields: {},
    },
  });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.invoke, "trampoline");
  assertSafeRomInvoke(host.calls, { romEntry: uwLoad, trampolineAddr: 0x7ebeb0 });
  assert.equal(
    host.calls.some((c) => c[0] === "assembleWrite" && c[2] === 0x7e1000),
    false,
    "trampoline fallback must not use $7E1000",
  );
});

test("equipment_fixer invoke uses STP/ROM/step with default $7EBEB0", async () => {
  const fixer = 0x908abc;
  const host = fakeHost();
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [
      {
        name: "set_inventory",
        description: "inv",
        params: { type: "object" },
        handler: { kind: "inventory" },
      },
    ],
    layouts: [],
    // no trampoline_addr — default must be $7EBEB0 not $7E1000
    symbols: { equipment_fixer: fixer },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "inventory",
    toolArgs: { sword: 1, run_fixer: true },
    pluginDir: "/tmp",
    manifest,
    host,
    recipes: {
      inventoryFields: {
        sword: { domain: "snesWorkRam", address: 0xf359, width: "u8" },
      },
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.fixer_ran, true);
  assertSafeRomInvoke(host.calls, { romEntry: fixer, trampolineAddr: 0x7ebeb0 });
  assert.equal(
    host.calls.some((c) => c[0] === "assembleWrite" && c[2] === 0x7e1000),
    false,
    "equipment_fixer must not default trampoline to $7E1000",
  );
});

test("invoke prefers helper when load_helper symbol set", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-helper-"));
  fs.mkdirSync(path.join(dir, "presets", "uw"), { recursive: true });
  fs.writeFileSync(path.join(dir, "presets", "index.json"), JSON.stringify({ links_bed: "uw/links_bed.json" }));
  fs.writeFileSync(
    path.join(dir, "presets", "uw", "links_bed.json"),
    JSON.stringify({
      area: "uw",
      room_id: 0x104,
      x: 1,
      y: 2,
      camera_h: 1,
      camera_v: 2,
      direction: 0,
      equipped_item: 0,
      entrance: 0,
      layout_floor: 0,
      door_peg_layer: 0,
      verify: { module: 7, room_or_ow: 0x104 },
    }),
  );
  const helper = 0x908000;
  const trampolineAddr = 0x7ebeb0;
  const host = fakeHost();
  host.ram[0x10] = 7;
  host.ram[0xa0] = 0x04;
  host.ram[0xa1] = 0x01;
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [{ name: "load_preset", description: "p", params: { type: "object" }, handler: { kind: "preset_load" } }],
    layouts: [],
    symbols: {
      load_helper: helper,
      trampoline_addr: trampolineAddr,
      mailbox_mode: 0x0224,
      mailbox_status: 0x0225,
    },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "links_bed" },
    pluginDir: dir,
    manifest,
    host,
    recipes: { preloadClears: [], inventoryFields: {} },
  });
  assert.equal(result.structuredContent.invoke, "helper");
  assert.equal(host.ram[0x0224], 0);

  // Call sequence must be STP park → stack return → setCpuState(ROM helper) → step
  // (not WRAM jsl + frameAdvance). A regression to WRAM JSL would fail these asserts.
  const names = host.calls.map((c) => c[0]);
  const parkIdx = host.calls.findIndex(
    (c) => c[0] === "assembleWrite" && typeof c[1] === "string" && /^\s*stp\s*$/i.test(c[1]),
  );
  assert.ok(parkIdx >= 0, "helper path must assemble STP park at trampoline");
  assert.equal(host.calls[parkIdx][2], trampolineAddr);

  const setCpuIdx = host.calls.findIndex((c) => c[0] === "setCpuState");
  assert.ok(setCpuIdx > parkIdx, "setCpuState must follow STP park");
  const cpuState = host.calls[setCpuIdx][1];
  assert.equal(cpuState.PC, helper & 0xffff);
  assert.equal(cpuState.K, (helper >> 16) & 0xff);

  const retMinus1 = (trampolineAddr - 1) >>> 0;
  const stackWrites = host.calls.slice(parkIdx, setCpuIdx).filter((c) => c[0] === "writeU8");
  const stackBytes = new Set(stackWrites.map((c) => c[2] & 0xff));
  assert.ok(stackBytes.has(retMinus1 & 0xff), "stack must push return PCL (trampoline-1)");
  assert.ok(stackBytes.has((retMinus1 >> 8) & 0xff), "stack must push return PCH");
  assert.ok(stackBytes.has((retMinus1 >> 16) & 0xff), "stack must push return PBR");

  const stepIdx = names.indexOf("step", setCpuIdx);
  assert.ok(stepIdx > setCpuIdx, "helper path must instruction-step after setCpuState");
  const frameBeforeStep = host.calls
    .slice(parkIdx, stepIdx + 1)
    .some((c) => c[0] === "frameAdvance");
  assert.equal(frameBeforeStep, false, "must not frameAdvance before mailbox step completes");

  const setPcBeforeStep = host.calls.slice(parkIdx, stepIdx + 1).some((c) => c[0] === "setPc");
  assert.equal(setPcBeforeStep, false, "helper path must not setPc into WRAM trampoline");

  const parkCode = String(host.calls[parkIdx][1]);
  assert.equal(/\bjsl\b/i.test(parkCode), false, "STP park must not be a WRAM JSL payload");
});

test("preset_load inventory_overlay writes sword before invoke", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-overlay-"));
  fs.mkdirSync(path.join(dir, "presets", "uw"), { recursive: true });
  fs.writeFileSync(path.join(dir, "presets", "index.json"), JSON.stringify({ links_bed: "uw/links_bed.json" }));
  fs.writeFileSync(
    path.join(dir, "presets", "uw", "links_bed.json"),
    JSON.stringify({
      area: "uw",
      room_id: 0x104,
      x: 1,
      y: 2,
      camera_h: 1,
      camera_v: 2,
      direction: 0,
      equipped_item: 0,
      entrance: 0,
      layout_floor: 0,
      door_peg_layer: 0,
      verify: { module: 7, room_or_ow: 0x104 },
    }),
  );
  const host = fakeHost();
  host.ram[0x10] = 7;
  host.ram[0xa0] = 0x04;
  host.ram[0xa1] = 0x01;
  const manifest = validateManifest({
    id: "alttp-baserom",
    version: "0.1.0",
    tools: [{ name: "load_preset", description: "p", params: { type: "object" }, handler: { kind: "preset_load" } }],
    layouts: [],
    symbols: {
      load_helper: null,
      trampoline_addr: 0x7ebeb0,
      uw_load: 0x82d854,
      uw_rebuild: 0x828157,
    },
    presets: "presets/index.json",
    capabilities: { shuffle_remap: false },
  });
  const result = await dispatchHandler({
    kind: "preset_load",
    toolArgs: { name: "links_bed", inventory_overlay: { sword: 2 } },
    pluginDir: dir,
    manifest,
    host,
    recipes: {
      preloadClears: [],
      inventoryFields: {
        sword: { domain: "snesWorkRam", address: 0xf359, width: "u8" },
      },
    },
  });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(host.ram[0xf359], 2);
});
