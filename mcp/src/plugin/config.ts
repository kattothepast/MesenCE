export function parsePluginArgv(argv: string[]): { pluginDir: string | null } {
  let pluginDir: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--plugin") {
      const next = argv[++i];
      if (next === undefined) throw new Error("Missing value for --plugin");
      pluginDir = next;
    } else if (arg.startsWith("--plugin=")) {
      pluginDir = arg.slice("--plugin=".length);
    }
  }
  return { pluginDir };
}

export function resolvePluginDir(env: NodeJS.ProcessEnv, argv: string[]): string | null {
  const fromArgv = parsePluginArgv(argv).pluginDir;
  if (fromArgv) return fromArgv;
  const fromEnv = env.MESEN_MCP_PLUGIN_PATH;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return null;
}
