import { readDomainBytes, writeDomainBytes, type ToolContext } from "../tools/shared.js";

export interface PluginHostIo {
  readU8(address: number, domain?: string): Promise<number>;
  readU16le(address: number, domain?: string): Promise<number>;
  writeU8(address: number, value: number, domain?: string): Promise<void>;
  writeU16le(address: number, value: number, domain?: string): Promise<void>;
  writeBytes(address: number, data: number[], domain?: string): Promise<void>;
  pause(): Promise<void>;
  frameAdvance(count: number): Promise<void>;
  step(count?: number, type?: string): Promise<void>;
  assembleWrite(code: string, address: number, domain?: string): Promise<{ ok: boolean; address: number }>;
  setPc(pc: number, k?: number): Promise<void>;
  setCpuState(state: Record<string, number>): Promise<void>;
  getCpu(): Promise<Record<string, unknown>>;
}

export function createHostIo(ctx: ToolContext): PluginHostIo {
  const domainDefault = "snesWorkRam";
  return {
    async readU8(address, domain = domainDefault) {
      const bytes = await readDomainBytes(ctx, domain, address, 1);
      return bytes[0] ?? 0;
    },
    async readU16le(address, domain = domainDefault) {
      const bytes = await readDomainBytes(ctx, domain, address, 2);
      return (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8);
    },
    async writeU8(address, value, domain = domainDefault) {
      await writeDomainBytes(ctx, domain, address, [value & 0xff]);
    },
    async writeU16le(address, value, domain = domainDefault) {
      await writeDomainBytes(ctx, domain, address, [value & 0xff, (value >> 8) & 0xff]);
    },
    async writeBytes(address, data, domain = domainDefault) {
      await writeDomainBytes(ctx, domain, address, data.map((b) => b & 0xff));
    },
    async pause() {
      await ctx.bh.call("pause", {});
    },
    async frameAdvance(count) {
      await ctx.bh.call("frame_advance", { count });
    },
    async step(count = 1, type = "instruction") {
      await ctx.bh.call("step", { type, count });
    },
    async assembleWrite(code, address, domain) {
      const r = (await ctx.bh.call("assemble", {
        code,
        address,
        write: true,
        ...(domain ? { domain } : {}),
      })) as { ok?: boolean; address?: number };
      return { ok: r.ok !== false, address: r.address ?? address };
    },
    async setPc(pc, k = 0) {
      await ctx.bh.call("set_cpu_state", { state: { PC: pc, K: k } });
    },
    async setCpuState(state) {
      await ctx.bh.call("set_cpu_state", { state });
    },
    async getCpu() {
      return (await ctx.bh.call("get_cpu_state", {})) as Record<string, unknown>;
    },
  };
}
