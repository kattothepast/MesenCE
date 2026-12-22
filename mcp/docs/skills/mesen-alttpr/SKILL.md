---
name: mesen-alttpr
description: Use when testing, verifying, or debugging A Link to the Past / ALTTPR (or SNES/NES) ROM edits through the mcp-mesen MCP server.
---

# Debugging ALTTPR with `mcp-mesen`

Headless only. Do not request `visible: true`, Lua/`mesen_script`, or retry a timed-out mutation. Load this skill from **one** path (installed junction **or** `../MesenCE/mcp/docs/skills/mesen-alttpr/SKILL.md`).

## 1. Matching repo test first

Run the existing test before interactive MCP. Scripted runs reuse `SeedSession`. Use MCP only for a new check the suite does not cover.

- **alttpr-baserom static:** `pytest tests -m "static and not slow" --skip-build` (no emulator).
- **alttpr-baserom live:** `pytest tests -m emu -n 3 --dist loadfile --skip-build`. Reuse `tests/helpers/nav.py` and `SeedSession`.
- **alttpr-python:** `python -m pytest test/emu -m emu` (or `uv run pytest test/emu -m emu`). Prefer `test/emu/session.py` `SeedSession`.

## 2. New interactive check

1. `GET` `/health` (default `http://127.0.0.1:8767/health`; honor `MESEN_MCP_URL` / `MESEN_HTTP_PORT`). Reuse a healthy sidecar/host. If down, start from the sibling MesenCE tree (`MESEN_MCP_ROOT` or `../MesenCE`): `npm --prefix <mesen-root>/mcp run start:http`.
2. `mesen_launch` `action: "start"`, `mute: true`, `reuse: true`, `wait_ready: true`. Switch ROMs with `mesen_load_rom`. Leave the host running between checks; `action: "stop"` only to close it.
3. Take **one** small structured observation: `mesen_inspect` with `observe` as one `{ layout: "alttpr", group }` or an array of those groups (`core`, `link`, `vitals`, `items`, `equipment`, `progress`).

Do not loop `mesen_press_buttons` + `mesen_frame_advance`. Bundle input, wait, and observation in one `mesen_run` (same inspect slices, plus `stop_reason`).

- **Held input:** `hold_buttons` + `max_frames` (integer). Example: `{ "hold_buttons": ["a"], "max_frames": 8, "observe": { "layout": "alttpr", "group": "core" } }`.
- **`frames`:** a per-frame sequence of `{ buttons, port? }` objects, used only when each frame needs its own input.
- **Wait:** `wait_for` (nested `wait_for.max_frames` wins; top-level `max_frames` is the fallback).
- When `mesen_run` or `mesen_wait_for` returns, touched ports are already released and the emulator is still on the stop frame. The next call can inspect or run immediately.

## 3. Layouts, diffs, filters, rollback

- `mesen_layout` `list` once if needed. Write named fields with `action: "write"`. `raw: true` skips enum/bitfield formatting. Layout: `mcp/layouts/alttpr.json`.
- Unknown addresses: `mesen_memory_snapshot` `save` → trigger → `diff` (`changed` | `increased` | `decreased`, tight `limit`). Delete snapshots when done.
- Pass `names` / inspect-run `registers` once names are known. On hot addresses, pass breakpoint `value`, `mask`, and `op`.
- Domains: `snesWorkRam`, `snesVideoRam`, `snesCgRam`, `snesMemory`. `snesWorkRam` is 0-based. CPU bus breakpoints use `scope: "snesMemory"`. Input: 0-based `port`, lowercase buttons from `mesen_get_info.buttons`.
- Load a `.sym` once (`mesen_symbols` `load` or `MESEN_SYMBOLS`), then pass `symbol` instead of `address`.
- Durable rollback: named `mesen_state` slots (`save` / `load`). `mesen_rewind` or `mesen_step` `back_instruction` / `back_scanline` / `back_frame` only when recent paused history covers the request. Rewind requires pause and fails with `no_history`. History is cleared by `reset`, `load_state`, and `load_rom`.
- Screenshots and PPU/event `preview` are opt-in. Default payloads stay structured.

## 4. Layer boundary

- `mcp/` core stays generic: built-in tools are `mesen_*`; layouts observe/write.
- **Warps / Link state:** load the alttp-baserom MCP plugin (`MESEN_MCP_PLUGIN_PATH` or `--plugin` pointing at `alttp-baserom/mcp-plugin`). Use plugin tools `load_preset`, `set_link_state`, and `set_inventory` (vanilla-stable IDs). Do not hardcode ALTTP warp logic into `mcp/src/tools/`.
- **Poke maps:** Link / UW / OW WRAM addresses live in `alttp-baserom/mcp-plugin/handlers/poke_maps.json`. Schema: `mcp/schemas/poke-maps.schema.json`. Example to copy onto a paired festive-winter commit: `mcp/tests/fixtures/alttp-poke-maps.json`. A plugin directory without that file applies no poke writes.
- Seed-suite helpers in `alttpr-baserom` `tests/helpers/nav.py` remain valid for pytest; prefer the MCP plugin for interactive MCP sessions.
- Sibling `lttphack` is ASM reference only (algorithms for poke+load).

## 5. Plugin warps

**Boot prerequisite:** `load_preset` / interactive warps need the game **past title** (file-select → continue, or already in-game). Do **not** call them from cold attract (`module=20`); verify will fail. Advance past the title screen first (e.g. `mesen_run` / held input), then warp.

1. Ensure sidecar started with plugin: `MESEN_MCP_PLUGIN_PATH=/path/to/alttp-baserom/mcp-plugin`.
2. `tools/list` should include `load_preset`, `set_link_state`, `set_inventory`.
3. Confirm past title (not attract / `module=20`), then example: `{ "name": "load_preset", "arguments": { "name": "courtyard" } }` → expect `ok`, `module: 7`, `room_or_ow: 85`.
4. Inventory: `{ "name": "set_inventory", "arguments": { "sword": 2, "bow": 2 } }`.
5. On `unknown_preset`, use returned `known_presets`. On shuffle seeds, do not pass `require_shuffle_remap: true` in v1.
