import type { FieldWidth } from "./layouts.js";
import type { WaitWidth } from "./wait-for.js";

export type AnyWidth = FieldWidth | WaitWidth | "u16" | "u32";

export function widthBytes(width: string): number {
  switch (width) {
    case "u8":
      return 1;
    case "u16":
    case "u16le":
    case "u16be":
      return 2;
    case "u32":
    case "u32le":
    case "u32be":
      return 4;
    default:
      throw new Error(`Unsupported width "${width}"`);
  }
}

export function decodeWidth(bytes: number[], width: string): number {
  if (bytes.length < widthBytes(width)) {
    throw new Error(`Need ${widthBytes(width)} bytes to decode ${width}, got ${bytes.length}`);
  }
  switch (width) {
    case "u8":
      return bytes[0] & 0xff;
    case "u16":
    case "u16le":
      return (bytes[0] & 0xff) | ((bytes[1] & 0xff) << 8);
    case "u16be":
      return ((bytes[0] & 0xff) << 8) | (bytes[1] & 0xff);
    case "u32":
    case "u32le":
      return (
        ((bytes[0] & 0xff) |
          ((bytes[1] & 0xff) << 8) |
          ((bytes[2] & 0xff) << 16) |
          ((bytes[3] & 0xff) << 24)) >>>
        0
      );
    case "u32be":
      return (
        (((bytes[0] & 0xff) << 24) |
          ((bytes[1] & 0xff) << 16) |
          ((bytes[2] & 0xff) << 8) |
          (bytes[3] & 0xff)) >>>
        0
      );
    default:
      throw new Error(`Unsupported width "${width}"`);
  }
}

export function encodeWidth(value: number, width: string): number[] {
  const v = value >>> 0;
  switch (width) {
    case "u8":
      return [v & 0xff];
    case "u16":
    case "u16le":
      return [v & 0xff, (v >>> 8) & 0xff];
    case "u16be":
      return [(v >>> 8) & 0xff, v & 0xff];
    case "u32":
    case "u32le":
      return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
    case "u32be":
      return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    default:
      throw new Error(`Unsupported width "${width}"`);
  }
}

export function matchWaitOp(
  current: number,
  previous: number | undefined,
  op: string,
  value: number | undefined,
  mask: number | undefined,
): boolean {
  const masked = mask !== undefined ? (current & mask) >>> 0 : current >>> 0;
  const target = value !== undefined ? (mask !== undefined && op !== "bit_set" && op !== "bit_clear" ? (value & mask) >>> 0 : value >>> 0) : undefined;
  switch (op) {
    case "eq":
      return masked === (target ?? 0);
    case "ne":
      return masked !== (target ?? 0);
    case "gt":
      return masked > (target ?? 0);
    case "lt":
      return masked < (target ?? 0);
    case "gte":
      return masked >= (target ?? 0);
    case "lte":
      return masked <= (target ?? 0);
    case "changed":
      return previous !== undefined && current !== previous;
    case "bit_set": {
      const m = mask !== undefined && mask > 0 ? mask : (value ?? 0);
      return ((current & m) >>> 0) === (m >>> 0);
    }
    case "bit_clear": {
      const m = mask !== undefined && mask > 0 ? mask : (value ?? 0);
      return ((current & m) >>> 0) === 0;
    }
    default:
      throw new Error(`Unknown wait op "${op}"`);
  }
}

export function patternMatches(hay: number[], offset: number, bytes: number[], masks: number[]): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (((hay[offset + i] & masks[i]) >>> 0) !== ((bytes[i] & masks[i]) >>> 0)) {
      return false;
    }
  }
  return true;
}
