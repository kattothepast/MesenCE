#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { HostClient } from "./host.js";
import { startHttpMcpServer, type HttpMcpServerHandle } from "./http-server.js";
import { MesenLauncher } from "./launcher.js";
import { resolvePluginDir } from "./plugin/config.js";
import { tryLoadPlugin, PluginManifestError } from "./plugin/register.js";
import { defaultSymbols } from "./symbols.js";
import { registerTools } from "./tools.js";

const SYMBOLS_PATH = process.env.MESEN_SYMBOLS;
const DEFAULT_HTTP_HOST = "127.0.0.1";
const DEFAULT_HTTP_PORT = 8767;

interface HttpConfig {
  enabled: boolean;
  host: string;
  port: number;
}

function parseHttpPort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid HTTP port "${raw}": must be an integer in 0..65535`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid HTTP port "${raw}": must be an integer in 0..65535`);
  }
  return port;
}

function parseHttpConfig(argv: string[], env: NodeJS.ProcessEnv): HttpConfig {
  let enabled = false;
  let host = env.MESEN_HTTP_HOST && env.MESEN_HTTP_HOST.length > 0
    ? env.MESEN_HTTP_HOST
    : DEFAULT_HTTP_HOST;
  let portRaw: string | undefined;

  if (env.MESEN_HTTP_PORT !== undefined && env.MESEN_HTTP_PORT !== "") {
    enabled = true;
    portRaw = env.MESEN_HTTP_PORT;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--http") {
      enabled = true;
    } else if (arg === "--http-port") {
      const next = argv[++i];
      if (next === undefined) throw new Error("Missing value for --http-port");
      enabled = true;
      portRaw = next;
    } else if (arg.startsWith("--http-port=")) {
      enabled = true;
      portRaw = arg.slice("--http-port=".length);
    } else if (arg === "--http-host") {
      const next = argv[++i];
      if (next === undefined) throw new Error("Missing value for --http-host");
      host = next;
    } else if (arg.startsWith("--http-host=")) {
      host = arg.slice("--http-host=".length);
    }
  }

  const port = portRaw !== undefined ? parseHttpPort(portRaw) : DEFAULT_HTTP_PORT;
  return { enabled, host, port };
}

async function main() {
  const argv = process.argv.slice(2);
  let httpConfig: HttpConfig;
  try {
    httpConfig = parseHttpConfig(argv, process.env);
  } catch (err) {
    process.stderr.write(`[mcp-mesen] FATAL: ${(err as Error).message}\n`);
    process.exit(1);
  }

  if (SYMBOLS_PATH) {
    try {
      const res = defaultSymbols.loadFile(SYMBOLS_PATH);
      process.stderr.write(`[mcp-mesen] loaded ${res.count} symbols from ${res.path}\n`);
    } catch (err) {
      process.stderr.write(`[mcp-mesen] warning: failed to load MESEN_SYMBOLS (${SYMBOLS_PATH}): ${(err as Error).message}\n`);
    }
  }

  const pluginDir = resolvePluginDir(process.env, argv);
  let plugin = undefined as ReturnType<typeof tryLoadPlugin> | undefined;
  try {
    plugin = tryLoadPlugin(pluginDir) ?? undefined;
    if (pluginDir && !plugin) {
      process.stderr.write(`[mcp-mesen] warning: plugin path set but plugin.json missing: ${pluginDir}\n`);
    } else if (plugin) {
      process.stderr.write(`[mcp-mesen] loaded plugin ${plugin.manifest.id}@${plugin.manifest.version} from ${plugin.dir}\n`);
    }
  } catch (err) {
    if (err instanceof PluginManifestError) {
      process.stderr.write(`[mcp-mesen] FATAL: invalid plugin at ${pluginDir}: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const bh = new HostClient();
  const launcher = new MesenLauncher(bh);
  const toolOpts = { launcher, plugin };

  let httpServer: HttpMcpServerHandle | null = null;
  let shuttingDown = false;
  const shutdown = async (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`[mcp-mesen] shutting down (${reason})\n`);
    if (httpServer) {
      try {
        await httpServer.close();
      } catch {
        // Ignore HTTP close errors during shutdown.
      }
    }
    await launcher.stop();
    bh.detach("shutdown");
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  if (httpConfig.enabled) {
    try {
      httpServer = await startHttpMcpServer({
        host: httpConfig.host,
        port: httpConfig.port,
        bh,
        toolOpts,
      });
    } catch (err) {
      process.stderr.write(`[mcp-mesen] FATAL: could not bind HTTP ${httpConfig.host}:${httpConfig.port}: ${err}\n`);
      await launcher.stop();
      process.exit(1);
    }
    process.stderr.write(`[mcp-mesen] MCP server ready (http): ${httpServer.url}\n`);
    return;
  }

  const server = new Server(
    { name: "mcp-mesen", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  registerTools(server, bh, toolOpts);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("[mcp-mesen] MCP server ready (stdio)\n");

  process.stdin.on("end", () => {
    void shutdown("stdin closed");
  });
  process.stdin.on("close", () => {
    void shutdown("stdin closed");
  });
}

main().catch((err) => {
  process.stderr.write(`[mcp-mesen] fatal: ${err}\n`);
  process.exit(1);
});
