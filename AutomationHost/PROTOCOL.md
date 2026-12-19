# AutomationHost protocol (v2)

Newline-delimited JSON over stdin/stdout. One request object per line, one response object per line. UTF-8, no BOM. Logs and native emulator messages go to stderr only. stdout must contain only protocol lines.

The host is a single-process, single-emulator worker. Launch:

```
AutomationHost --home <directory> [--rom <path>]
```

`--home` is required. The host creates `Saves`, `SaveStates`, `Screenshots`, and `Firmware` under that directory and does not read a desktop `settings.json`.

Protocol v2 is Mesen-native. Memory domains are Mesen `MemoryType` names (`snesWorkRam`, `nesInternalRam`, …).

## Request

```json
{"id":1,"method":"ping","params":{}}
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | number, string, or null | Echoed on the response. Optional. |
| `method` | string | Required. |
| `params` | object | Optional. Method-specific. |

## Success response

```json
{"id":1,"ok":true,"result":{"pong":true,"protocol_version":2}}
```

## Error response

```json
{"id":1,"ok":false,"error":{"code":"no_rom","message":"No ROM is loaded","hint":"Call load_rom with a ROM path first."}}
```

| Field | Meaning |
| --- | --- |
| `error.code` | Stable machine code. |
| `error.message` | Human-readable failure. |
| `error.hint` | Next useful method or parameter. Always present. |

| `error.code` | Meaning |
| --- | --- |
| `invalid_json` | Line is not valid JSON. |
| `invalid_request` | JSON is not a request object or `method` is missing. |
| `unknown_method` | Method name is not supported. |
| `invalid_params` | Missing or malformed parameters. |
| `invalid_domain` | Unknown memory domain name. |
| `rom_not_found` | `load_rom` path does not exist. |
| `load_failed` | Native ROM load failed. |
| `no_rom` | Method requires a loaded ROM. |
| `out_of_range` | Memory access is outside the domain. |
| `no_frame` | No completed PPU frame is cached. |
| `screenshot_failed` | PNG encode failed. |
| `invalid_state` | Savestate missing, corrupt, or from a different ROM filename. |
| `state_failed` | Savestate serialize failed. |
| `timeout` | A wait for pause/frame/step did not complete in time. |
| `unsupported` | Feature is unavailable for this console or host profile. |
| `movie_failed` | Movie play/record failed. |
| `internal_error` | Unexpected host failure. |

## Status object

Mutating and stepping methods include `status`:

```json
{
  "console": "snes",
  "rom": "game.sfc",
  "frame": 120,
  "paused": true,
  "master_clock": 42884160,
  "stop": { "reason": "frame_advance", "breakpoint_id": null }
}
```

`stop.reason` is one of: `pause`, `unpause`, `frame_advance`, `reset`, `load_rom`, `close_rom`, `load_state`, `step`, `rewind`, `breakpoint`, `wait`, `none`. `stop.breakpoint_id` is set when a debugger breakpoint caused the stop.

## Lists

List methods accept `limit` (default 50, max 200 unless noted) and `offset` (default 0) and return `total`, `has_more`, plus the page.

## Methods

### `ping`
Result: `{ "pong": true, "protocol_version": 2 }`.

### `get_info`
Discovery. Result includes `protocol_version`, `api_version`, `home`, `running`, `paused`, `debugger`, `frame_count`, `master_clock`, `master_clock_rate`, `console`, `rom_path`, `rom_name`, `screen_width`, `screen_height`, `cpus`, `domains`, `default_domain`, `buttons`, `capabilities`, `rewind`, `status`.

`domains` lists every loaded-console memory type whose size is greater than zero. Names are camelCase Mesen `MemoryType` values. `buttons` are lowercase names for the loaded console. `capabilities` is a boolean map (`step`, `step_back`, `rewind`, `eval`, `callstack`, `trace`, `freeze`, `access_counts`, `cdl`, `labels`, `layers`, `ppu_state`, `events`, `ppu_view`, `assemble`, `cheats`, `profiler`, …). `rewind` reports `{ "enabled", "buffer_mb", "history_frames", "history_blocks", "memory_bytes" }`. The automation profile pins `buffer_mb` to 64.

### `load_rom`
Params: `{ "path": "<rom path>" }`. Loads the ROM, enables the debugger, applies deterministic test settings, and leaves the emulator paused. Result is `get_info` plus `status`.

### `close_rom`
Stops the current ROM. Result is `get_info` plus `status`.

### `pause` / `unpause`
Hold-while-idle: after `load_rom`, `frame_advance`, `reset`, `load_state`, and `step`, the emulator is paused. `unpause` lets it run freely until `pause` or another holding command. Result includes `status`.

### `frame_advance`
Params: `{ "count": 1, "timeout_ms": 30000 }`. Advances `count` completed frames, or stops early on a debugger break. Returns only after those frames complete or a break is reported. Leaves the emulator paused.

Result: `{ "frames_advanced", "frame_count", "paused", "debugger_break", "status" }`.

Stop and count rules:

- `frames_advanced` is the observed frame-counter delta for this call, including a frame whose counter already incremented before a mid-frame stop.
- If `frame_advance` starts mid-frame after a step or exact stop, completing the already-started frame still counts as reaching the frame boundary even when the counter does not increment again.
- Log-only breakpoints (`pause_on_hit: false`) and filter misses record or ignore the hit, then continue the in-flight frame step. They do not set `debugger_break` and must still complete the requested `count`. A pause during that resume is not treated as frame completion.
- An exact breakpoint (`pause_mode: "exact"`) stops immediately, even if the SNES frame counter already incremented at vblank. `debugger_break` is true and `frames_advanced` may be less than `count`. A mid-frame exact pause is not treated as normal frame completion.
- A frame-end breakpoint (`pause_mode: "frame_end"`) records the hit and stops after that frame completes. Multiple hits in the same frame coalesce into one stop. If the frame-end boundary is already armed, resume keeps that step and does not wait an extra frame. A later `frame_advance` continues from that pause.
- `frame_advance` does not clear an unreported exact or frame-end stop at the start of the next internal frame iteration.

### `reset`
Soft-resets the loaded ROM and leaves it paused. Result includes `status`.

### `read_range`
Params: `{ "domain": "snesWorkRam", "address": 0, "length": 16 }`. Result: `{ "domain", "address", "length", "data" }` where `data` is standard base64.

### `write_range`
Params: `{ "domain", "address", "data" }` with `data` as base64. Result: `{ "domain", "address", "length", "status" }`.

### `screenshot`
Returns the last completed frame as a PNG cropped to the core visible size (`GetBaseScreenSize` / overscan). SNES frames whose PPU buffer is 256×239 with overscan mode off are cropped to the centered 256×224 picture. `width`/`height` match `get_info.screen_width`/`screen_height`.

Result: `{ "frame_index", "width", "height", "hash", "hash_frame_index", "png_base64" }`.

### `frame_hash`
Raw completed-frame SHA1 of the PPU buffer. Result: `{ "frame_index", "hash" }`.

### `save_state` / `load_state`
File or numbered slot. `save_state`: `{ "slot": 1 }` or `{ "path": "<file>" }`. `load_state`: `{ "slot" }`, `{ "path" }`, or `{ "data": "<base64 mss>" }`. Load rejects a state whose header ROM filename does not match. Load leaves the emulator paused and returns `status`.

### `mem_state`
In-memory blobs: `{ "op": "save" }` → `{ "op", "data" }`; `{ "op": "load", "data" }` → info + `status`.

### `state`
Named slots and optional file path. Params: `{ "action": "save"|"load"|"list"|"delete", "name"?, "path"?, "slot"?, "all"? }`. Up to 16 named in-memory slots. `list` paginates. Mutating actions return `status`.

### `set_input`
Params: `{ "port": 0, "buttons": { "a": true, "start": false }, "once"? }`. `port` is 0-based. Button names are lowercase and match `get_info.buttons`. Omitted buttons are released. `once: true` applies the override for the next completed frame only. `set_input` does not advance a frame. Result: `{ "port", "once", "applied_on", "status" }`.

### `get_registers` / `set_register`
SNES CPU registers. Optional `names` subset. Result includes `registers`, `cycles`, `master_clock`. `set_register` returns `{ "name", "value", "status" }`.

### `disassemble`
Params: `{ "address", "count"? }`. `count` defaults to 16 (max 64). Result: `{ "instructions": [{ "address", "disasm", "length" }] }`.

### `add_breakpoint` / `remove_breakpoint` / `list_breakpoints` / `get_breakpoint_hits`
Same breakpoint policy as v1 (`type` `exec|read|write`, `pause_on_hit`, `pause_mode` `frame_end|exact`, optional value/mask/op filter). Hits include `id`, `type`, `addr`, `val`, `frame`, `cycle`, `scanline`, `master_clock`, `stop_kind`. `list_breakpoints` and `get_breakpoint_hits` paginate.

When a hit is ignored by a filter, or `pause_on_hit` is false, the debugger resumes without cancelling an in-flight `frame_advance` or `step`. Exact hits pause at the instruction. Frame-end hits continue to the already armed frame boundary when `frame_advance` is in progress.

### `layers_get` / `layers_set`
SNES layer toggles. Other consoles return `unsupported`.

### `get_speed` / `set_speed`
`frameskip` other than `0` is rejected.

### `movie_status` / `movie_play` / `movie_stop` / `movie_save` / `movie_record`
Mesen movies and files accepted by the existing importer.

### `step`
Params: `{ "type": "instruction"|"over"|"out"|"cpu_cycle"|"scanline"|"frame"|"nmi"|"irq"|"back_instruction"|"back_scanline"|"back_frame", "count": 1, "timeout_ms": 5000 }`. Steps the main CPU and leaves the emulator paused. `back_*` types step backward and default `timeout_ms` to 15000. `count` is a repetition count for every type, including step-back. Result includes `status` with `stop.reason` `step`. Completion is the new debugger break from this step, not a leftover pause from `frame_advance`. A WAI halt step may finish without advancing `master_clock`. A log-only or filter-miss breakpoint encountered during the step is resumed without cancelling the step request, so the step still completes instead of running until timeout. Step-back fails with `no_history` when no rewind frames have been recorded.

### `rewind`
Params: `{ "frames": 1, "timeout_ms": 20000 }`. `frames` is 1..3600. Requires a paused emulator and enough recorded history. Commits the live emulator to the earlier frame and restarts the rewind buffer at that point, so later history is dropped. Result: `{ "frames_rewound", "history_frames", "status" }` with `stop.reason` `rewind`. Fails closed with `no_history` without changing state when history is insufficient, `not_paused` while running, and `movie_active` during movie play or record. History is valid only since the last `load_rom`, `load_state`, or `reset`.

### `eval`
Params: `{ "expression": "a", "cpu"? }`. Result: `{ "value", "result_type", "ok" }`. `result_type` is `numeric`, `boolean`, `invalid`, `divide_by_0`, or `out_of_scope`.

### `callstack`
Result: `{ "frames": [{ "source", "target", "return", "flags" }], "total" }`.

### `get_cpu_state` / `set_cpu_state`
SNES: full CPU register file. `set_cpu_state` params: `{ "state": { "A", "X", ... } }`. Result includes `status` on set.

### `get_ppu_state` / `set_ppu_state`
SNES PPU: `cycle`, `scanline`, `hclock`, `frame_count`, `bg_mode`, `forced_blank`, `brightness`, `overscan`. Set accepts a subset of those fields.

### `trace`
Params: `{ "action": "start"|"stop"|"read"|"clear", "cpu"?, "limit"?, "offset"? }`. `start` enables the trace logger. `read` paginates `{ "rows": [{ "pc", "text" }], "total", "has_more" }`.

### `freeze`
Params: `{ "action": "freeze"|"unfreeze"|"list", "address", "length"?, "domain"? }`. Addresses are domain-relative. `list` reports frozen flags for a range.

### `access_counts`
Params: `{ "action": "get"|"reset", "domain"?, "address"?, "length"?, "limit"?, "offset"? }`. `get` returns per-address read/write/exec counts for the range (paginated). Default domain is the console work RAM / CPU bus as appropriate.

### `cdl`
Params: `{ "action": "stats"|"ranges", "domain"?, "offset"?, "length"? }`. `stats`: `{ "code_bytes", "data_bytes", "total_bytes", "jump_target_count", "function_count" }`. `ranges` paginates non-zero CDL flag runs: `{ "ranges": [{ "start", "length", "flags" }] }`.

### `labels`
Params: `{ "action": "set"|"clear"|"lookup", "address"?, "domain"?, "label"?, "comment"? }`. Native debugger labels, distinct from MCP symbol files.

### `events`
Debugger event viewer. Params: `{ "action": "snapshot"|"list"|"get", "limit"?, "offset"?, "preview"?, "scanline"?, "cycle"? }`.

- `snapshot` calls `TakeEventSnapshot` for the main CPU and returns `{ "count", "status" }`. Event categories are made visible so `list` is not empty when the frame recorded PPU/CPU activity.
- `list` paginates the last snapshot. Default rows are compact `{ "type", "scanline", "cycle", "addr"? }`. `type` is `register`, `nmi`, `irq`, `breakpoint`, `bg_color`, `sprite_zero`, `dmc_dma`, or `dma`.
- `get` requires `scanline` and `cycle` as event-viewer coordinates (same as Mesen `GetEventViewerEvent`) and returns `{ "found", "event"? }`.
- `preview: true` attaches `png_base64`, `preview_width`, and `preview_height` for the event bitmap. Omit `preview` for the default compact payload.

`list` and `get` take a snapshot first when none exists.

### `ppu_view`
PPU debugger dumps. Params: `{ "kind": "tiles"|"tilemap"|"sprites"|"palette", "preview"?, "layer"?, "start"?, "columns"?, "rows"?, "format"?, "palette"?, "limit"?, "offset"? }`.

Default payloads are structured metadata, not images:

- `tiles`: `{ "kind", "width", "height", "columns", "rows", "format", "domain", "start", "palette" }`
- `tilemap`: `{ "kind", "layer", "width", "height", "bpp", "tile_width", "tile_height", "scroll_x", "scroll_y", "tilemap_address", "tileset_address", "row_count", "column_count" }`
- `sprites`: paginated compact rows `{ "index", "x", "y", "width", "height", "tile", "palette", "visible" }` plus `{ "total", "visible_count" }`
- `palette`: `{ "kind", "color_count", "cgram_size", "cgram", "domain"? }` where `cgram` is base64. SNES dumps the 512-byte CGRAM.

`preview: true` attaches `png_base64` plus preview size. Palette writes are not part of this method.

### `assemble`
Assemble CPU text at `address`. Params: `{ "code", "address", "write"?, "domain"?, "cpu"? }`. Uses `AssembleCode`. Result: `{ "ok", "address", "bytes", "length", "errors", "written" }`. `bytes` is an array of unsigned bytes. `errors` is a list of `{ "line", "message" }` and is empty on success. `write: true` writes the bytes to `domain` (default: console CPU bus / work mapping) and includes `status`. Invalid assembly does not write.

### `cheats`
Params: `{ "action": "list"|"set"|"clear"|"convert", "cheats"?, "type"?, "code"? }`.

- `list` returns the last applied cheat list.
- `set` replaces the active list via `SetCheats`. Each item is `{ "type"?, "code" }` or a code string. SNES default type is `snes_pro_action_replay` (`XXXXXXXX`); `snes_game_genie` is `XXXX-XXXX`. Returns `{ "count", "status" }`.
- `clear` calls `ClearCheats` and returns `{ "count": 0, "status" }`.
- `convert` calls `GetConvertedCheat` and returns `{ "ok", "address", "value", "domain"?, "ram"? }`.

Cheat type names: `nes_game_genie`, `nes_pro_action_rocky`, `nes_custom`, `gb_game_genie`, `gb_game_shark`, `snes_game_genie`, `snes_pro_action_replay`, `pce_raw`, `pce_address`, `sms_pro_action_replay`, `sms_game_genie`.

### `profiler`
Params: `{ "action": "get"|"reset", "limit"?, "offset"? }`. `reset` calls `ResetProfiler`. `get` returns `GetProfilerCpuUsage` plus paginated rows `{ "address", "name"?, "call_count", "cycle_count" }`. `cycle_count` is inclusive cycles. Dummy reset/halt rows are omitted.

### `shutdown`
Result: `{ "bye": true }`. The host then stops the emulator and exits.

## Memory domain names

Canonical names are camelCase Mesen `MemoryType` values. `get_info.domains` advertises every type with nonzero size for the loaded console, not only the SNES set.

Examples for SNES: `snesMemory`, `snesWorkRam`, `snesSaveRam`, `snesVideoRam`, `snesSpriteRam`, `snesCgRam`, `snesPrgRom`, plus coprocessor domains when present.

`address` is a domain-relative offset. For `snesWorkRam`, address `0x10` is WRAM `$7E0010`. Names are case-insensitive. Unknown names return `invalid_domain`.

Default domain when omitted by a client: SNES `snesWorkRam`, NES `nesInternalRam`, Game Boy `gbWorkRam`, GBA `gbaIntWorkRam`, PCE `pceWorkRam`, SMS `smsWorkRam`, WS `wsWorkRam`.

## Input

`port` is 0-based. Button names are lowercase: SNES `a b x y l r up down left right select start`. `get_info.buttons` is authoritative.

## Deterministic profile

Applied in code on startup and `load_rom`:

- Run-ahead disabled
- SNES `DisableFrameSkipping` enabled
- Maximum speed enabled
- WRAM power-on state zeroed
- Console/debugger mode enabled
- SNES debugger enabled and unidentified data disassembled
- Rewind buffer pinned to 64 MB
- No audio, video window, or input managers

## Native exports used by this host

Existing v1 exports remain. v2 adds: `AutomationGetTiming`, `AutomationGetVisibleSize`, `AutomationStep`, `AutomationGetRewindInfo`, `AutomationRewind`, `AutomationEval`, `AutomationGetCallstack`, `AutomationGetCpuState`, `AutomationSetCpuState`, `AutomationGetPpuState`, `AutomationSetPpuState`, `AutomationSetTrace`, `AutomationGetTrace`, `AutomationClearTrace`, `AutomationFreeze`, `AutomationGetFrozen`, `AutomationGetAccessCounts`, `AutomationResetAccessCounts`, `AutomationGetCdlStats`, `AutomationGetCdlData`, `AutomationSetLabel`, `AutomationClearLabels`, `AutomationGetLabel`, `AutomationTakeEventSnapshot`, `AutomationGetDebugEvents`, `AutomationGetEventViewerEvent`, `AutomationGetEventPreview`, `AutomationGetPpuView`, `AutomationAssemble`, `AutomationSetCheats`, `AutomationClearCheats`, `AutomationConvertCheat`, `AutomationGetProfiler`, `AutomationResetProfiler`, `AutomationGetProfilerCpuUsage`.

Existing DebugApi/EmuApi exports wrapped by those helpers include `Step`, `EvaluateExpression`, `GetCallstack`, `GetCpuState`/`SetCpuState`, `GetPpuState`/`SetPpuState`, `SetTraceOptions`, `GetExecutionTrace`, `ClearExecutionTrace`, `UpdateFrozenAddresses`, `GetFrozenState`, `GetMemoryAccessCounts`, `ResetMemoryAccessCounts`, `GetCdlStatistics`, `GetCdlData`, `SetLabel`, `ClearLabels`, `TakeEventSnapshot`, `GetDebugEvents`, `GetEventViewerEvent`, `GetEventViewerOutput`, `GetTileView`, `GetTilemap`, `GetSpriteList`, `GetPaletteInfo`, `AssembleCode`, `SetCheats`, `ClearCheats`, `GetConvertedCheat`, `GetProfilerData`, `ResetProfiler`, `GetProfilerCpuUsage`. Timing comes from `GetTimingInfo` / `Emulator::GetMasterClock`. Automation wrappers exist where native structs or BaseState buffers are awkward across P/Invoke.
