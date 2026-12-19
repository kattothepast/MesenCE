using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;
using Mesen.AutomationHost.Native;

namespace Mesen.AutomationHost
{
	internal sealed class ProtocolServer
	{
		private readonly EmulatorSession _session;
		private readonly Stream _stdin;
		private readonly Stream _stdout;
		private readonly JsonSerializerOptions _jsonOptions = new() {
			PropertyNamingPolicy = null
		};

		public ProtocolServer(EmulatorSession session, Stream stdin, Stream stdout)
		{
			_session = session;
			_stdin = stdin;
			_stdout = stdout;
		}

		public int Run()
		{
			using StreamReader reader = new(_stdin, new UTF8Encoding(false), false, 1024, true);
			while(true) {
				string? line = reader.ReadLine();
				if(line == null) {
					return 0;
				}
				if(string.IsNullOrWhiteSpace(line)) {
					continue;
				}

				bool shutdown = HandleLine(line);
				if(shutdown) {
					return 0;
				}
			}
		}

		private bool HandleLine(string line)
		{
			object? id = null;
			try {
				using JsonDocument doc = JsonDocument.Parse(line);
				JsonElement root = doc.RootElement;
				if(root.ValueKind != JsonValueKind.Object) {
					WriteError(null, "invalid_request", "Request must be a JSON object", "Send {id, method, params}.");
					return false;
				}

				if(root.TryGetProperty("id", out JsonElement idElement)) {
					id = ReadId(idElement);
				}

				if(!root.TryGetProperty("method", out JsonElement methodElement) || methodElement.ValueKind != JsonValueKind.String) {
					WriteError(id, "invalid_request", "Missing method", "Include a method string.");
					return false;
				}

				string method = methodElement.GetString() ?? "";
				JsonElement paramsElement = root.TryGetProperty("params", out JsonElement p) ? p : default;
				Dictionary<string, object?> result = Dispatch(method, paramsElement);
				WriteOk(id, result);
				return string.Equals(method, "shutdown", StringComparison.Ordinal);
			} catch(HostException ex) {
				WriteError(id, ex.Code, ex.Message, ex.Hint);
				return false;
			} catch(JsonException ex) {
				WriteError(id, "invalid_json", ex.Message, "Send one JSON object per line.");
				return false;
			} catch(FormatException ex) {
				WriteError(id, "invalid_params", ex.Message, "Check required parameters for this method.");
				return false;
			} catch(Exception ex) {
				Console.Error.WriteLine("[AutomationHost] " + ex);
				WriteError(id, "internal_error", ex.Message, "See AutomationHost stderr logs.");
				return false;
			}
		}

		private Dictionary<string, object?> Dispatch(string method, JsonElement p)
		{
			switch(method) {
				case "ping":
					return new Dictionary<string, object?> { ["pong"] = true, ["protocol_version"] = 2 };
				case "get_info":
					return _session.GetInfo();
				case "load_rom":
					return _session.LoadRom(RequireString(p, "path"));
				case "close_rom":
					return _session.CloseRom();
				case "pause":
					return _session.Pause();
				case "unpause":
					return _session.Unpause();
				case "frame_advance":
					return _session.FrameAdvance(GetUInt(p, "count", 1), GetUInt(p, "timeout_ms", 30000));
				case "reset":
					return _session.Reset();
				case "read_range":
					return _session.ReadRange(RequireString(p, "domain"), GetUInt(p, "address", 0), GetUInt(p, "length", 1));
				case "write_range":
					return _session.WriteRange(RequireString(p, "domain"), GetUInt(p, "address", 0), Convert.FromBase64String(RequireString(p, "data")));
				case "screenshot":
					return _session.Screenshot();
				case "frame_hash":
					return _session.FrameHash();
				case "save_state":
					return _session.SaveState(GetOptionalUInt(p, "slot"), GetOptionalString(p, "path"));
				case "load_state":
					return _session.LoadState(GetOptionalUInt(p, "slot"), GetOptionalString(p, "path"), GetOptionalString(p, "data"));
				case "mem_state":
					return _session.MemState(RequireString(p, "op"), GetOptionalString(p, "data"));
				case "state":
					return _session.NamedState(RequireString(p, "action"), GetOptionalString(p, "name"), GetOptionalString(p, "path"), GetOptionalUInt(p, "slot"), GetBool(p, "all"));
				case "set_input":
					return _session.SetInput(GetUInt(p, "port", 0), ReadButtons(p), GetBool(p, "once"));
				case "get_registers":
					return _session.GetRegisters(ReadStringArray(p, "names"));
				case "set_register":
					return _session.SetRegister(RequireString(p, "name"), GetUInt(p, "value", 0));
				case "disassemble":
					return _session.Disassemble(GetUInt(p, "address", 0), GetUInt(p, "count", 16));
				case "add_breakpoint":
					return _session.AddBreakpoint(
						ParseBreakpointType(RequireString(p, "type")),
						GetUInt(p, "address", 0),
						GetOptionalString(p, "name"),
						GetBoolDefault(p, "pause_on_hit", true),
						string.Equals(GetOptionalString(p, "pause_mode"), "exact", StringComparison.OrdinalIgnoreCase),
						GetBool(p, "once"),
						GetBoolDefault(p, "capture_registers", true),
						GetBool(p, "capture_disasm"),
						GetOptionalInt(p, "value"),
						GetOptionalUInt(p, "mask"),
						GetOptionalString(p, "op"));
				case "remove_breakpoint":
					return _session.RemoveBreakpoint(GetOptionalString(p, "id"), GetBool(p, "all"));
				case "list_breakpoints":
					return _session.ListBreakpoints();
				case "get_breakpoint_hits":
					return _session.GetBreakpointHits(GetUInt(p, "limit", 50), GetBoolDefault(p, "clear", true));
				case "layers_get":
					return _session.LayersGet();
				case "layers_set":
					return _session.LayersSet(ReadBoolMap(p, "layers"));
				case "get_speed":
					return _session.GetSpeed();
				case "set_speed":
					return _session.SetSpeed(GetOptionalUInt(p, "percent"), GetOptionalUInt(p, "frameskip"), GetOptionalBool(p, "unthrottled"));
				case "movie_status":
					return _session.MovieStatus();
				case "movie_play":
					return _session.MoviePlay(RequireString(p, "path"));
				case "movie_stop":
					return _session.MovieStop(GetBool(p, "save_changes"));
				case "movie_save":
					return _session.MovieSave(GetOptionalString(p, "filename") ?? GetOptionalString(p, "path"));
				case "movie_record":
					return _session.MovieRecord(RequireString(p, "path"));
				case "step": {
					string stepType = GetOptionalString(p, "type") ?? "instruction";
					bool back = stepType.StartsWith("back_", StringComparison.OrdinalIgnoreCase) || string.Equals(stepType, "step_back", StringComparison.OrdinalIgnoreCase);
					return _session.Step(stepType, GetUInt(p, "count", 1), GetUInt(p, "timeout_ms", back ? 15000u : 5000u));
				}
				case "rewind":
					return _session.Rewind(GetUInt(p, "frames", 1), GetUInt(p, "timeout_ms", 20000));
				case "eval":
					return _session.Eval(RequireString(p, "expression"));
				case "callstack":
					return _session.Callstack();
				case "get_cpu_state":
					return _session.GetCpuState();
				case "set_cpu_state":
					return _session.SetCpuState(ReadUIntMap(p, "state"));
				case "get_ppu_state":
					return _session.GetPpuState();
				case "set_ppu_state":
					return _session.SetPpuState(GetOptionalUInt(p, "bg_mode"), GetOptionalBool(p, "forced_blank"), GetOptionalUInt(p, "brightness"));
				case "trace":
					return _session.Trace(RequireString(p, "action"), GetUInt(p, "limit", 50), GetUInt(p, "offset", 0));
				case "freeze":
					return _session.Freeze(RequireString(p, "action"), GetUInt(p, "address", 0), GetUInt(p, "length", 1));
				case "access_counts":
					return _session.AccessCounts(RequireString(p, "action"), GetOptionalString(p, "domain"), GetUInt(p, "address", 0), GetUInt(p, "length", 16), GetUInt(p, "limit", 50), GetUInt(p, "offset", 0));
				case "cdl":
					return _session.Cdl(RequireString(p, "action"), GetOptionalString(p, "domain"), GetUInt(p, "offset", 0), GetUInt(p, "length", 256), GetUInt(p, "limit", 50));
				case "labels":
					return _session.Labels(RequireString(p, "action"), GetUInt(p, "address", 0), GetOptionalString(p, "domain"), GetOptionalString(p, "label"), GetOptionalString(p, "comment"));
				case "events":
					return _session.Events(RequireString(p, "action"), GetUInt(p, "limit", 50), GetUInt(p, "offset", 0), GetBool(p, "preview"), GetOptionalUInt(p, "scanline"), GetOptionalUInt(p, "cycle"));
				case "ppu_view":
					return _session.PpuView(
						RequireString(p, "kind"),
						GetBool(p, "preview"),
						GetUInt(p, "layer", 0),
						GetUInt(p, "start", 0),
						GetUInt(p, "columns", 16),
						GetUInt(p, "rows", 16),
						GetOptionalUInt(p, "format"),
						GetUInt(p, "palette", 0),
						GetUInt(p, "limit", 50),
						GetUInt(p, "offset", 0));
				case "assemble":
					return _session.Assemble(RequireString(p, "code"), GetUInt(p, "address", 0), GetBool(p, "write"), GetOptionalString(p, "domain"));
				case "cheats":
					return _session.Cheats(RequireString(p, "action"), ReadCheats(p), GetOptionalString(p, "type"), GetOptionalString(p, "code"));
				case "profiler":
					return _session.Profiler(RequireString(p, "action"), GetUInt(p, "limit", 50), GetUInt(p, "offset", 0));
				case "shutdown":
					return new Dictionary<string, object?> { ["bye"] = true };
				default:
					throw new HostException("unknown_method", "Unknown method: " + method);
			}
		}

		private static DebugControllerState ReadButtons(JsonElement p)
		{
			DebugControllerState state = new();
			JsonElement buttons = p;
			if(p.ValueKind == JsonValueKind.Object && p.TryGetProperty("buttons", out JsonElement nested) && nested.ValueKind == JsonValueKind.Object) {
				buttons = nested;
			}

			state.A = GetBool(buttons, "a");
			state.B = GetBool(buttons, "b");
			state.X = GetBool(buttons, "x");
			state.Y = GetBool(buttons, "y");
			state.L = GetBool(buttons, "l");
			state.R = GetBool(buttons, "r");
			state.U = GetBool(buttons, "u");
			state.D = GetBool(buttons, "d");
			state.Up = GetBool(buttons, "up");
			state.Down = GetBool(buttons, "down");
			state.Left = GetBool(buttons, "left");
			state.Right = GetBool(buttons, "right");
			state.Select = GetBool(buttons, "select");
			state.Start = GetBool(buttons, "start");
			return state;
		}

		private void WriteOk(object? id, Dictionary<string, object?> result)
		{
			Dictionary<string, object?> payload = new() {
				["id"] = id,
				["ok"] = true,
				["result"] = result
			};
			WriteLine(payload);
		}

		private void WriteError(object? id, string code, string message, string hint)
		{
			Dictionary<string, object?> payload = new() {
				["id"] = id,
				["ok"] = false,
				["error"] = new Dictionary<string, object?> {
					["code"] = code,
					["message"] = message,
					["hint"] = hint
				}
			};
			WriteLine(payload);
		}

		private void WriteLine(object payload)
		{
			string json = JsonSerializer.Serialize(payload, _jsonOptions);
			byte[] bytes = Encoding.UTF8.GetBytes(json + "\n");
			_stdout.Write(bytes, 0, bytes.Length);
			_stdout.Flush();
		}

		private static object? ReadId(JsonElement id)
		{
			return id.ValueKind switch {
				JsonValueKind.Number when id.TryGetInt64(out long n) => n,
				JsonValueKind.String => id.GetString(),
				JsonValueKind.Null => null,
				_ => id.GetRawText()
			};
		}

		private static string RequireString(JsonElement p, string name)
		{
			string? value = GetOptionalString(p, name);
			if(string.IsNullOrWhiteSpace(value)) {
				throw new HostException("invalid_params", "Missing params." + name);
			}
			return value;
		}

		private static string? GetOptionalString(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind == JsonValueKind.Null) {
				return null;
			}
			return value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText();
		}

		private static uint GetUInt(JsonElement p, string name, uint fallback)
		{
			return GetOptionalUInt(p, name) ?? fallback;
		}

		private static uint? GetOptionalUInt(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind == JsonValueKind.Null) {
				return null;
			}
			if(value.ValueKind == JsonValueKind.Number && value.TryGetUInt32(out uint n)) {
				return n;
			}
			if(value.ValueKind == JsonValueKind.String && uint.TryParse(value.GetString(), out n)) {
				return n;
			}
			throw new HostException("invalid_params", "params." + name + " must be an unsigned integer");
		}

		private static bool GetBool(JsonElement p, string name)
		{
			return GetBoolDefault(p, name, false);
		}

		private static bool GetBoolDefault(JsonElement p, string name, bool fallback)
		{
			bool? value = GetOptionalBool(p, name);
			return value ?? fallback;
		}

		private static bool? GetOptionalBool(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind == JsonValueKind.Null) {
				return null;
			}
			if(value.ValueKind == JsonValueKind.True) return true;
			if(value.ValueKind == JsonValueKind.False) return false;
			if(value.ValueKind == JsonValueKind.String && bool.TryParse(value.GetString(), out bool b)) return b;
			return null;
		}

		private static int? GetOptionalInt(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind == JsonValueKind.Null) {
				return null;
			}
			if(value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int n)) {
				return n;
			}
			if(value.ValueKind == JsonValueKind.String && int.TryParse(value.GetString(), out n)) {
				return n;
			}
			throw new HostException("invalid_params", "params." + name + " must be an integer");
		}

		private static uint ParseBreakpointType(string type)
		{
			if(string.Equals(type, "read", StringComparison.OrdinalIgnoreCase)) return 1;
			if(string.Equals(type, "write", StringComparison.OrdinalIgnoreCase)) return 2;
			if(string.Equals(type, "exec", StringComparison.OrdinalIgnoreCase) || string.Equals(type, "execute", StringComparison.OrdinalIgnoreCase)) return 0;
			throw new HostException("invalid_params", "breakpoint type must be exec, read, or write");
		}

		private static string[]? ReadStringArray(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind != JsonValueKind.Array) {
				return null;
			}
			List<string> items = new();
			foreach(JsonElement item in value.EnumerateArray()) {
				if(item.ValueKind == JsonValueKind.String && item.GetString() is string s) {
					items.Add(s);
				}
			}
			return items.ToArray();
		}

		private static Dictionary<string, uint> ReadUIntMap(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind != JsonValueKind.Object) {
				throw new HostException("invalid_params", "Missing params." + name);
			}
			Dictionary<string, uint> map = new(StringComparer.OrdinalIgnoreCase);
			foreach(JsonProperty prop in value.EnumerateObject()) {
				if(prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetUInt32(out uint n)) {
					map[prop.Name] = n;
				} else if(prop.Value.ValueKind == JsonValueKind.True) {
					map[prop.Name] = 1;
				} else if(prop.Value.ValueKind == JsonValueKind.False) {
					map[prop.Name] = 0;
				}
			}
			return map;
		}

		private static List<Dictionary<string, string>> ReadCheats(JsonElement p)
		{
			List<Dictionary<string, string>> cheats = new();
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty("cheats", out JsonElement value) || value.ValueKind != JsonValueKind.Array) {
				return cheats;
			}
			foreach(JsonElement item in value.EnumerateArray()) {
				Dictionary<string, string> cheat = new(StringComparer.OrdinalIgnoreCase);
				if(item.ValueKind == JsonValueKind.String) {
					cheat["code"] = item.GetString() ?? "";
				} else if(item.ValueKind == JsonValueKind.Object) {
					if(item.TryGetProperty("code", out JsonElement code) && code.ValueKind == JsonValueKind.String) {
						cheat["code"] = code.GetString() ?? "";
					}
					if(item.TryGetProperty("type", out JsonElement type) && type.ValueKind == JsonValueKind.String) {
						cheat["type"] = type.GetString() ?? "";
					}
				}
				if(cheat.ContainsKey("code") && !string.IsNullOrWhiteSpace(cheat["code"])) {
					cheats.Add(cheat);
				}
			}
			return cheats;
		}

		private static Dictionary<string, bool> ReadBoolMap(JsonElement p, string name)
		{
			if(p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out JsonElement value) || value.ValueKind != JsonValueKind.Object) {
				throw new HostException("invalid_params", "Missing params." + name);
			}
			Dictionary<string, bool> map = new(StringComparer.OrdinalIgnoreCase);
			foreach(JsonProperty prop in value.EnumerateObject()) {
				map[prop.Name] = prop.Value.ValueKind == JsonValueKind.True;
			}
			return map;
		}
	}
}
