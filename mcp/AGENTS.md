# mcp-mesen agent notes

This sidecar is game-agnostic. Drive MesenCE through `AutomationHost`; keep layouts, symbols, and ROM paths as inputs, not hardcoded titles.

## Names and payloads

- Built-in tools are `mesen_*`. When a plugin is loaded, its tool names come from the manifest (e.g. `load_preset`).
- Every tool returns `structuredContent` JSON plus one short text summary. An image block is included only when a screenshot or preview was requested.
- Memory domains are Mesen names such as `snesWorkRam`.
- Timing uses `master_clock` (and `master_clock_rate` from `mesen_get_info`).
- Input uses 0-based `port` and lowercase button names from `mesen_get_info.buttons`.

## Game plugins

Point `MESEN_MCP_PLUGIN_PATH` (or `--plugin`) at a directory with `plugin.json`. For ALTTP / festive baserom warps, use `alttp-baserom/mcp-plugin` (sibling festive baserom tree). That package registers `load_preset`, `set_link_state`, and `set_inventory` (vanilla-stable room/entrance/OW IDs). See `docs/skills/mesen-alttpr/SKILL.md` §4–5. Do not hardcode ALTTP warp tools under `src/tools/`.

`load_preset` / interactive warps require being **past title** (in-game or file-select→continue), not cold attract (`module=20`).

Poke address tables come from the loaded plugin's `handlers/poke_maps.json` (schema `schemas/poke-maps.schema.json`, ALTTP example `tests/fixtures/alttp-poke-maps.json`). Ship the same file at `alttp-baserom/mcp-plugin/handlers/poke_maps.json` on a paired festive-winter commit when baserom does not have it yet. Without that file the engine writes no poke addresses.

## Layouts and workflows

- `mesen_layout` actions: `list|observe|write`. Layout fields use Mesen domain names.
- `mesen_inspect`: read-only snapshot of requested slices plus `status`.
- `mesen_run`: advance with optional input, `max_frames`, `wait_for`, or a breakpoint stop, then the inspect bundle.
- `mesen_step` can step backward with `back_instruction`, `back_scanline`, or `back_frame`. `mesen_rewind` commits the live emulator back by frames. Both need recorded history; check `mesen_get_info.rewind`.

## HTTP

Streamable HTTP binds loopback by default:

- `GET /health`
- `POST /mcp`
- Default: `127.0.0.1:8767`
- Override with `MESEN_HTTP_PORT` (and `MESEN_HTTP_HOST` for the loopback host)

stdio remains the default transport when HTTP is not enabled.

## Environment

| Variable | Role |
| --- | --- |
| `MESEN_HOST` | Path to the AutomationHost binary |
| `MESEN_HTTP_PORT` | HTTP port override; setting it enables HTTP |
| `MESEN_HTTP_HOST` | HTTP bind host (loopback) |
| `MESEN_LAYOUTS` | Directory of layout JSON files |
| `MESEN_SYMBOLS` | Symbol file loaded at sidecar start |
| `MESEN_CORE_PATH` | Path to `MesenCore.dll` or `MesenCore.so` |
| `MESEN_TEST_ROM` | Optional ROM path for live host tests |
| `MESEN_MCP_PLUGIN_PATH` | Directory containing `plugin.json`; registers plugin tools (may omit `mesen_` prefix) |

## Unsupported slices

- Visible windows (`mesen_launch` `visible: true`)
- Lua / `mesen_script`
- `frameskip` other than `0`
- Layers on non-SNES consoles

See `README.md` and `docs/HOST_CONTRACT.md` for launch paths, tool actions, and the host protocol.
