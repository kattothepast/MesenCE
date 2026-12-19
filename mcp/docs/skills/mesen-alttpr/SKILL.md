---
name: mesen-alttpr
description: Use when testing, verifying, or debugging A Link to the Past / ALTTPR (or SNES/NES) ROM edits through the mcp-mesen MCP server. Keeps context usage low via layouts, mesen_inspect/mesen_run, memory snapshot diffs, and symbols.
---

# Debugging ALTTPR with `mcp-mesen`

## 1. First action & launch setup

- **Prefer existing tests first:** Before driving Mesen interactively, run the repository's existing pytest/test harness if one covers the check. For scripted runs, reuse `SeedSession` rather than writing ad-hoc `urllib` scripts. Reserve interactive MCP sessions for new repros the suite does not cover.
- **Health-check before launching:** Check `GET http://127.0.0.1:8767/health` first. From the MesenCE repo root, start `npm --prefix mcp run start:http` only if it is down.
- Launch headless with `mesen_launch(action="start", rom=..., mute=True, reuse=True, wait_ready=True)`. `visible: true` is unsupported (AutomationHost is headless). Persistent HTTP mode keeps the host open across calls.
  - To switch ROMs without relaunching, call `mesen_load_rom`.
- **Stop cleanly:** Call `mesen_launch` with `action: "stop"` only when you actually want to close the host; leave it running between sequential checks.
- After load, prefer `mesen_inspect` / `mesen_run` over looping primitive tools.

## 2. Keep turns, latency, and token usage low

1. **Read named groups, not raw RAM dumps:** Call `mesen_layout` (`action: "list"`) once if needed, then `mesen_inspect` with `observe: { layout: "alttpr", group }` (or `mesen_layout` `observe`) on a single group of `alttpr` (`core`, `link`, `vitals`, `items`, `equipment`, `progress`). Layout file: `mcp/layouts/alttpr.json`. Domains use `snesWorkRam`. Only set `screenshot: true` when visual verification helps. Pass `raw: true` when you don't need enum/bitfield formatting.
2. **Write via layouts:** Use `mesen_layout` (`action: "write"`, e.g. set `rupees` and `rupees_target`, grant `hookshot`, top off `hp`/`magic`) instead of computing raw WRAM offsets. For raw bytes use `mesen_read` / `mesen_write`.
3. **Batch stepping with `mesen_run`:** Never loop `mesen_press_buttons` + `mesen_frame_advance(1)`. Use `mesen_run` with `hold_buttons`, `frames`, `wait_for`, `max_frames`, or a breakpoint stop; it returns the inspect bundle plus `stop_reason`. `hold_buttons` / `frames` apply only during that call and are released when it ends. Nested `wait_for.hold_buttons` and `wait_for.port` override top-level defaults. If both `wait_for` and `max_frames` are set, the wait uses `wait_for.max_frames` and treats top-level `max_frames` as the fallback. Prefer one of `frames`, `wait_for`, or `max_frames` for a given call. Put `screenshot: true` only when needed.
4. **Hunt unknown addresses with snapshots:** Instead of calling `mesen_read` repeatedly, call `mesen_memory_snapshot` (`save`) → trigger the behavior → `mesen_memory_snapshot` (`diff` with `mode: "changed" | "increased" | "decreased"` and a tight `limit`). Delete snapshots when done.
5. **Filter registers & breakpoints:** Pass `names` to `mesen_get_registers` (or `registers: ["PC", "A"]` on inspect/run) once you know the core's names. On hot addresses, pass `value`, `mask`, and `op` to `mesen_breakpoint` so non-matching hits are dropped.

## 3. Domains, input, PPU, symbols & breakpoints

- Memory domains are Mesen names: `snesWorkRam`, `snesVideoRam`, `snesCgRam`, `snesMemory`. `snesWorkRam` offsets are 0-based (`0x0000` = `$7E:0000`). CPU bus breakpoints use `scope: "snesMemory"`.
- Input uses 0-based `port` and lowercase buttons from `mesen_get_info.buttons` (`a b x y l r up down left right select start`). `mesen_press_buttons` is a one-frame poke. Host `set_input` remains sticky; workflow tools release only the ports they touched.
- `mesen_ppu_view` kinds: `tiles` | `tilemap` | `sprites` | `palette`. Default is structured metadata; `preview: true` attaches a PNG.
- `mesen_state` actions: `save` | `load` | `list` | `delete` (named slots, optional file `path`).
- If your build outputs a `.sym` file, load it once with `mesen_symbols` (`action: "load"`, `path`) or pass `MESEN_SYMBOLS`. Then pass `symbol` instead of `address` to `mesen_disassemble` and `mesen_breakpoint`, and use `lookup` / `list` / `clear`. Native debugger labels: `label_set` | `label_clear` | `label_lookup`.
- `mesen_breakpoint` actions: `add` | `remove` | `list` | `hits`. Hits include `master_clock` (plus `cycle` / `scanline`). `pause_mode: "exact"` pauses at the hit; `"frame_end"` pauses at the end of the frame.

## 4. Safe edit verification loop

1. `mesen_state` (`action: "save"`) before risky writes or repro steps.
2. `mesen_inspect` (`observe` `alttpr` `core`, and `link`/`vitals` if relevant).
3. Apply inputs via `mesen_run` (`frames` or `wait_for`), or mutate state via `mesen_layout` `write`.
4. Verify with `mesen_inspect` (add `screenshot: true` for visual checks), `mesen_ppu_view`, or `mesen_breakpoint` (`action: "hits"`).
5. `mesen_state` (`action: "load"`) to roll back cleanly.

## 5. Layer boundary

- **`mcp/` stays generic:** Layouts observe and write state (`mesen_layout` / inspect `observe`); they do not teleport or register game-specific warp tools.
- **Seed warps & setup:** Seed warp and game-state setup helpers live in the sibling `alttpr-baserom` repo (`tests/helpers/nav.py`).
- **`lttphack` is reference only:** The practice hack in a sibling `lttphack` checkout is an ASM reference only — do not vendor it into `mcp/` or patch it onto randomizer seeds.
