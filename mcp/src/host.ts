import type { ChildProcess } from "node:child_process";
import { adaptRequest } from "./host-adapt.js";
import {
  coerceBytes,
  isHostFailure,
  looksLikeUnknownMethod,
  unimplementedHostMethodError,
  type HostRequest,
} from "./host-protocol.js";

export interface HostTransport {
  write(line: string): void;
  onLine(handler: (line: string) => void): void;
  onClose(handler: (err?: Error) => void): void;
  close(): void;
  readonly connected: boolean;
}

export interface HostClientOptions {
  timeoutMs?: number;
  hostFrameTimeoutMs?: number;
  hostFrameTimeoutSlackMs?: number;
}

export const HOST_FRAME_TIMEOUT_MS = 30000;
export const FRAME_ADVANCE_TIMEOUT_SLACK_MS = 5000;

interface Pending {
  id: number;
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function computePlayInputTimeout(frameCount: number, baseTimeoutMs = 10000): number {
  const safeFrames = Number.isFinite(frameCount) && frameCount > 0 ? frameCount : 0;
  return Math.max(baseTimeoutMs, 1000 + safeFrames * 50);
}

export function computeFrameAdvanceClientTimeout(
  frameCount: number,
  hostTimeoutMs = HOST_FRAME_TIMEOUT_MS,
  slackMs = FRAME_ADVANCE_TIMEOUT_SLACK_MS,
): number {
  const safeFrames = Number.isFinite(frameCount) && frameCount > 0 ? Math.floor(frameCount) : 1;
  const perFrame = Number.isFinite(hostTimeoutMs) && hostTimeoutMs > 0 ? hostTimeoutMs : HOST_FRAME_TIMEOUT_MS;
  const slack = Number.isFinite(slackMs) && slackMs >= 0 ? slackMs : FRAME_ADVANCE_TIMEOUT_SLACK_MS;
  return perFrame * safeFrames + slack;
}

function transportTimeoutError(method: string, timeoutMs: number): Error {
  return new Error(
    `AutomationHost call "${method}" timed out (${timeoutMs}ms). ` +
      `The host may still be executing this request; do not retry the mutation. ` +
      `Restart the host with mesen_launch action "restart" or reconnect.`,
  );
}

function uncertainConnectionError(method: string): Error {
  return new Error(
    `AutomationHost connection is uncertain after a timed-out request (cannot call "${method}"). ` +
      `Do not retry the mutation. Restart the host with mesen_launch action "restart" or reconnect.`,
  );
}

export class MemoryTransport implements HostTransport {
  connected = true;
  private lineHandler: ((line: string) => void) | null = null;
  private closeHandler: ((err?: Error) => void) | null = null;
  readonly written: string[] = [];

  constructor(private readonly onRequest?: (req: HostRequest) => unknown | Promise<unknown>) {}

  write(line: string): void {
    this.written.push(line);
    if (!this.onRequest || !this.lineHandler) return;
    let req: HostRequest;
    try {
      req = JSON.parse(line) as HostRequest;
    } catch (err) {
      this.lineHandler(JSON.stringify({ id: -1, error: { message: (err as Error).message } }));
      return;
    }
    Promise.resolve()
      .then(() => this.onRequest!(req))
      .then((result) => {
        this.lineHandler?.(JSON.stringify({ id: req.id, result: result ?? {} }));
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.lineHandler?.(JSON.stringify({ id: req.id, error: { message } }));
      });
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }

  onClose(handler: (err?: Error) => void): void {
    this.closeHandler = handler;
  }

  close(): void {
    this.connected = false;
    this.closeHandler?.();
  }

  emitLine(line: string): void {
    this.lineHandler?.(line);
  }
}

export function attachStdioTransport(child: ChildProcess): HostTransport {
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) {
    throw new Error("AutomationHost process is missing stdin/stdout pipes");
  }
  stdout.setEncoding("utf8");
  let buf = "";
  let lineHandler: ((line: string) => void) | null = null;
  let closeHandler: ((err?: Error) => void) | null = null;
  let connected = true;

  stdout.on("data", (chunk: string) => {
    buf += chunk;
    while (true) {
      const nl = buf.indexOf("\n");
      if (nl === -1) break;
      const line = buf.slice(0, nl).replace(/\r$/, "").trim();
      buf = buf.slice(nl + 1);
      if (line.length === 0) continue;
      lineHandler?.(line);
    }
  });

  const markClosed = (err?: Error) => {
    if (!connected) return;
    connected = false;
    closeHandler?.(err);
  };
  child.on("exit", () => markClosed(new Error("AutomationHost process exited")));
  child.on("error", (err) => markClosed(err));
  stdout.on("close", () => markClosed(new Error("AutomationHost stdout closed")));

  return {
    get connected() {
      return connected && !child.killed && child.exitCode === null;
    },
    write(line: string) {
      if (!connected) throw new Error("AutomationHost is not connected");
      stdin.write(line.endsWith("\n") ? line : `${line}\n`);
    },
    onLine(handler) {
      lineHandler = handler;
    },
    onClose(handler) {
      closeHandler = handler;
    },
    close() {
      markClosed();
      try {
        stdin.end();
      } catch {
        // ignore
      }
    },
  };
}

export class HostClient {
  private transport: HostTransport | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private chain: Promise<void> = Promise.resolve();
  private systemId: string | null = null;
  private ready = false;
  private uncertain = false;
  private lastTimedOutMethod: string | null = null;
  private readonly timeoutMs: number;
  private readonly hostFrameTimeoutMs: number;
  private readonly hostFrameTimeoutSlackMs: number;
  private memSlots = new Map<string, string>();
  private memSeq = 1;

  constructor(opts: HostClientOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 10000;
    this.hostFrameTimeoutMs = opts.hostFrameTimeoutMs ?? HOST_FRAME_TIMEOUT_MS;
    this.hostFrameTimeoutSlackMs = opts.hostFrameTimeoutSlackMs ?? FRAME_ADVANCE_TIMEOUT_SLACK_MS;
  }

  isConnected(): boolean {
    return this.transport !== null && this.transport.connected;
  }

  isBridgeReady(): boolean {
    return this.ready && this.isConnected();
  }

  getSystemId(): string | null {
    return this.systemId;
  }

  setSystemId(id: string | null): void {
    this.systemId = id;
  }

  attach(transport: HostTransport): void {
    this.detach("replaced");
    this.transport = transport;
    this.ready = false;
    this.uncertain = false;
    this.lastTimedOutMethod = null;
    transport.onLine((line) => this.onLine(line));
    transport.onClose((err) => {
      this.failAll(err ?? new Error("AutomationHost disconnected"));
      this.transport = null;
      this.ready = false;
      this.systemId = null;
    });
  }

  detach(reason = "detached"): void {
    const t = this.transport;
    this.transport = null;
    this.ready = false;
    this.failAll(new Error(`AutomationHost ${reason}`));
    if (t) {
      try {
        t.close();
      } catch {
        // ignore
      }
    }
  }

  markReady(): void {
    this.ready = true;
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private onLine(line: string): void {
    if (process.env.MESEN_MCP_DEBUG) {
      process.stderr.write(`[mesen-mcp] RX ${line}\n`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      process.stderr.write(`[mesen-mcp] bad host JSON: ${(err as Error).message}\n`);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || !("id" in parsed)) {
      process.stderr.write(`[mesen-mcp] host message missing id: ${line}\n`);
      return;
    }
    const id = Number((parsed as { id: unknown }).id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    this.ready = true;
    if (isHostFailure(parsed)) {
      const errObj = (parsed as { error?: { message?: string; code?: string; hint?: string } }).error;
      const message = errObj?.message || "host error";
      const code = errObj?.code ? ` [${errObj.code}]` : "";
      const hint = errObj?.hint ? ` Hint: ${errObj.hint}` : "";
      if (looksLikeUnknownMethod(message) || errObj?.code === "unknown_method") {
        pending.reject(unimplementedHostMethodError(pending.method, pending.method));
      } else {
        pending.reject(new Error(`${message}${code}${hint}`));
      }
      return;
    }
    const result = "result" in parsed ? (parsed as { result: unknown }).result : parsed;
    pending.resolve(result);
  }

  getTimeoutForCall(method: string, params: Record<string, unknown> = {}): number {
    if (method === "frame_advance") {
      const count = typeof params.count === "number" ? params.count : 1;
      const hostTimeout =
        typeof params.timeout_ms === "number" && params.timeout_ms > 0
          ? params.timeout_ms
          : this.hostFrameTimeoutMs;
      return computeFrameAdvanceClientTimeout(count, hostTimeout, this.hostFrameTimeoutSlackMs);
    }
    if (method === "play_input_sequence" && Array.isArray(params.frames)) {
      return computeFrameAdvanceClientTimeout(params.frames.length, this.hostFrameTimeoutMs, this.hostFrameTimeoutSlackMs);
    }
    if (method === "wait_for" && typeof params.max_frames === "number") {
      return computeFrameAdvanceClientTimeout(params.max_frames, this.hostFrameTimeoutMs, this.hostFrameTimeoutSlackMs);
    }
    if (method === "rewind" || method === "step") {
      const hostTimeout =
        typeof params.timeout_ms === "number" && params.timeout_ms > 0
          ? params.timeout_ms
          : method === "rewind"
            ? 20000
            : 15000;
      return Math.max(this.timeoutMs, hostTimeout + this.hostFrameTimeoutSlackMs);
    }
    return this.timeoutMs;
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const run = this.chain.then(() => {
      if (method === "state") return this.namedStateNow(params) as Promise<T>;
      if (method === "mem_state") return this.memStateNow(params) as Promise<T>;
      return this.callNow<T>(method, params);
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async namedStateNow(params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.callNow("state", params);
    } catch {
      return this.memStateNow({ ...params, action: params.action, op: params.action });
    }
  }

  private async memStateNow(params: Record<string, unknown>): Promise<unknown> {
    const action = String(params.action ?? params.op ?? "");
    if (action === "save") {
      const saved = await this.callNow<{ data?: string }>("mem_state", { op: "save" });
      const data = typeof saved?.data === "string" ? saved.data : "";
      if (!data) throw new Error("mem_state save returned no data blob");
      const name =
        typeof params.name === "string" && params.name.length > 0
          ? params.name
          : `state-${this.memSeq++}`;
      if (!this.memSlots.has(name) && this.memSlots.size >= 16) {
        throw new Error("mem_state: at most 16 named slots; delete one first");
      }
      this.memSlots.set(name, data);
      return { name, saved: true };
    }
    if (action === "load") {
      const name = typeof params.name === "string" ? params.name : "";
      const data = typeof params.data === "string" ? params.data : this.memSlots.get(name);
      if (!data) throw new Error(`mem_state load: unknown slot "${name}"`);
      const loaded = await this.callNow("mem_state", { op: "load", data });
      return { name: name || undefined, ...(typeof loaded === "object" && loaded ? loaded : {}) };
    }
    if (action === "list") {
      return { states: Array.from(this.memSlots.keys()).map((name) => ({ name })) };
    }
    if (action === "delete") {
      const deleted: string[] = [];
      if (params.all === true) {
        deleted.push(...this.memSlots.keys());
        this.memSlots.clear();
      } else if (typeof params.name === "string" && this.memSlots.delete(params.name)) {
        deleted.push(params.name);
      }
      return { deleted, remaining: this.memSlots.size };
    }
    throw new Error(`mem_state requires action save, load, list, or delete (got ${action})`);
  }

  private callNow<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (this.uncertain) {
      return Promise.reject(uncertainConnectionError(this.lastTimedOutMethod ?? method));
    }
    if (!this.transport || !this.transport.connected) {
      return Promise.reject(
        new Error(
          `AutomationHost is not running (cannot call "${method}"). ` +
            `Start it with mesen_launch action "start".`,
        ),
      );
    }
    const timeoutMs = this.getTimeoutForCall(method, params);
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.uncertain = true;
        this.lastTimedOutMethod = method;
        reject(transportTimeoutError(method, timeoutMs));
      }, timeoutMs);
      this.pending.set(id, {
        id,
        method,
        resolve: (r) => resolve(r as T),
        reject,
        timer,
      });
      const adapted = adaptRequest(method, params, this.systemId);
      const payload = JSON.stringify({ id, method: adapted.method, params: adapted.params });
      if (process.env.MESEN_MCP_DEBUG) {
        process.stderr.write(`[mesen-mcp] TX ${payload}\n`);
      }
      try {
        this.transport!.write(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async readBytes(domain: string, address: number, length: number): Promise<number[]> {
    const out: number[] = [];
    const CHUNK = 4096;
    for (let offset = 0; offset < length; offset += CHUNK) {
      const n = Math.min(CHUNK, length - offset);
      const result = await this.call("read_range", {
        domain,
        address: address + offset,
        length: n,
      });
      const bytes = coerceBytes(result);
      if (bytes.length !== n) {
        throw new Error(
          `read_range (${domain} @ ${address + offset}) returned ${bytes.length} bytes, expected ${n}`,
        );
      }
      out.push(...bytes);
    }
    return out;
  }

  async writeBytes(domain: string, address: number, bytes: number[]): Promise<number> {
    const CHUNK = 4096;
    let written = 0;
    for (let offset = 0; offset < bytes.length; offset += CHUNK) {
      const slice = bytes.slice(offset, offset + CHUNK);
      const result = await this.call<{ written?: number }>("write_range", {
        domain,
        address: address + offset,
        bytes: slice,
      });
      written += typeof result?.written === "number" ? result.written : slice.length;
    }
    return written;
  }
}
