# AutomationHost contract (MCP sidecar)

This file is the MCP-side contract for protocol v2.

`AutomationHost/PROTOCOL.md` is the authoritative host contract.
The sidecar speaks that protocol directly with Mesen domain names and protocol v2 payloads.

## Transport

- Newline-delimited JSON on the host process **stdin/stdout**.
- Host logs go to **stderr**.
- Request: `{"id": number, "method": string, "params": object}`
- Success: `{"id": number, "ok": true, "result": object}`
- Error: `{"id": number, "ok": false, "error": {"code", "message", "hint"}}`

The sidecar serializes host RPCs (one in-flight request) and serializes complete
MCP tool calls per shared host, including scoped-input cleanup. Responses must
echo `id`.

If a client deadline expires, the sidecar does not retry the mutation. The
connection is treated as uncertain until the host is restarted or reconnected.
Client `frame_advance` deadlines are longer than the host per-frame timeout so
the host can report a normal timeout first.

## Process launch

The sidecar starts the executable from `MESEN_HOST` (or `--exe` / the launch
tool `exe` argument). Default search order:

1. `MESEN_HOST`
2. `<repo>/AutomationHost/bin/Release/net9.0/AutomationHost.exe`
3. `<repo>/AutomationHost/bin/Debug/net9.0/AutomationHost.exe`
4. other `AutomationHost/bin/.../AutomationHost.exe` fallbacks
5. `<repo>/bin/win-x64/Release/AutomationHost.exe`

Windows host binary: `AutomationHost.exe`. Native library: `MesenCore.dll`
(typically `bin/win-x64/Release/MesenCore.dll`).

Linux host binary: `AutomationHost` with no `.exe` suffix, usually
`AutomationHost/bin/Release/net9.0/AutomationHost`. Native library:
`MesenCore.so` (from `make core`, typically `InteropDLL/obj.linux-x64/MesenCore.so`).
Set `MESEN_HOST` to the Linux host binary when it is not on the search path.
Set `MESEN_CORE_PATH` to `MesenCore.so` when the host cannot load it from the
output directory.

The host currently targets **net9.0**.

Launch arguments:

```
--home <isolated-temp-directory>
```

Optional: `--rom <path>`.

`--home` is a fresh temp directory. The sidecar deletes it on stop.

The host speaks JSON on stdin/stdout immediately after start. `ping` is the
readiness probe (`protocol_version` 2).

Window visibility is unsupported. The sidecar is headless.

On `mesen_launch` `action: "stop"`, the sidecar sends `shutdown`, then kills
the process if it does not exit.

HTTP defaults to `127.0.0.1:8767` (`GET /health`, `POST /mcp`). Override the
port with `MESEN_HTTP_PORT`. Override the bind host with `MESEN_HTTP_HOST`;
the bind host must be loopback.

## MCP result contract

Every tool returns:

- `structuredContent`: compact JSON
- `content`: one short text summary, plus an image block only when a screenshot
  or PPU/event preview was requested (`screenshot`, `inspect`/`run`/`layout` with
  `screenshot: true`, or `ppu_view`/`events` with `preview: true`)

Mutating and stepping tools include:

```json
{
  "status": {
    "console": "snes",
    "rom": "game.sfc",
    "frame": 120,
    "paused": true,
    "master_clock": 42884160,
    "stop": { "reason": "frame_advance", "breakpoint_id": null }
  }
}
```

Default payloads stay small. Hex dumps (`format: "hex"`), full register files,
disassembly, and inline PNGs are opt-in.

Errors in `structuredContent` (and the text summary) include `code`, `message`,
and `hint`. Lists paginate with `limit`, `offset`, `total`, `has_more`.

Tool names are `mesen_*` only. Memory domains are Mesen names such as
`snesWorkRam`. Input uses 0-based `port` and lowercase button names from
`get_info.buttons`. `press_buttons` is a one-frame poke and does not advance a
frame.

Host `set_input` remains sticky: omitted buttons stay released only after the
next `set_input` on that port. `mesen_run`, `mesen_wait_for`, and
`mesen_play_input_sequence` apply their input only for that call. When the call
ends they release only the ports they touched by sending `set_input` with empty
buttons, and they do not advance a frame during that release. Nested
`wait_for.hold_buttons` / `port` override top-level `mesen_run` defaults.

## Tool surface

Primitives kept as their own tools: `ping`, `get_info`, `list_memory_domains`,
`pause`, `unpause`, `frame_advance`, `reset`, `screenshot`, `save_state`,
`load_state`, `wait_for`, `search_memory`, `scan_pattern`, `memory_snapshot`,
`press_buttons`, `press_buttons_multi`, `play_input_sequence`, `get_registers`,
`set_register`, `disassemble`, `load_rom`, `close_rom`.

Consolidated tools:

| Tool | Actions / notes |
| --- | --- |
| `mesen_read` | `address`, optional `domain`, `width` `u8\|u16\|u32\|bytes`, `length`, optional `format` |
| `mesen_write` | `address`, optional `domain`, `width`, `value` or `data` |
| `mesen_state` | `save\|load\|list\|delete`, named slots and optional file `path` |
| `mesen_breakpoint` | `add\|remove\|list\|hits` |
| `mesen_symbols` | `load\|lookup\|list\|clear`, plus native `label_set\|label_clear\|label_lookup` |
| `mesen_layout` | `list\|observe\|write` |
| `mesen_movie` | `status\|play\|stop\|save\|record` |
| `mesen_layers` | `get\|set` |
| `mesen_speed` | `get\|set` |
| `mesen_launch` | `start\|stop\|restart\|status` |

Workflows:

- `mesen_inspect`: read-only snapshot. Optional `observe`, `reads`, `registers`,
  `disassemble`, `hits`, `screenshot`, `events`, `sprites`, `palette`. Event,
  sprite, and palette slices return summaries only. Returns requested slices
  plus `status`.
- `mesen_run`: optional input sequence or held buttons, `max_frames`, `wait_for`,
  breakpoint stop, and the same inspect bundle. Stops at a confirmed pause and
  reports why. If both `wait_for` and `max_frames` are present, the wait uses
  `wait_for.max_frames` and falls back to top-level `max_frames`. A run-owned
  temporary breakpoint is removed after hit, miss, or failure.
- `mesen_wait_for`: composed wait that uses actual `frames_advanced` and stops
  on a debugger break instead of counting intended poll frames.

Debugger tools: `mesen_step`, `mesen_eval`, `mesen_callstack`, `mesen_cpu_state`,
`mesen_ppu_state`, `mesen_trace`, `mesen_freeze`, `mesen_access_counts`,
`mesen_cdl`, `mesen_events`, `mesen_ppu_view`, `mesen_assemble`, `mesen_cheats`,
`mesen_profiler`. `mesen_step` also accepts `back_instruction`, `back_scanline`,
and `back_frame`. `mesen_rewind` commits the live emulator backward by frame
count and reports `no_history` when the rewind buffer cannot cover the request.
`mesen_get_info` includes `rewind` and capabilities `step_back` and `rewind`.

| Tool | Actions / notes |
| --- | --- |
| `mesen_events` | `snapshot\|list\|get`. Compact paginated list. `preview: true` attaches an event bitmap. |
| `mesen_ppu_view` | `tiles\|tilemap\|sprites\|palette`. Structured metadata by default. `preview: true` attaches a PNG. |
| `mesen_assemble` | Assemble CPU text at `address`. `write: true` writes bytes and returns status. |
| `mesen_cheats` | `list\|set\|clear\|convert`. `set`/`clear` return status. |
| `mesen_profiler` | `get\|reset`. Paginated `{ address, name?, call_count, cycle_count }`. |

Layouts load from `MESEN_LAYOUTS` (or package `layouts/`). Symbols load from
`MESEN_SYMBOLS` or `mesen_symbols`. Layout fields use Mesen domain names.

## Host methods the sidecar calls

v1 methods remain: `ping`, `get_info`, `load_rom`, `close_rom`, `pause`,
`unpause`, `frame_advance`, `reset`, `read_range`, `write_range`, `screenshot`,
`save_state`, `load_state`, `mem_state`, `set_input`, `get_registers`,
`set_register`, `disassemble`, `add_breakpoint`, `remove_breakpoint`,
`list_breakpoints`, `get_breakpoint_hits`, `layers_get`, `layers_set`,
`get_speed`, `set_speed`, `movie_*`, `shutdown`.

v2 additions: `state`, `step`, `rewind`, `eval`, `callstack`, `get_cpu_state`,
`set_cpu_state`, `get_ppu_state`, `set_ppu_state`, `trace`, `freeze`,
`access_counts`, `cdl`, `labels`, `events`, `ppu_view`, `assemble`, `cheats`,
`profiler`.

`read_range` / `write_range` still use base64 `data`. The sidecar may compose
`u8`/`u16`/`u32` reads from `read_range`. Named `mesen_state` slots may use host
`state` or in-process blobs over `mem_state`.

Sidecar-composed tools (no dedicated host method): `wait_for`, `search_memory`,
`scan_pattern`, `memory_snapshot`, `press_buttons*`, `play_input_sequence`,
`inspect`, `run`, layout observe/write.

## Unsupported slices

- `movie` `set_readonly` / `get_input` and visible-window movie options
- `launch` `visible: true`
- `layers` on non-SNES consoles
- `speed` `frameskip` other than `0`
- Lua / `mesen_script`
