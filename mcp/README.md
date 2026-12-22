# mcp-mesen

MCP sidecar for headless MesenCE. Talks to `AutomationHost` over newline-delimited JSON on stdin/stdout.

## Requirements

- Node.js 22+
- Built `AutomationHost` executable (optional for `tools/list` and unit tests)

The host currently targets **net9.0**.

## Build / test

```bash
cd mcp
npm install
npm run build
npm test
```

Unit tests use a fake host / in-memory transport. Live tests use the built AutomationHost when present. Point `MESEN_HOST` at the host binary and `MESEN_TEST_ROM` at an optional ROM when running those live tests.

### Host build

**Windows:** MSBuild InteropDLL `Release`/`x64`, then `dotnet build AutomationHost/AutomationHost.csproj -c Release`. The host binary is `AutomationHost.exe`. The native library is `MesenCore.dll`.

**Linux:** `make core`, then `dotnet build AutomationHost/AutomationHost.csproj -c Release`. The host binary is `AutomationHost`. The native library is `MesenCore.so`. Set `MESEN_CORE_PATH` if the host cannot find `MesenCore.so`.

## Run

stdio (default):

```bash
npm start
```

Streamable HTTP on loopback (`GET /health`, `POST /mcp`):

```bash
npm run start:http
# http://127.0.0.1:8767/mcp
```

Default bind is `127.0.0.1:8767`. Override the port with `MESEN_HTTP_PORT` (setting it also enables HTTP). Override the bind host with `MESEN_HTTP_HOST`; the host must be loopback.

## Launch

The sidecar speaks AutomationHost protocol v2 (`AutomationHost/PROTOCOL.md`). See `docs/HOST_CONTRACT.md`.

`mesen_launch` starts the AutomationHost executable:

| Source | Path |
|---|---|
| `MESEN_HOST` | explicit override |
| Windows default search | `AutomationHost/bin/Release/net9.0/AutomationHost.exe` (then Debug / other fallbacks; see `docs/HOST_CONTRACT.md`) |
| Linux host binary | `AutomationHost/bin/Release/net9.0/AutomationHost` (no `.exe`). Set `MESEN_HOST` to that path if it is not found automatically. |

Native core: Windows `MesenCore.dll`, Linux `MesenCore.so`. Override with `MESEN_CORE_PATH`.

The process is started with `--home <temp-dir>` so Save RAM stays isolated. `reuse: true` keeps an existing process. `action: "stop"` sends `shutdown` and then kills the process if needed.

`visible: true` returns an error: AutomationHost is headless.

Host logs and native emulator messages go to stderr. The MCP launcher already
forwards AutomationHost stderr to the sidecar stderr. If a parent process starts
`mcp-mesen` or AutomationHost with piped stderr, drain that pipe or redirect it
to a file. An unread stderr PIPE can fill and stall the host, which then looks
like a hung `frame_advance` or MCP call.

## Tools

Built-in tools are `mesen_*` only. When a plugin is loaded via `MESEN_MCP_PLUGIN_PATH` or `--plugin <dir>`, its tool names come from the manifest (for example `load_preset`) and may omit the `mesen_` prefix. Memory domains are Mesen names such as `snesWorkRam`. Input uses 0-based `port` and lowercase button names from `mesen_get_info.buttons`. `mesen_run`, `mesen_wait_for`, and `mesen_play_input_sequence` release held input when the call ends. `mesen_press_buttons` remains a one-frame poke. Host `set_input` stays sticky.

Every tool returns `structuredContent` JSON plus one short text summary. An image block is included only when a screenshot was requested.

`mesen_symbols` actions: `load|lookup|list|clear`, plus native `label_set|label_clear|label_lookup`.

See `docs/HOST_CONTRACT.md` for the tool surface, workflows (`mesen_inspect`, `mesen_run`), debugger dumps (`mesen_events`, `mesen_ppu_view`, `mesen_assemble`, `mesen_cheats`, `mesen_profiler`), and remaining unsupported slices.

Layouts load from `MESEN_LAYOUTS`. Symbols load from `MESEN_SYMBOLS` or `mesen_symbols`. Plugins load from `MESEN_MCP_PLUGIN_PATH` or `--plugin <dir>` (directory with `plugin.json`). Agent notes: `AGENTS.md`.

### ALTTP / baserom link-state plugin

For A Link to the Past warps and inventory setup, point the plugin path at the festive baserom package:

```bash
export MESEN_MCP_PLUGIN_PATH=/path/to/alttp-baserom/mcp-plugin
# or: npm start -- --plugin /path/to/alttp-baserom/mcp-plugin
```

That manifest registers `load_preset`, `set_link_state`, and `set_inventory` (vanilla-stable IDs; see the package README). Interactive MCP sessions should use those tools rather than only seed-suite `nav.py`. Agent skill: `docs/skills/mesen-alttpr/SKILL.md`.

`load_preset` / interactive warps need the ROM **past title** (file-select → continue, or already in-game). Cold attract (`module=20`) will fail post-load verify — advance past the title screen first.

Link / room / overworld poke addresses come from the plugin file `handlers/poke_maps.json` (schema: `schemas/poke-maps.schema.json`). The engine does not ship an ALTTP address table. Festive baserom must include that file at `alttp-baserom/mcp-plugin/handlers/poke_maps.json`. Copy `tests/fixtures/alttp-poke-maps.json` on a paired `festive-winter` commit when the package does not have it yet. A plugin directory without the file applies no poke writes.

## License

The MCP sidecar TypeScript is MIT. MesenCE itself remains GPL-3.0.
