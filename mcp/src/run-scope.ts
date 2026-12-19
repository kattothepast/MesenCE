import { decodeWidth, matchWaitOp, widthBytes } from "./memory-ops.js";
import type { WaitForRpcParams } from "./wait-for.js";
import {
  hostCall,
  readDomainBytes,
  resolvedDomain,
  type ToolContext,
} from "./tools/shared.js";

export interface FrameAdvanceResult {
  frames_advanced?: number;
  debugger_break?: boolean;
  status?: { stop?: { reason?: string; breakpoint_id?: string | null } };
}

export interface WaitUntilResult {
  matched: boolean;
  frames: number;
  value: number;
  address: number;
  domain: string;
  debugger_break: boolean;
  stop_reason?: string;
}

export function actualFramesAdvanced(adv: FrameAdvanceResult | Record<string, unknown> | null | undefined): number {
  if (adv && typeof adv === "object" && typeof (adv as FrameAdvanceResult).frames_advanced === "number") {
    return (adv as FrameAdvanceResult).frames_advanced as number;
  }
  return 0;
}

export function debuggerBroke(adv: FrameAdvanceResult | Record<string, unknown> | null | undefined): boolean {
  return Boolean(adv && typeof adv === "object" && (adv as FrameAdvanceResult).debugger_break === true);
}

export async function releaseTouchedPorts(
  ctx: ToolContext,
  family: string,
  ports: Iterable<number>,
): Promise<void> {
  for (const port of ports) {
    await hostCall(ctx, family, "set_input", { port, buttons: {} });
  }
}

export async function withReleasedPorts<T>(
  ctx: ToolContext,
  family: string,
  ports: Set<number>,
  fn: () => Promise<T>,
): Promise<T> {
  let primary: unknown;
  try {
    return await fn();
  } catch (err) {
    primary = err;
    throw err;
  } finally {
    if (ports.size > 0) {
      try {
        await releaseTouchedPorts(ctx, family, ports);
      } catch (cleanupErr) {
        if (primary === undefined) throw cleanupErr;
      }
    }
  }
}

export async function waitUntilMemory(
  ctx: ToolContext,
  family: string,
  params: WaitForRpcParams,
): Promise<WaitUntilResult> {
  const domain = resolvedDomain(ctx, params.domain);
  const nbytes = widthBytes(params.width);
  const readValue = async () => decodeWidth(await readDomainBytes(ctx, domain, params.address, nbytes), params.width);
  let current = await readValue();
  let previous: number | undefined;
  let frames = 0;
  if (params.op !== "changed" && matchWaitOp(current, previous, params.op, params.value, params.mask)) {
    return {
      matched: true,
      frames: 0,
      value: current,
      address: params.address,
      domain,
      debugger_break: false,
    };
  }
  previous = current;
  while (frames < params.max_frames) {
    const remaining = params.max_frames - frames;
    const step = Math.min(params.poll_interval, remaining);
    const adv = await hostCall<FrameAdvanceResult>(ctx, family, "frame_advance", { count: step });
    const advanced = actualFramesAdvanced(adv);
    frames += advanced;
    current = await readValue();
    const broke = debuggerBroke(adv);
    const matched = matchWaitOp(current, previous, params.op, params.value, params.mask);
    if (broke) {
      return {
        matched,
        frames,
        value: current,
        address: params.address,
        domain,
        debugger_break: true,
        stop_reason: "breakpoint",
      };
    }
    if (matched) {
      return {
        matched: true,
        frames,
        value: current,
        address: params.address,
        domain,
        debugger_break: false,
      };
    }
    if (advanced <= 0) {
      break;
    }
    previous = current;
  }
  return {
    matched: false,
    frames,
    value: current,
    address: params.address,
    domain,
    debugger_break: false,
  };
}

export function hostStopBreakpointId(status: unknown): string | null {
  if (!status || typeof status !== "object") return null;
  const stop = (status as { stop?: { breakpoint_id?: unknown } }).stop;
  return typeof stop?.breakpoint_id === "string" && stop.breakpoint_id.length > 0 ? stop.breakpoint_id : null;
}
