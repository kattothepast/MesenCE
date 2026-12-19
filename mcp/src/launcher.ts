import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachStdioTransport, HostClient } from "./host.js";

export const DEFAULT_STOP_TIMEOUT_MS = 5_000;

export interface LauncherStatus {
  running: boolean;
  pid: number | null;
  rom: string | null;
  exe: string | null;
  home: string | null;
  hidden: boolean;
  warning?: string;
}

export interface LaunchOptions {
  rom?: string;
  exe?: string;
  visible?: boolean;
  mute?: boolean;
  unthrottled?: boolean;
}

export interface SpawnedProcess {
  pid?: number;
  exitCode: number | null;
  killed: boolean;
  stdin?: NodeJS.WritableStream | null;
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit", listener: () => void): unknown;
}

export interface LauncherDeps {
  spawn?: (cmd: string, args: string[]) => SpawnedProcess;
  existsSync?: (p: string) => boolean;
  mkdirSync?: typeof fs.mkdirSync;
  rmSync?: typeof fs.rmSync;
  stopTimeoutMs?: number;
}

function repoRootFromHere(): string {
  // dist/launcher.js → mcp/ → repo
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function hostBinaryNames(): string[] {
  return ["AutomationHost.exe", "AutomationHost"];
}

function addHostCandidates(candidates: string[], dir: string, names = hostBinaryNames()): void {
  for (const name of names) {
    candidates.push(path.join(dir, name));
  }
}

export function candidateHostPaths(root = repoRootFromHere()): string[] {
  const candidates: string[] = [];
  const names = hostBinaryNames();
  addHostCandidates(candidates, path.join(root, "AutomationHost", "bin", "Release", "net9.0"), names);
  addHostCandidates(candidates, path.join(root, "AutomationHost", "bin", "Debug", "net9.0"), names);
  addHostCandidates(candidates, path.join(root, "AutomationHost", "bin", "Release", "net10.0"), names);
  addHostCandidates(candidates, path.join(root, "AutomationHost", "bin", "Release", "net10.0"), [
    "Mesen.AutomationHost.exe",
    "Mesen.AutomationHost",
  ]);
  addHostCandidates(candidates, path.join(root, "AutomationHost", "bin", "Release", "net8.0"), names);
  addHostCandidates(candidates, path.join(root, "bin", "win-x64", "Release"), names);
  addHostCandidates(candidates, path.join(root, "bin", "linux-x64", "Release"), names);
  addHostCandidates(candidates, path.join(root, "bin", "linux-x64", "Debug"), names);
  addHostCandidates(candidates, path.join(root, "bin", "linux-arm64", "Release"), names);
  addHostCandidates(
    candidates,
    path.join(root, "AutomationHost", "bin", "Release", "net9.0", "publish"),
    names,
  );
  addHostCandidates(
    candidates,
    path.join(root, "AutomationHost", "bin", "Release", "net9.0", "linux-x64", "publish"),
    names,
  );
  addHostCandidates(candidates, path.join(root, "AutomationHost"), names);
  addHostCandidates(candidates, root, names);
  return candidates;
}

export function resolveHostExecutable(
  explicit?: string,
  existsSync: (p: string) => boolean = fs.existsSync,
): string {
  if (explicit && explicit.length > 0) return explicit;
  if (process.env.MESEN_HOST && process.env.MESEN_HOST.length > 0) return process.env.MESEN_HOST;
  for (const candidate of candidateHostPaths()) {
    if (existsSync(candidate)) return candidate;
  }
  return candidateHostPaths()[0];
}

function isNodeScript(exe: string): boolean {
  return /\.(mjs|cjs|js)$/i.test(exe);
}

export class MesenLauncher {
  private readonly deps: Required<LauncherDeps>;
  private child: SpawnedProcess | null = null;
  private rom: string | null = null;
  private exe: string | null = null;
  private home: string | null = null;
  private stopping: Promise<{ stopped: boolean; pid: number | null }> | null = null;

  constructor(
    private readonly host: HostClient,
    deps: LauncherDeps = {},
  ) {
    this.deps = {
      spawn:
        deps.spawn ??
        ((cmd, args) =>
          spawn(cmd, args, {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          }) as unknown as SpawnedProcess),
      existsSync: deps.existsSync ?? fs.existsSync,
      mkdirSync: deps.mkdirSync ?? fs.mkdirSync,
      rmSync: deps.rmSync ?? fs.rmSync,
      stopTimeoutMs: deps.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
    };
  }

  private isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed;
  }

  private cleanupHome(): void {
    if (this.home) {
      try {
        this.deps.rmSync(this.home, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failures for the isolated home directory.
      }
    }
    this.home = null;
  }

  private reset(): void {
    this.host.detach("stopped");
    this.cleanupHome();
    this.child = null;
    this.rom = null;
    this.exe = null;
  }

  start(opts: LaunchOptions = {}): LauncherStatus {
    if (opts.visible === true) {
      throw new Error(
        "Window visibility is unsupported: MesenCE AutomationHost is headless. " +
          "Omit visible or pass visible: false. Screenshots still work via mesen_screenshot.",
      );
    }
    if (this.isRunning()) {
      throw new Error(
        `AutomationHost is already running (pid ${this.child!.pid ?? "unknown"}). Call stop or restart first.`,
      );
    }
    if (this.child !== null) this.reset();

    const exe = resolveHostExecutable(opts.exe, this.deps.existsSync);
    if (!this.deps.existsSync(exe) && !isNodeScript(exe)) {
      throw new Error(
        `AutomationHost executable not found: ${exe}. Set MESEN_HOST to the host binary.`,
      );
    }
    if (isNodeScript(exe) && !this.deps.existsSync(exe)) {
      throw new Error(`AutomationHost script not found: ${exe}. Set MESEN_HOST to the host script.`);
    }
    if (opts.rom && !this.deps.existsSync(opts.rom)) {
      throw new Error(`ROM file not found: ${opts.rom}`);
    }

    const home = path.join(os.tmpdir(), `mesen-mcp-home-${crypto.randomUUID()}`);
    this.deps.mkdirSync(home, { recursive: true });
    const args = ["--home", home];
    if (opts.rom) args.push("--rom", opts.rom);

    let child: SpawnedProcess;
    try {
      if (isNodeScript(exe)) {
        child = this.deps.spawn(process.execPath, [exe, ...args]);
      } else {
        child = this.deps.spawn(exe, args);
      }
    } catch (err) {
      try {
        this.deps.rmSync(home, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw err;
    }

    this.child = child;
    this.rom = opts.rom ?? null;
    this.exe = exe;
    this.home = home;

    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        process.stderr.write(chunk);
      });
    }

    this.host.attach(attachStdioTransport(child as unknown as ChildProcess));

    child.once("exit", () => {
      if (this.child === child) {
        this.reset();
      }
    });

    return this.status();
  }

  async stop(): Promise<{ stopped: boolean; pid: number | null }> {
    if (this.stopping) return this.stopping;
    if (!this.isRunning()) {
      this.reset();
      return { stopped: false, pid: null };
    }

    const child = this.child!;
    const pid = child.pid ?? null;

    const run = async (): Promise<{ stopped: boolean; pid: number | null }> => {
      try {
        await this.host.call("shutdown");
      } catch {
        // Host may already be gone; fall through to kill.
      }

      let exited = child.exitCode !== null;
      let resolveExit: (() => void) | null = null;
      child.once("exit", () => {
        exited = true;
        const fn = resolveExit;
        resolveExit = null;
        fn?.();
      });

      if (!exited) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }

      if (!exited && child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            resolveExit = null;
            if (child.exitCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore
              }
            }
            resolve();
          }, this.deps.stopTimeoutMs);
          timer.unref?.();
          resolveExit = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }

      if (this.child === child) this.reset();
      return { stopped: true, pid };
    };

    const promise = run().finally(() => {
      if (this.stopping === promise) this.stopping = null;
    });
    this.stopping = promise;
    return promise;
  }

  async restart(opts: LaunchOptions = {}): Promise<LauncherStatus> {
    await this.stop();
    return this.start(opts);
  }

  status(): LauncherStatus {
    if (!this.isRunning()) {
      return {
        running: false,
        pid: null,
        rom: null,
        exe: null,
        home: null,
        hidden: true,
      };
    }
    return {
      running: true,
      pid: this.child!.pid ?? null,
      rom: this.rom,
      exe: this.exe,
      home: this.home,
      hidden: true,
    };
  }

  setRom(rom: string | null): void {
    this.rom = rom;
  }
}
