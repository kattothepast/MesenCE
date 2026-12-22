import fs from "node:fs";
import path from "node:path";
import { errResult, okStructured, type ToolResult } from "../tools/shared.js";
import type { HandlerKind, PluginManifest, WriteStep } from "./types.js";
import type { PluginHostIo } from "./host-io.js";

export interface InventoryField {
  domain: string;
  address: number;
  width: "u8" | "u16le";
}

/** One WRAM write described by plugin `handlers/poke_maps.json`. */
export interface PokeWrite {
  width: "u8" | "u16le";
  address: number;
  domain?: string;
  /** Preset field, or fallback chain (first defined number wins). */
  field?: string | string[];
  /** Constant write. Takes precedence over `field`. */
  value?: number;
  /** Used when no listed field is defined and `optional` is not set. */
  default?: number;
  /** Skip the write when every listed field is absent. */
  optional?: boolean;
  /** Added before shift and mask (for example scroll − 2). */
  add?: number;
  /** Logical right shift after add. */
  shift?: number;
  /** Mask applied after shift. */
  mask?: number;
}

export interface PokeMaps {
  common: PokeWrite[];
  uw: PokeWrite[];
  ow: PokeWrite[];
}

export interface EngineRecipes {
  preloadClears: WriteStep[];
  inventoryFields: Record<string, InventoryField>;
  /** Plugin poke tables. Omitted or empty means the engine writes no poke addresses. */
  pokeMaps?: PokeMaps;
}

export function emptyPokeMaps(): PokeMaps {
  return { common: [], uw: [], ow: [] };
}

const POKE_ROOT_KEYS = new Set(["common", "uw", "ow", "note"]);
const POKE_WRITE_KEYS = new Set([
  "width",
  "address",
  "domain",
  "field",
  "value",
  "default",
  "optional",
  "add",
  "shift",
  "mask",
  "note",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.length > 0 && v.every((f) => typeof f === "string" && f.length > 0);
}

function reqInt(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) {
    throw new Error(`${where} must be an integer`);
  }
  return v;
}

function parsePokeWrite(raw: unknown, where: string): PokeWrite {
  if (!isPlainObject(raw)) throw new Error(`${where} must be an object`);
  for (const key of Object.keys(raw)) {
    if (!POKE_WRITE_KEYS.has(key)) throw new Error(`${where} has unknown key ${key}`);
  }
  if (raw.width !== "u8" && raw.width !== "u16le") {
    throw new Error(`${where}.width must be u8 or u16le`);
  }
  const address = reqInt(raw.address, `${where}.address`);
  if (address < 0 || address > 0xffff) throw new Error(`${where}.address must be 0..65535`);
  const write: PokeWrite = { width: raw.width, address };
  if (raw.domain !== undefined) {
    if (typeof raw.domain !== "string" || !raw.domain) throw new Error(`${where}.domain must be a non-empty string`);
    write.domain = raw.domain;
  }
  if (raw.field !== undefined) {
    if (typeof raw.field === "string" && raw.field) write.field = raw.field;
    else if (isNonEmptyStringArray(raw.field)) write.field = raw.field;
    else throw new Error(`${where}.field must be a non-empty string or string array`);
  }
  if (raw.value !== undefined) write.value = reqInt(raw.value, `${where}.value`);
  if (write.value === undefined && write.field === undefined) {
    throw new Error(`${where} needs field or value`);
  }
  if (raw.default !== undefined) write.default = reqInt(raw.default, `${where}.default`);
  if (raw.optional !== undefined) {
    if (typeof raw.optional !== "boolean") throw new Error(`${where}.optional must be a boolean`);
    write.optional = raw.optional;
  }
  if (raw.add !== undefined) write.add = reqInt(raw.add, `${where}.add`);
  if (raw.shift !== undefined) {
    const shift = reqInt(raw.shift, `${where}.shift`);
    if (shift < 0 || shift > 31) throw new Error(`${where}.shift must be 0..31`);
    write.shift = shift;
  }
  if (raw.mask !== undefined) {
    const mask = reqInt(raw.mask, `${where}.mask`);
    if (mask < 0) throw new Error(`${where}.mask must be >= 0`);
    write.mask = mask;
  }
  return write;
}

function parsePokeGroup(raw: unknown, name: string): PokeWrite[] {
  if (!Array.isArray(raw)) throw new Error(`poke_maps.${name} must be an array`);
  return raw.map((item, i) => parsePokeWrite(item, `poke_maps.${name}[${i}]`));
}

/** Parse plugin `handlers/poke_maps.json`. Addresses come only from this object. */
export function parsePokeMaps(raw: unknown): PokeMaps {
  if (!isPlainObject(raw)) throw new Error("poke_maps.json must be an object");
  for (const key of Object.keys(raw)) {
    if (!POKE_ROOT_KEYS.has(key)) throw new Error(`poke_maps.json has unknown key ${key}`);
  }
  return {
    common: parsePokeGroup(raw.common, "common"),
    uw: parsePokeGroup(raw.uw, "uw"),
    ow: parsePokeGroup(raw.ow, "ow"),
  };
}

export interface DispatchArgs {
  kind: HandlerKind;
  toolArgs: Record<string, unknown>;
  pluginDir: string;
  manifest: PluginManifest;
  host: PluginHostIo;
  recipes: EngineRecipes;
}

interface PresetJson {
  area: "uw" | "ow";
  room_id?: number;
  overworld_area?: number;
  x: number;
  y: number;
  camera_h: number;
  camera_v: number;
  direction: number;
  equipped_item: number;
  entrance?: number;
  layout_floor?: number;
  door_peg_layer?: number;
  dead_sprites?: number;
  scroll_x?: number;
  scroll_y?: number;
  tilemap?: number;
  sram?: Record<string, number>;
  verify: { module: number; room_or_ow: number };
}

function symNumber(symbols: Record<string, unknown>, key: string): number | null {
  const v = symbols[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isInteger(v)) return null;
  return v;
}

function loadPresetIndex(pluginDir: string, presetsRel: string): Record<string, string> {
  const file = path.join(pluginDir, presetsRel);
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
  return raw;
}

function loadPresetFile(pluginDir: string, rel: string): PresetJson {
  return JSON.parse(fs.readFileSync(path.join(pluginDir, "presets", rel), "utf8")) as PresetJson;
}

async function applyWrites(host: PluginHostIo, steps: WriteStep[]): Promise<void> {
  for (const step of steps) {
    if (step.width === "u8") await host.writeU8(step.address, step.value ?? 0, step.domain);
    else if (step.width === "u16le") await host.writeU16le(step.address, step.value ?? 0, step.domain);
    else await host.writeBytes(step.address, step.data ?? [], step.domain);
  }
}

function presetField(preset: PresetJson, key: string): number | undefined {
  const v = (preset as unknown as Record<string, unknown>)[key];
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return v;
}

function resolvePokeValue(preset: PresetJson, write: PokeWrite): number | undefined {
  let n: number | undefined;
  if (write.value !== undefined) {
    n = write.value;
  } else {
    const fields = write.field === undefined ? [] : Array.isArray(write.field) ? write.field : [write.field];
    for (const key of fields) {
      const found = presetField(preset, key);
      if (found !== undefined) {
        n = found;
        break;
      }
    }
    if (n === undefined) {
      if (write.optional || write.default === undefined) return undefined;
      n = write.default;
    }
  }
  const shifted = ((n + (write.add ?? 0)) >>> (write.shift ?? 0)) >>> 0;
  return write.mask === undefined ? shifted : (shifted & write.mask) >>> 0;
}

async function applyPokeList(host: PluginHostIo, preset: PresetJson, writes: PokeWrite[]): Promise<void> {
  for (const write of writes) {
    const value = resolvePokeValue(preset, write);
    if (value === undefined) continue;
    if (write.width === "u8") await host.writeU8(write.address, value & 0xff, write.domain);
    else await host.writeU16le(write.address, value & 0xffff, write.domain);
  }
}

/** Apply plugin poke tables. `which` selects common Link fields, the area table, or both. */
async function applyPokeMaps(
  host: PluginHostIo,
  preset: PresetJson,
  maps: PokeMaps | undefined,
  which: "all" | "common" | "area",
): Promise<void> {
  const resolved = maps ?? emptyPokeMaps();
  if (which === "all" || which === "common") await applyPokeList(host, preset, resolved.common);
  if (which === "all" || which === "area") {
    await applyPokeList(host, preset, preset.area === "uw" ? resolved.uw : resolved.ow);
  }
}

/** ScratchBufferV — never GFXSTRIPES $7E1000. */
const DEFAULT_TRAMPOLINE = 0x7ebeb0;

function cpuRegisters(cpu: Record<string, unknown>): Record<string, number> {
  const regs = (cpu.registers ?? cpu) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(regs)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/**
 * Invoke a ROM entry by parking STP at trampoline WRAM and setting PC into ROM.
 * Mesen/baserom BRK→BSOD when multi-byte ops are fetched from $7E trampoline WRAM;
 * frame_advance re-enters NMI/main and abandons a set PC — instruction-step instead.
 */
async function invokeRomEntry(
  host: PluginHostIo,
  romEntry: number,
  trampolineAddr: number,
  options?: { mailboxStatus?: number },
): Promise<{ ok: boolean; stage?: string }> {
  const park = await host.assembleWrite("stp", trampolineAddr);
  if (!park.ok) return { ok: false, stage: "assemble" };

  const regs = cpuRegisters(await host.getCpu());
  let sp = (regs.SP ?? regs.S ?? 0x1ff) & 0xffff;
  // RTL returns to (pulled + 1); push trampolineAddr-1 as JSL would.
  const retMinus1 = (trampolineAddr - 1) >>> 0;
  sp = (sp - 1) & 0xffff;
  await host.writeU8(sp, (retMinus1 >> 16) & 0xff); // PBR
  sp = (sp - 1) & 0xffff;
  await host.writeU8(sp, (retMinus1 >> 8) & 0xff); // PCH
  sp = (sp - 1) & 0xffff;
  await host.writeU8(sp, retMinus1 & 0xff); // PCL

  if (typeof host.setCpuState === "function") {
    await host.setCpuState({
      PC: romEntry & 0xffff,
      K: (romEntry >> 16) & 0xff,
      SP: sp,
      S: sp,
    });
  } else {
    await host.setPc(romEntry & 0xffff, (romEntry >> 16) & 0xff);
  }

  const stepFn = typeof host.step === "function" ? host.step.bind(host) : null;
  const mailboxStatus = options?.mailboxStatus;
  if (mailboxStatus !== undefined) {
    for (let i = 0; i < 256; i++) {
      if (stepFn) await stepFn(256, "instruction");
      else await host.frameAdvance(1);
      const status = await host.readU8(mailboxStatus);
      if (status !== 0) return { ok: status === 0x80 };
    }
    return { ok: false, stage: "mailbox_timeout" };
  }

  // No mailbox: one instruction-step batch (RTL → STP park).
  if (stepFn) await stepFn(256, "instruction");
  else await host.frameAdvance(1);
  return { ok: true };
}

async function invokeTrampolineFallback(
  host: PluginHostIo,
  area: "uw" | "ow",
  symbols: Record<string, unknown>,
  trampolineAddr: number,
): Promise<{ ok: boolean; stage?: string }> {
  // FastROM long entries remapped from JP1.0 $02D854/$028157 (UW) / OW load.
  // Host writes former trampoline side-effects (module / indoor flag); ROM calls use STP/ROM/step.
  if (area === "uw") {
    const uwLoad = symNumber(symbols, "uw_load") ?? 0x82d854;
    const uwRebuild = symNumber(symbols, "uw_rebuild") ?? 0x828157;
    const a = await invokeRomEntry(host, uwLoad, trampolineAddr);
    if (!a.ok) return { ok: false, stage: a.stage ?? "uw_load" };
    const b = await invokeRomEntry(host, uwRebuild, trampolineAddr);
    if (!b.ok) return { ok: false, stage: b.stage ?? "uw_rebuild" };
    await host.writeU8(0x10, 7);
    await host.writeU8(0x11, 0);
    return { ok: true };
  }
  const owLoad = symNumber(symbols, "ow_load") ?? 0x82ea30;
  await host.writeU8(0x1b, 0);
  const ran = await invokeRomEntry(host, owLoad, trampolineAddr);
  if (!ran.ok) return { ok: false, stage: ran.stage ?? "ow_load" };
  await host.writeU8(0x10, 9);
  await host.writeU8(0x11, 0);
  return { ok: true };
}

async function invokeLoad(
  host: PluginHostIo,
  area: "uw" | "ow",
  symbols: Record<string, unknown>,
): Promise<{ invoke: "helper" | "trampoline"; stage?: string }> {
  const helper = symNumber(symbols, "load_helper");
  const mailboxMode = symNumber(symbols, "mailbox_mode") ?? 0x0224;
  const mailboxStatus = symNumber(symbols, "mailbox_status") ?? 0x0225;
  const trampolineAddr = symNumber(symbols, "trampoline_addr") ?? DEFAULT_TRAMPOLINE;

  if (helper !== null) {
    try {
      await host.writeU8(mailboxMode, area === "uw" ? 0 : 1);
      await host.writeU8(mailboxStatus, 0);
      const ran = await invokeRomEntry(host, helper, trampolineAddr, { mailboxStatus });
      if (!ran.ok) return { invoke: "helper", stage: ran.stage ?? "run" };
      return { invoke: "helper" };
    } catch {
      // fall through to trampoline
    }
  }

  try {
    const ran = await invokeTrampolineFallback(host, area, symbols, trampolineAddr);
    if (!ran.ok) return { invoke: "trampoline", stage: ran.stage ?? "run" };
    return { invoke: "trampoline" };
  } catch {
    return { invoke: "trampoline", stage: "run" };
  }
}

async function verifyAfter(
  host: PluginHostIo,
  expected: { module: number; room_or_ow: number },
  area: "uw" | "ow",
  frames = 4,
): Promise<{ ok: boolean; module: number; room_or_ow: number }> {
  await host.frameAdvance(frames);
  const module = await host.readU8(0x10);
  const room_or_ow = area === "uw" ? await host.readU16le(0xa0) : await host.readU8(0x8a);
  return {
    ok: module === expected.module && room_or_ow === expected.room_or_ow,
    module,
    room_or_ow,
  };
}

export async function dispatchHandler(args: DispatchArgs): Promise<ToolResult> {
  const { kind, toolArgs, pluginDir, manifest, host, recipes } = args;

  if (kind === "inventory") {
    const written: string[] = [];
    for (const [key, val] of Object.entries(toolArgs)) {
      if (key === "fill" || key === "run_fixer") continue;
      const field = recipes.inventoryFields[key];
      if (!field) continue;
      if (typeof val !== "number") continue;
      if (field.width === "u8") await host.writeU8(field.address, val, field.domain);
      else await host.writeU16le(field.address, val, field.domain);
      written.push(key);
    }
    if (toolArgs.fill === "all") {
      for (const [key, field] of Object.entries(recipes.inventoryFields)) {
        const fillVal = key === "bombs" ? 10 : 1;
        if (field.width === "u8") await host.writeU8(field.address, fillVal, field.domain);
        else await host.writeU16le(field.address, fillVal, field.domain);
        written.push(key);
      }
    }
    let fixer_ran = false;
    const fixer = symNumber(manifest.symbols, "equipment_fixer");
    if (toolArgs.run_fixer !== false && fixer !== null) {
      const trampolineAddr = symNumber(manifest.symbols, "trampoline_addr") ?? DEFAULT_TRAMPOLINE;
      const ran = await invokeRomEntry(host, fixer, trampolineAddr);
      if (!ran.ok) {
        return errResult(`equipment_fixer failed at ${ran.stage ?? "run"}`, "fixer_invoke_failed");
      }
      fixer_ran = true;
    }
    return okStructured(`inventory wrote ${written.length} field(s)`, {
      ok: true,
      written,
      fixer_ran,
    });
  }

  if (toolArgs.require_shuffle_remap === true && manifest.capabilities.shuffle_remap === false) {
    return errResult("vanilla IDs only; shuffle remap not configured", "shuffle_remap_required");
  }

  await host.pause();

  if (kind === "preset_load") {
    const name = toolArgs.name;
    if (typeof name !== "string" || !name) {
      return errResult("name is required", "invalid_args");
    }
    let index: Record<string, string>;
    try {
      index = loadPresetIndex(pluginDir, manifest.presets);
    } catch (err) {
      return errResult(`cannot read presets index: ${(err as Error).message}`, "preset_index_error");
    }
    const rel = index[name];
    if (!rel) {
      return {
        content: [{ type: "text", text: `unknown_preset: ${name}` }],
        structuredContent: {
          code: "unknown_preset",
          message: `Unknown preset "${name}"`,
          known_presets: Object.keys(index),
        },
        isError: true,
      };
    }
    const preset = loadPresetFile(pluginDir, rel);
    await applyWrites(host, recipes.preloadClears);
    await applyPokeMaps(host, preset, recipes.pokeMaps, "all");
    if (preset.sram) {
      for (const [addrStr, value] of Object.entries(preset.sram)) {
        const addr = Number(addrStr);
        await host.writeU8(addr & 0xffff, value);
      }
    }
    if (toolArgs.inventory_overlay && typeof toolArgs.inventory_overlay === "object") {
      for (const [key, val] of Object.entries(toolArgs.inventory_overlay as Record<string, unknown>)) {
        const field = recipes.inventoryFields[key];
        if (!field || typeof val !== "number") continue;
        if (field.width === "u8") await host.writeU8(field.address, val, field.domain);
        else await host.writeU16le(field.address, val, field.domain);
      }
    }
    const invoked = await invokeLoad(host, preset.area, manifest.symbols);
    if (invoked.stage) {
      return errResult(`load invoke failed at ${invoked.stage}`, "load_invoke_failed", `stage=${invoked.stage}`);
    }
    const v = await verifyAfter(host, preset.verify, preset.area);
    if (!v.ok) {
      return {
        content: [{ type: "text", text: "verify_mismatch" }],
        structuredContent: {
          code: "verify_mismatch",
          message: "post-load verify mismatch",
          stage: "verify",
          expected: preset.verify,
          actual: { module: v.module, room_or_ow: v.room_or_ow },
        },
        isError: true,
      };
    }
    return okStructured(`loaded preset ${name}`, {
      ok: true,
      module: v.module,
      room_or_ow: v.room_or_ow,
      notes: `invoke=${invoked.invoke}`,
      invoke: invoked.invoke,
    });
  }

  if (kind === "link_state") {
    const area = toolArgs.overworld_area !== undefined ? "ow" : "uw";
    const preset: PresetJson = {
      area,
      room_id: typeof toolArgs.room_id === "number" ? toolArgs.room_id : undefined,
      overworld_area: typeof toolArgs.overworld_area === "number" ? toolArgs.overworld_area : undefined,
      x: Number(toolArgs.x ?? 0),
      y: Number(toolArgs.y ?? 0),
      camera_h: Number(toolArgs.camera_h ?? toolArgs.x ?? 0),
      camera_v: Number(toolArgs.camera_v ?? toolArgs.y ?? 0),
      direction: Number(toolArgs.direction ?? 0),
      equipped_item: Number(toolArgs.equipped_item ?? 0),
      entrance: typeof toolArgs.entrance === "number" ? toolArgs.entrance : 0,
      layout_floor: typeof toolArgs.layout_floor === "number" ? toolArgs.layout_floor : 0,
      door_peg_layer: typeof toolArgs.door_peg_layer === "number" ? toolArgs.door_peg_layer : 0,
      verify: {
        module: area === "uw" ? 7 : 9,
        room_or_ow:
          area === "uw"
            ? Number(toolArgs.room_id ?? 0)
            : Number(toolArgs.overworld_area ?? 0),
      },
    };

    const locationAffecting =
      toolArgs.room_id !== undefined ||
      toolArgs.overworld_area !== undefined ||
      toolArgs.entrance !== undefined;

    await applyWrites(host, locationAffecting ? recipes.preloadClears : []);
    if (toolArgs.x !== undefined || toolArgs.y !== undefined) {
      await applyPokeMaps(host, preset, recipes.pokeMaps, "common");
    }
    if (locationAffecting) {
      await applyPokeMaps(host, preset, recipes.pokeMaps, "area");
      const invoked = await invokeLoad(host, area, manifest.symbols);
      if (invoked.stage) {
        return errResult(`load invoke failed at ${invoked.stage}`, "load_invoke_failed");
      }
      const v = await verifyAfter(host, preset.verify, area);
      if (!v.ok) {
        return {
          content: [{ type: "text", text: "verify_mismatch" }],
          structuredContent: {
            code: "verify_mismatch",
            message: "post-load verify mismatch",
            stage: "verify",
            expected: preset.verify,
            actual: { module: v.module, room_or_ow: v.room_or_ow },
          },
          isError: true,
        };
      }
      return okStructured("set_link_state loaded", {
        ok: true,
        module: v.module,
        room_or_ow: v.room_or_ow,
        notes: `invoke=${invoked.invoke}`,
        invoke: invoked.invoke,
      });
    }

    return okStructured("set_link_state wrote fields", {
      ok: true,
      module: await host.readU8(0x10),
      room_or_ow: area === "uw" ? await host.readU16le(0xa0) : await host.readU8(0x8a),
      notes: "write-only (no location load)",
    });
  }

  return errResult(`unsupported handler kind: ${kind}`, "plugin_handler_unsupported");
}
