using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Mesen.AutomationHost.Native;

namespace Mesen.AutomationHost
{
	internal sealed class HostException : Exception
	{
		public string Code { get; }
		public string Hint { get; }

		public HostException(string code, string message, string? hint = null) : base(message)
		{
			Code = code;
			Hint = hint ?? DefaultHint(code);
		}

		private static string DefaultHint(string code)
		{
			return code switch {
				"no_rom" => "Call load_rom with a ROM path first.",
				"rom_not_found" => "Check the ROM path and try load_rom again.",
				"invalid_domain" => "Call get_info or list domains from get_info.domains.",
				"out_of_range" => "Use an address inside the domain size from get_info.",
				"invalid_params" => "Check required parameters for this method.",
				"unsupported" => "Call get_info.capabilities for features available on this console.",
				"unknown_method" => "See AutomationHost/PROTOCOL.md for supported methods.",
				"invalid_state" => "Load a savestate created from the currently loaded ROM.",
				"timeout" => "Retry with a larger timeout_ms or pause first.",
				"no_history" => "Advance frames first so rewind history exists, or request fewer frames.",
				"not_paused" => "Pause the emulator before rewind.",
				"movie_active" => "Stop movie playback or recording before rewind.",
				_ => "See AutomationHost/PROTOCOL.md."
			};
		}
	}

	internal sealed class EmulatorSession
	{
		private readonly HostBootstrap _bootstrap;
		private int _bpSeq = 1;
		private string? _moviePath;
		private string? _recordPath;
		private string _stopReason = "none";
		private string? _stopBreakpointId;
		private readonly Dictionary<string, string> _namedStates = new(StringComparer.OrdinalIgnoreCase);
		private int _stateSeq = 1;
		private readonly List<Dictionary<string, object?>> _cheats = new();

		public EmulatorSession(HostBootstrap bootstrap)
		{
			_bootstrap = bootstrap;
		}

		public Dictionary<string, object?> GetInfo()
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			NativeApi.AutomationGetTiming(out ulong masterClock, out uint masterClockRate, out uint timingFrame);
			string console = ConsoleName(status.ConsoleType);
			List<string> domains = status.Running != 0 ? MemoryDomains.AvailableNames() : new List<string>();
			Dictionary<string, object?> info = new() {
				["protocol_version"] = 2,
				["api_version"] = status.ApiVersion,
				["home"] = _bootstrap.HomeFolder,
				["running"] = status.Running != 0,
				["paused"] = status.Paused != 0,
				["debugger"] = status.DebuggerActive != 0,
				["frame_count"] = status.FrameCount != 0 ? status.FrameCount : timingFrame,
				["master_clock"] = masterClock,
				["master_clock_rate"] = masterClockRate,
				["console"] = console,
				["rom_path"] = DecodeCString(status.RomPath),
				["rom_name"] = DecodeCString(status.RomName),
				["rom"] = DecodeCString(status.RomName),
				["frame"] = status.FrameCount,
				["screen_width"] = status.ScreenWidth,
				["screen_height"] = status.ScreenHeight,
				["cpus"] = CpuNames(),
				["domains"] = domains,
				["default_domain"] = MemoryDomains.DefaultDomain(console),
				["buttons"] = ButtonsFor(console),
				["capabilities"] = Capabilities(console, status.DebuggerActive != 0, status.Running != 0),
				["rewind"] = RewindInfo(status.Running != 0),
				["status"] = BuildStatus()
			};
			return info;
		}

		public Dictionary<string, object?> BuildStatus()
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			NativeApi.AutomationGetTiming(out ulong masterClock, out uint _, out uint _);
			return new Dictionary<string, object?> {
				["console"] = ConsoleName(status.ConsoleType),
				["rom"] = DecodeCString(status.RomName),
				["frame"] = status.FrameCount,
				["paused"] = status.Paused != 0,
				["master_clock"] = masterClock,
				["stop"] = new Dictionary<string, object?> {
					["reason"] = _stopReason,
					["breakpoint_id"] = _stopBreakpointId
				}
			};
		}

		private Dictionary<string, object?> WithStatus(Dictionary<string, object?> result, string reason, string? breakpointId = null)
		{
			_stopReason = reason;
			_stopBreakpointId = breakpointId;
			result["status"] = BuildStatus();
			return result;
		}

		public Dictionary<string, object?> LoadRom(string path)
		{
			if(string.IsNullOrWhiteSpace(path) || !File.Exists(path)) {
				throw new HostException("rom_not_found", "ROM file was not found: " + path);
			}

			NativeApi.AutomationApplyTestSettings();
			NativeApi.SetEmulationFlag(EmulationFlags.MaximumSpeed, true);
			if(!NativeApi.LoadRom(Path.GetFullPath(path), null)) {
				throw new HostException("load_failed", "Failed to load ROM: " + path);
			}

			NativeApi.InitializeDebugger();
			NativeApi.AutomationInvalidateCapture();
			NativeApi.AutomationPause();
			_namedStates.Clear();
			_cheats.Clear();
			return WithStatus(GetInfo(), "load_rom");
		}

		public Dictionary<string, object?> CloseRom()
		{
			if(NativeApi.IsRunning()) {
				NativeApi.Stop();
			}
			NativeApi.AutomationInvalidateCapture();
			_namedStates.Clear();
			_cheats.Clear();
			return WithStatus(GetInfo(), "close_rom");
		}

		public Dictionary<string, object?> Pause()
		{
			RequireRom();
			NativeApi.AutomationPause();
			return WithStatus(GetInfo(), "pause");
		}

		public Dictionary<string, object?> Unpause()
		{
			RequireRom();
			NativeApi.AutomationUnpause();
			return WithStatus(GetInfo(), "unpause");
		}

		public Dictionary<string, object?> FrameAdvance(uint count, uint timeoutMs)
		{
			RequireRom();
			if(count > 100000) {
				throw new HostException("invalid_params", "count is too large");
			}

			AutomationFrameAdvanceResult result = NativeApi.AutomationFrameAdvance(count, timeoutMs);
			if(result.TimedOut != 0) {
				throw new HostException("timeout", "frame_advance timed out before the requested frames completed");
			}

			string reason = result.DebuggerBreak != 0 ? "breakpoint" : "frame_advance";
			return WithStatus(new Dictionary<string, object?> {
				["frames_advanced"] = result.FramesAdvanced,
				["frame_count"] = result.FrameCount,
				["paused"] = result.Paused != 0,
				["debugger_break"] = result.DebuggerBreak != 0
			}, reason);
		}

		public Dictionary<string, object?> Reset()
		{
			RequireRom();
			NativeApi.AutomationReset();
			return WithStatus(GetInfo(), "reset");
		}

		public Dictionary<string, object?> ReadRange(string domain, uint address, uint length)
		{
			RequireRom();
			if(!MemoryDomains.TryResolve(domain, out MemoryType type)) {
				throw new HostException("invalid_domain", "Unknown memory domain: " + domain);
			}
			if(length == 0 || length > 1024 * 1024) {
				throw new HostException("invalid_params", "length must be between 1 and 1048576");
			}

			uint size = NativeApi.GetMemorySize(type);
			if(address >= size || address + length - 1 >= size) {
				throw new HostException("out_of_range", "Read extends past the end of " + domain);
			}

			byte[] data = NativeApi.GetMemoryValues(type, address, address + length - 1);
			return new Dictionary<string, object?> {
				["domain"] = domain,
				["address"] = address,
				["length"] = length,
				["data"] = Convert.ToBase64String(data)
			};
		}

		public Dictionary<string, object?> WriteRange(string domain, uint address, byte[] data)
		{
			RequireRom();
			if(!MemoryDomains.TryResolve(domain, out MemoryType type)) {
				throw new HostException("invalid_domain", "Unknown memory domain: " + domain);
			}
			if(data.Length == 0 || data.Length > 1024 * 1024) {
				throw new HostException("invalid_params", "data length must be between 1 and 1048576");
			}

			uint size = NativeApi.GetMemorySize(type);
			if(address >= size || address + (uint)data.Length - 1 >= size) {
				throw new HostException("out_of_range", "Write extends past the end of " + domain);
			}

			NativeApi.SetMemoryValues(type, address, data, data.Length);
			return WithStatus(new Dictionary<string, object?> {
				["domain"] = MemoryDomains.CanonicalName(type),
				["address"] = address,
				["length"] = data.Length
			}, "none");
		}

		public Dictionary<string, object?> Screenshot()
		{
			RequireRom();
			if(!NativeApi.AutomationCaptureScreenshot(null, 0, out AutomationScreenshotInfo info) || info.Valid == 0 || info.PngSize == 0) {
				throw new HostException("no_frame", "No completed frame is available yet");
			}

			byte[] png = new byte[info.PngSize];
			if(!NativeApi.AutomationCaptureScreenshot(png, (uint)png.Length, out info)) {
				throw new HostException("screenshot_failed", "Failed to encode the completed frame as PNG");
			}

			string hash = NativeApi.GetFrameHash(out uint hashFrame);
			return new Dictionary<string, object?> {
				["frame_index"] = info.FrameIndex,
				["width"] = info.Width,
				["height"] = info.Height,
				["hash"] = hash,
				["hash_frame_index"] = hashFrame,
				["png_base64"] = Convert.ToBase64String(png)
			};
		}

		public Dictionary<string, object?> FrameHash()
		{
			RequireRom();
			string hash = NativeApi.GetFrameHash(out uint frameIndex);
			if(string.IsNullOrEmpty(hash)) {
				throw new HostException("no_frame", "No completed frame is available yet");
			}
			return new Dictionary<string, object?> {
				["frame_index"] = frameIndex,
				["hash"] = hash
			};
		}

		public Dictionary<string, object?> SaveState(uint? slot, string? path)
		{
			RequireRom();
			NativeApi.AutomationPause();
			if(!string.IsNullOrWhiteSpace(path)) {
				NativeApi.SaveStateFile(Path.GetFullPath(path));
				return new Dictionary<string, object?> { ["path"] = Path.GetFullPath(path) };
			}

			uint useSlot = slot ?? 1;
			NativeApi.SaveState(useSlot);
			return new Dictionary<string, object?> { ["slot"] = useSlot };
		}

		public Dictionary<string, object?> LoadState(uint? slot, string? path, string? blobBase64)
		{
			RequireRom();
			NativeApi.AutomationPause();

			bool loaded;
			if(!string.IsNullOrWhiteSpace(blobBase64)) {
				byte[] blob = Convert.FromBase64String(blobBase64);
				loaded = NativeApi.AutomationLoadStateBlob(blob, (uint)blob.Length);
			} else if(!string.IsNullOrWhiteSpace(path)) {
				loaded = NativeApi.AutomationLoadStateFile(Path.GetFullPath(path));
			} else {
				uint useSlot = slot ?? 1;
				string slotPath = GuessSlotPath(useSlot);
				loaded = File.Exists(slotPath) && NativeApi.AutomationLoadStateFile(slotPath);
			}

			if(!loaded) {
				throw new HostException("invalid_state", "Save state could not be loaded (missing, corrupt, or wrong ROM)");
			}

			NativeApi.AutomationPause();
			return WithStatus(GetInfo(), "load_state");
		}

		public Dictionary<string, object?> MemState(string op, string? data)
		{
			RequireRom();
			NativeApi.AutomationPause();
			if(string.Equals(op, "save", StringComparison.OrdinalIgnoreCase)) {
				uint size = NativeApi.AutomationSaveStateBlob(null, 0);
				if(size == 0) {
					throw new HostException("state_failed", "Failed to serialize save state");
				}
				byte[] blob = new byte[size];
				uint written = NativeApi.AutomationSaveStateBlob(blob, size);
				if(written != size) {
					throw new HostException("state_failed", "Save state size changed while serializing");
				}
				return new Dictionary<string, object?> {
					["op"] = "save",
					["data"] = Convert.ToBase64String(blob)
				};
			}

			if(string.Equals(op, "load", StringComparison.OrdinalIgnoreCase)) {
				if(string.IsNullOrWhiteSpace(data)) {
					throw new HostException("invalid_params", "mem_state load requires data");
				}
				byte[] blob = Convert.FromBase64String(data);
				if(!NativeApi.AutomationLoadStateBlob(blob, (uint)blob.Length)) {
					throw new HostException("invalid_state", "Save state could not be loaded (corrupt or wrong ROM)");
				}
				NativeApi.AutomationPause();
				return WithStatus(GetInfo(), "load_state");
			}

			throw new HostException("invalid_params", "mem_state op must be save or load");
		}

		public Dictionary<string, object?> NamedState(string action, string? name, string? path, uint? slot, bool all)
		{
			RequireRom();
			if(string.Equals(action, "list", StringComparison.OrdinalIgnoreCase)) {
				List<Dictionary<string, object?>> states = new();
				foreach(string key in _namedStates.Keys) {
					states.Add(new Dictionary<string, object?> { ["name"] = key });
				}
				return new Dictionary<string, object?> {
					["states"] = states,
					["total"] = states.Count,
					["has_more"] = false
				};
			}
			if(string.Equals(action, "delete", StringComparison.OrdinalIgnoreCase)) {
				List<string> deleted = new();
				if(all) {
					deleted.AddRange(_namedStates.Keys);
					_namedStates.Clear();
				} else if(!string.IsNullOrWhiteSpace(name) && _namedStates.Remove(name)) {
					deleted.Add(name);
				}
				return WithStatus(new Dictionary<string, object?> {
					["deleted"] = deleted,
					["remaining"] = _namedStates.Count
				}, "none");
			}
			if(string.Equals(action, "save", StringComparison.OrdinalIgnoreCase)) {
				if(!string.IsNullOrWhiteSpace(path) || slot != null) {
					Dictionary<string, object?> saved = SaveState(slot, path);
					saved["name"] = name;
					return WithStatus(saved, "none");
				}
				Dictionary<string, object?> blob = MemState("save", null);
				string useName = !string.IsNullOrWhiteSpace(name) ? name! : "state-" + _stateSeq++;
				if(!_namedStates.ContainsKey(useName) && _namedStates.Count >= 16) {
					throw new HostException("invalid_params", "At most 16 named state slots; delete one first.");
				}
				_namedStates[useName] = (string)blob["data"]!;
				return WithStatus(new Dictionary<string, object?> { ["name"] = useName, ["saved"] = true }, "none");
			}
			if(string.Equals(action, "load", StringComparison.OrdinalIgnoreCase)) {
				if(!string.IsNullOrWhiteSpace(path) || slot != null) {
					return LoadState(slot, path, null);
				}
				if(string.IsNullOrWhiteSpace(name) || !_namedStates.TryGetValue(name, out string? data)) {
					throw new HostException("invalid_state", "Unknown named state: " + name);
				}
				Dictionary<string, object?> loaded = MemState("load", data);
				loaded["name"] = name;
				return loaded;
			}
			throw new HostException("invalid_params", "state action must be save, load, list, or delete");
		}

		public Dictionary<string, object?> SetInput(uint port, DebugControllerState state, bool once)
		{
			RequireRom();
			if(port > 7) {
				throw new HostException("invalid_params", "port must be 0-7");
			}
			if(once) {
				NativeApi.AutomationSetInputOnce(port, state);
			} else {
				NativeApi.AutomationSetInput(port, state);
			}
			NativeApi.SetInputOverrides(port, state);
			return WithStatus(new Dictionary<string, object?> {
				["port"] = port,
				["once"] = once,
				["applied_on"] = once ? "next_frame_only" : "next_input_poll"
			}, "none");
		}

		public Dictionary<string, object?> GetRegisters(string[]? names)
		{
			RequireRom();
			if(!NativeApi.AutomationGetRegisters(out AutomationCpuRegisters regs) || regs.Valid == 0) {
				throw new HostException("unsupported", "CPU registers are only available for a running SNES debugger");
			}

			Dictionary<string, object?> all = new() {
				["A"] = regs.A,
				["X"] = regs.X,
				["Y"] = regs.Y,
				["SP"] = regs.SP,
				["S"] = regs.SP,
				["D"] = regs.D,
				["PC"] = regs.PC,
				["K"] = regs.K,
				["PB"] = regs.K,
				["DBR"] = regs.DBR,
				["DB"] = regs.DBR,
				["PS"] = regs.PS,
				["P"] = regs.PS,
				["E"] = regs.EmulationMode,
				["EmulationMode"] = regs.EmulationMode
			};

			Dictionary<string, object?> selected = all;
			if(names != null && names.Length > 0) {
				selected = new Dictionary<string, object?>();
				foreach(string name in names) {
					if(!all.TryGetValue(name, out object? value)) {
						throw new HostException("invalid_params", "Unknown register '" + name + "'. Available: " + string.Join(", ", all.Keys));
					}
					selected[name] = value;
				}
			}

			NativeApi.AutomationGetTiming(out ulong masterClock, out uint _, out uint _);
			return new Dictionary<string, object?> {
				["registers"] = selected,
				["cycles"] = regs.CycleCount,
				["master_clock"] = masterClock
			};
		}

		public Dictionary<string, object?> SetRegister(string name, uint value)
		{
			RequireRom();
			if(!NativeApi.AutomationSetRegister(name, value)) {
				throw new HostException("invalid_params", "Unknown or unsupported register: " + name);
			}
			return WithStatus(new Dictionary<string, object?> {
				["name"] = name,
				["value"] = value
			}, "none");
		}

		public Dictionary<string, object?> Disassemble(uint address, uint count)
		{
			RequireRom();
			if(count == 0) count = 16;
			if(count > 64) count = 64;
			AutomationDisasmLine[] lines = new AutomationDisasmLine[count];
			for(int i = 0; i < lines.Length; i++) {
				lines[i].Text = new byte[160];
			}
			uint written = NativeApi.AutomationDisassemble(address, count, lines);
			List<Dictionary<string, object?>> instructions = new();
			for(int i = 0; i < written; i++) {
				instructions.Add(new Dictionary<string, object?> {
					["address"] = lines[i].Address,
					["disasm"] = DecodeCString(lines[i].Text),
					["length"] = lines[i].Length
				});
			}
			return new Dictionary<string, object?> { ["instructions"] = instructions };
		}

		public Dictionary<string, object?> AddBreakpoint(uint type, uint address, string? name, bool pauseOnHit, bool exactStop, bool once, bool captureRegisters, bool captureDisasm, int? value, uint? mask, string? op)
		{
			RequireRom();
			string id = "bp-" + _bpSeq++;
			AutomationBreakpointPolicy policy = NewPolicy();
			policy.Type = type;
			policy.Address = address;
			policy.PauseOnHit = pauseOnHit ? 1u : 0u;
			policy.ExactStop = exactStop ? 1u : 0u;
			policy.Once = once ? 1u : 0u;
			policy.CaptureRegisters = captureRegisters ? 1u : 0u;
			policy.CaptureDisasm = captureDisasm ? 1u : 0u;
			policy.HasFilter = value.HasValue ? 1u : 0u;
			policy.FilterValue = value ?? 0;
			policy.FilterMask = mask ?? 0;
			WriteFixed(policy.FilterOp, string.IsNullOrWhiteSpace(op) ? "eq" : op);
			WriteFixed(policy.PublicId, id);
			WriteFixed(policy.Name, name ?? "");
			policy.Enabled = 1;
			if(!NativeApi.AutomationAddBreakpoint(policy)) {
				throw new HostException("invalid_params", "Could not add breakpoint (limit reached or debugger unavailable)");
			}
			return BreakpointToDict(policy, id);
		}

		public Dictionary<string, object?> RemoveBreakpoint(string? id, bool all)
		{
			RequireRom();
			uint before = NativeApi.AutomationBreakpointCount();
			uint removed = NativeApi.AutomationRemoveBreakpoints(all ? null : id, all);
			List<string> ids = new();
			if(!all && !string.IsNullOrWhiteSpace(id) && removed > 0) {
				ids.Add(id);
			}
			return new Dictionary<string, object?> {
				["removed"] = ids,
				["removed_count"] = removed,
				["remaining"] = NativeApi.AutomationBreakpointCount(),
				["previous"] = before
			};
		}

		public Dictionary<string, object?> ListBreakpoints()
		{
			RequireRom();
			uint count = NativeApi.AutomationBreakpointCount();
			AutomationBreakpointPolicy[] items = new AutomationBreakpointPolicy[Math.Max(count, 1)];
			for(int i = 0; i < items.Length; i++) {
				items[i] = NewPolicy();
			}
			uint written = count == 0 ? 0 : NativeApi.AutomationListBreakpoints(items, count);
			List<Dictionary<string, object?>> list = new();
			for(int i = 0; i < written; i++) {
				list.Add(BreakpointToDict(items[i], DecodeCString(items[i].PublicId)));
			}
			return new Dictionary<string, object?> {
				["breakpoints"] = list,
				["scopes"] = new[] { "snesMemory" }
			};
		}

		public Dictionary<string, object?> GetBreakpointHits(uint limit, bool clear)
		{
			RequireRom();
			if(limit == 0) limit = 50;
			if(limit > 200) limit = 200;
			AutomationHitRecord[] hits = new AutomationHitRecord[limit];
			for(int i = 0; i < hits.Length; i++) {
				hits[i] = NewHit();
			}
			uint written = NativeApi.AutomationGetBreakpointHits(hits, limit, clear ? 1u : 0u, out uint dropped);
			List<Dictionary<string, object?>> list = new();
			for(int i = 0; i < written; i++) {
				list.Add(HitToDict(hits[i]));
			}
			return new Dictionary<string, object?> {
				["hits"] = list,
				["dropped"] = dropped,
				["remaining"] = 0
			};
		}

		public Dictionary<string, object?> LayersGet()
		{
			RequireRom();
			if(!NativeApi.AutomationGetLayers(out AutomationLayerState layers)) {
				throw new HostException("no_rom", "No ROM is loaded");
			}
			if(layers.Supported == 0) {
				throw new HostException("unsupported", "Layer toggles are only implemented for SNES");
			}
			return LayersDict(layers);
		}

		public Dictionary<string, object?> LayersSet(Dictionary<string, bool> requested)
		{
			RequireRom();
			if(!NativeApi.AutomationGetLayers(out AutomationLayerState layers) || layers.Supported == 0) {
				throw new HostException("unsupported", "Layer toggles are only implemented for SNES");
			}
			foreach(KeyValuePair<string, bool> entry in requested) {
				string key = entry.Key.Trim().ToLowerInvariant();
				uint flag = entry.Value ? 1u : 0u;
				switch(key) {
					case "bg1": layers.Bg1 = flag; break;
					case "bg2": layers.Bg2 = flag; break;
					case "bg3": layers.Bg3 = flag; break;
					case "bg4": layers.Bg4 = flag; break;
					case "obj":
					case "obj1":
					case "obj2":
					case "obj3":
					case "obj4":
					case "sprites":
					case "sprite":
						layers.Sprites = flag;
						break;
					default:
						throw new HostException("invalid_params", "Unknown SNES layer '" + entry.Key + "'. Supported: bg1, bg2, bg3, bg4, sprites (obj1-obj4 map to the single sprites toggle)");
				}
			}
			if(!NativeApi.AutomationSetLayers(layers)) {
				throw new HostException("unsupported", "Failed to apply SNES layer state");
			}
			return LayersGet();
		}

		public Dictionary<string, object?> GetSpeed()
		{
			NativeApi.AutomationGetSpeed(out AutomationSpeedState speed);
			return new Dictionary<string, object?> {
				["percent"] = speed.Percent,
				["frameskip"] = speed.Frameskip,
				["unthrottled"] = speed.Unthrottled != 0,
				["frame_skipping_disabled"] = speed.FrameSkippingDisabled != 0,
				["maximum_speed"] = speed.MaximumSpeed != 0
			};
		}

		public Dictionary<string, object?> SetSpeed(uint? percent, uint? frameskip, bool? unthrottled)
		{
			if(percent == null && frameskip == null && unthrottled == null) {
				throw new HostException("invalid_params", "percent, frameskip, or unthrottled is required");
			}
			if(frameskip != null && frameskip.Value > 0) {
				throw new HostException("unsupported", "Frame skipping is disabled in the deterministic AutomationHost profile. Pass frameskip: 0 to keep it disabled.");
			}
			if(!NativeApi.AutomationSetSpeed(
				percent != null ? 1u : 0u, percent ?? 0,
				frameskip != null ? 1u : 0u, frameskip ?? 0,
				unthrottled != null ? 1u : 0u, unthrottled == true ? 1u : 0u)) {
				throw new HostException("unsupported", "Requested speed settings are not supported by the deterministic host");
			}
			return GetSpeed();
		}

		public Dictionary<string, object?> MovieStatus()
		{
			bool playing = NativeApi.MoviePlaying();
			bool recording = NativeApi.MovieRecording();
			return new Dictionary<string, object?> {
				["loaded"] = playing || recording,
				["playing"] = playing,
				["recording"] = recording,
				["filename"] = recording ? _recordPath : _moviePath,
				["mode"] = recording ? "record" : (playing ? "play" : null),
				["importer"] = "Mesen MoviePlay accepts supported Mesen movie files such as .mmo recordings.",
				["readonly_supported"] = false,
				["get_input_supported"] = false
			};
		}

		public Dictionary<string, object?> MoviePlay(string path)
		{
			RequireRom();
			if(string.IsNullOrWhiteSpace(path) || !File.Exists(path)) {
				throw new HostException("invalid_params", "Movie file was not found: " + path);
			}
			NativeApi.MoviePlay(Path.GetFullPath(path));
			if(!NativeApi.MoviePlaying()) {
				throw new HostException("movie_failed", "MoviePlay failed. Use a supported Mesen movie file.");
			}
			_moviePath = Path.GetFullPath(path);
			_recordPath = null;
			return MovieStatus();
		}

		public Dictionary<string, object?> MovieStop(bool saveChanges)
		{
			RequireRom();
			if(saveChanges && NativeApi.MovieRecording()) {
				NativeApi.MovieStop();
			} else {
				NativeApi.MovieStop();
			}
			_moviePath = null;
			return new Dictionary<string, object?> {
				["stopped"] = true,
				["save_changes"] = saveChanges,
				["saved_path"] = saveChanges ? _recordPath : null
			};
		}

		public Dictionary<string, object?> MovieSave(string? filename)
		{
			RequireRom();
			if(NativeApi.MovieRecording()) {
				string path = !string.IsNullOrWhiteSpace(filename) ? Path.GetFullPath(filename) : (_recordPath ?? Path.Combine(_bootstrap.HomeFolder, "movie.mmo"));
				if(!string.Equals(path, _recordPath, StringComparison.OrdinalIgnoreCase)) {
					throw new HostException("unsupported", "Mesen writes a recording to the path given when recording started. Stop recording to finalize that file; renaming via movie save is not supported.");
				}
				NativeApi.MovieStop();
				_recordPath = path;
				return new Dictionary<string, object?> { ["saved"] = true, ["filename"] = path };
			}
			if(!string.IsNullOrWhiteSpace(_recordPath) && File.Exists(_recordPath)) {
				if(!string.IsNullOrWhiteSpace(filename) && !string.Equals(Path.GetFullPath(filename), _recordPath, StringComparison.OrdinalIgnoreCase)) {
					File.Copy(_recordPath, Path.GetFullPath(filename), true);
					return new Dictionary<string, object?> { ["saved"] = true, ["filename"] = Path.GetFullPath(filename) };
				}
				return new Dictionary<string, object?> { ["saved"] = true, ["filename"] = _recordPath };
			}
			throw new HostException("unsupported", "No recorded movie is available to save. Play-only movies cannot be rewritten.");
		}

		public Dictionary<string, object?> MovieRecord(string path)
		{
			RequireRom();
			RecordMovieOptions options = new() {
				Filename = FixedBytes(Path.GetFullPath(path), 2000),
				Author = FixedBytes("AutomationHost", 250),
				Description = FixedBytes("", 10000),
				RecordFrom = 0
			};
			NativeApi.MovieRecord(options);
			if(!NativeApi.MovieRecording()) {
				throw new HostException("movie_failed", "MovieRecord failed");
			}
			_recordPath = Path.GetFullPath(path);
			return MovieStatus();
		}

		public Dictionary<string, object?> Step(string type, uint count, uint timeoutMs)
		{
			RequireRom();
			string normalized = string.IsNullOrWhiteSpace(type) ? "instruction" : type.ToLowerInvariant();
			uint code = normalized switch {
				"instruction" or "into" or "step" => 0u,
				"over" or "step_over" => 1u,
				"out" or "step_out" => 2u,
				"cpu_cycle" or "cycle" => 3u,
				"scanline" => 4u,
				"frame" => 5u,
				"nmi" => 6u,
				"irq" => 7u,
				"back_instruction" or "step_back" => 8u,
				"back_scanline" => 9u,
				"back_frame" => 10u,
				_ => uint.MaxValue
			};
			if(code == uint.MaxValue) {
				throw new HostException("invalid_params", "Unknown step type: " + type);
			}
			bool back = code >= 8;
			uint timeout = timeoutMs == 0 ? (back ? 15000u : 5000u) : timeoutMs;
			if(!NativeApi.AutomationStep(code, count == 0 ? 1 : count, timeout, out uint error)) {
				throw StepError(error, back);
			}
			return WithStatus(new Dictionary<string, object?> {
				["type"] = normalized,
				["count"] = count == 0 ? 1 : count
			}, "step");
		}

		public Dictionary<string, object?> Rewind(uint frames, uint timeoutMs)
		{
			RequireRom();
			if(!NativeApi.IsPaused()) {
				throw new HostException("not_paused", "rewind requires the emulator to be paused");
			}
			if(NativeApi.MoviePlaying() || NativeApi.MovieRecording()) {
				throw new HostException("movie_active", "rewind is unavailable while a movie is playing or recording");
			}
			if(frames == 0) {
				frames = 1;
			}
			if(frames > 3600) {
				throw new HostException("invalid_params", "frames must be between 1 and 3600");
			}

			if(!NativeApi.AutomationRewind(frames, timeoutMs == 0 ? 20000 : timeoutMs, out uint error)) {
				throw RewindError(error);
			}

			NativeApi.AutomationGetRewindInfo(out AutomationRewindInfo info);
			return WithStatus(new Dictionary<string, object?> {
				["frames_rewound"] = frames,
				["history_frames"] = info.HistoryFrames
			}, "rewind");
		}

		public Dictionary<string, object?> Eval(string expression)
		{
			RequireRom();
			bool ok = NativeApi.AutomationEval(expression, out long value, out int resultType);
			string typeName = resultType switch {
				0 => "numeric",
				1 => "boolean",
				3 => "divide_by_0",
				4 => "out_of_scope",
				_ => "invalid"
			};
			return new Dictionary<string, object?> {
				["ok"] = ok,
				["value"] = value,
				["result_type"] = typeName,
				["expression"] = expression
			};
		}

		public Dictionary<string, object?> Callstack()
		{
			RequireRom();
			uint[] sources = new uint[64];
			uint[] targets = new uint[64];
			uint[] returns = new uint[64];
			uint[] flags = new uint[64];
			uint total = NativeApi.AutomationGetCallstack(sources, targets, returns, flags, 64);
			List<Dictionary<string, object?>> frames = new();
			uint n = Math.Min(total, 64);
			for(int i = 0; i < n; i++) {
				frames.Add(new Dictionary<string, object?> {
					["source"] = sources[i],
					["target"] = targets[i],
					["return"] = returns[i],
					["flags"] = flags[i]
				});
			}
			return new Dictionary<string, object?> { ["frames"] = frames, ["total"] = total };
		}

		public Dictionary<string, object?> GetCpuState()
		{
			RequireRom();
			if(!NativeApi.AutomationGetSnesCpuState(out AutomationCpuRegisters regs) || regs.Valid == 0) {
				throw new HostException("unsupported", "CPU state is available for a running SNES debugger");
			}
			return GetRegisters(null);
		}

		public Dictionary<string, object?> SetCpuState(Dictionary<string, uint> values)
		{
			RequireRom();
			if(!NativeApi.AutomationGetSnesCpuState(out AutomationCpuRegisters regs) || regs.Valid == 0) {
				throw new HostException("unsupported", "CPU state is available for a running SNES debugger");
			}
			foreach(KeyValuePair<string, uint> entry in values) {
				string key = entry.Key.ToUpperInvariant();
				if(key == "A") regs.A = entry.Value;
				else if(key == "X") regs.X = entry.Value;
				else if(key == "Y") regs.Y = entry.Value;
				else if(key == "SP" || key == "S") regs.SP = entry.Value;
				else if(key == "D") regs.D = entry.Value;
				else if(key == "PC") regs.PC = entry.Value;
				else if(key == "K" || key == "PB") regs.K = entry.Value;
				else if(key == "DBR" || key == "DB") regs.DBR = entry.Value;
				else if(key == "PS" || key == "P") regs.PS = entry.Value;
				else if(key == "E" || key == "EMULATIONMODE") regs.EmulationMode = entry.Value;
			}
			if(!NativeApi.AutomationSetSnesCpuState(regs)) {
				throw new HostException("unsupported", "Failed to write CPU state");
			}
			return WithStatus(GetCpuState(), "none");
		}

		public Dictionary<string, object?> GetPpuState()
		{
			RequireRom();
			if(!NativeApi.AutomationGetSnesPpuState(out uint cycle, out uint scanline, out uint hclock, out uint frameCount, out uint bgMode, out uint forcedBlank, out uint brightness, out uint overscan)) {
				throw new HostException("unsupported", "PPU state is available for a running SNES debugger");
			}
			return new Dictionary<string, object?> {
				["cycle"] = cycle,
				["scanline"] = scanline,
				["hclock"] = hclock,
				["frame_count"] = frameCount,
				["bg_mode"] = bgMode,
				["forced_blank"] = forcedBlank != 0,
				["brightness"] = brightness,
				["overscan"] = overscan != 0
			};
		}

		public Dictionary<string, object?> SetPpuState(uint? bgMode, bool? forcedBlank, uint? brightness)
		{
			RequireRom();
			if(!NativeApi.AutomationSetSnesPpuState(
				bgMode != null ? 1u : 0u, bgMode ?? 0,
				forcedBlank != null ? 1u : 0u, forcedBlank == true ? 1u : 0u,
				brightness != null ? 1u : 0u, brightness ?? 0)) {
				throw new HostException("unsupported", "PPU state is available for a running SNES debugger");
			}
			return WithStatus(GetPpuState(), "none");
		}

		public Dictionary<string, object?> Trace(string action, uint limit, uint offset)
		{
			RequireRom();
			if(string.Equals(action, "start", StringComparison.OrdinalIgnoreCase)) {
				if(!NativeApi.AutomationSetTrace(1)) {
					throw new HostException("unsupported", "Trace logger is unavailable");
				}
				return WithStatus(new Dictionary<string, object?> { ["tracing"] = true }, "none");
			}
			if(string.Equals(action, "stop", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationSetTrace(0);
				return WithStatus(new Dictionary<string, object?> { ["tracing"] = false }, "none");
			}
			if(string.Equals(action, "clear", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationClearTrace();
				return new Dictionary<string, object?> { ["cleared"] = true };
			}
			if(!string.Equals(action, "read", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "trace action must be start, stop, read, or clear");
			}
			if(limit == 0) limit = 50;
			if(limit > 200) limit = 200;
			const uint stride = 500;
			IntPtr buffer = System.Runtime.InteropServices.Marshal.AllocHGlobal((int)(limit * stride));
			try {
				uint[] pcs = new uint[limit];
				uint n = NativeApi.AutomationGetTrace(buffer, stride, offset, limit, pcs);
				List<Dictionary<string, object?>> rows = new();
				for(int i = 0; i < n; i++) {
					string text = System.Runtime.InteropServices.Marshal.PtrToStringUTF8(buffer + (int)(i * stride)) ?? "";
					rows.Add(new Dictionary<string, object?> { ["pc"] = pcs[i], ["text"] = text });
				}
				return new Dictionary<string, object?> {
					["rows"] = rows,
					["offset"] = offset,
					["limit"] = limit,
					["total"] = offset + n,
					["has_more"] = n == limit
				};
			} finally {
				System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer);
			}
		}

		public Dictionary<string, object?> Freeze(string action, uint address, uint length)
		{
			RequireRom();
			if(length == 0) length = 1;
			uint end = address + length - 1;
			if(string.Equals(action, "list", StringComparison.OrdinalIgnoreCase)) {
				byte[] flags = new byte[length];
				uint frozen = NativeApi.AutomationGetFrozen(address, length, flags);
				List<uint> addresses = new();
				for(int i = 0; i < flags.Length; i++) {
					if(flags[i] != 0) addresses.Add(address + (uint)i);
				}
				return new Dictionary<string, object?> {
					["frozen"] = addresses,
					["count"] = frozen,
					["address"] = address,
					["length"] = length
				};
			}
			bool freeze = string.Equals(action, "freeze", StringComparison.OrdinalIgnoreCase);
			if(!freeze && !string.Equals(action, "unfreeze", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "freeze action must be freeze, unfreeze, or list");
			}
			if(!NativeApi.AutomationFreeze(address, end, freeze ? 1u : 0u)) {
				throw new HostException("unsupported", "Freeze is unavailable");
			}
			return WithStatus(new Dictionary<string, object?> {
				["action"] = freeze ? "freeze" : "unfreeze",
				["address"] = address,
				["length"] = length
			}, "none");
		}

		public Dictionary<string, object?> AccessCounts(string action, string? domain, uint address, uint length, uint limit, uint offset)
		{
			RequireRom();
			if(string.Equals(action, "reset", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationResetAccessCounts();
				return new Dictionary<string, object?> { ["reset"] = true };
			}
			if(!string.Equals(action, "get", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "access_counts action must be get or reset");
			}
			string useDomain = string.IsNullOrWhiteSpace(domain) ? MemoryDomains.DefaultDomain(ConsoleNameRunning()) : domain!;
			if(!MemoryDomains.TryResolve(useDomain, out MemoryType type)) {
				throw new HostException("invalid_domain", "Unknown memory domain: " + useDomain);
			}
			if(length == 0) length = 16;
			if(length > 4096) length = 4096;
			uint[] reads = new uint[length];
			uint[] writes = new uint[length];
			uint[] execs = new uint[length];
			if(!NativeApi.AutomationGetAccessCounts((uint)type, address, length, reads, writes, execs)) {
				throw new HostException("unsupported", "Access counts are unavailable");
			}
			if(limit == 0) limit = 50;
			List<Dictionary<string, object?>> rows = new();
			uint start = offset < length ? offset : length;
			uint end = Math.Min(length, start + limit);
			for(uint i = start; i < end; i++) {
				rows.Add(new Dictionary<string, object?> {
					["address"] = address + i,
					["read"] = reads[i],
					["write"] = writes[i],
					["exec"] = execs[i]
				});
			}
			return new Dictionary<string, object?> {
				["domain"] = MemoryDomains.CanonicalName(type),
				["counts"] = rows,
				["offset"] = offset,
				["limit"] = limit,
				["total"] = length,
				["has_more"] = end < length
			};
		}

		public Dictionary<string, object?> Cdl(string action, string? domain, uint offset, uint length, uint limit)
		{
			RequireRom();
			string useDomain = string.IsNullOrWhiteSpace(domain) ? "snesPrgRom" : domain!;
			if(!MemoryDomains.TryResolve(useDomain, out MemoryType type)) {
				throw new HostException("invalid_domain", "Unknown memory domain: " + useDomain);
			}
			if(string.Equals(action, "stats", StringComparison.OrdinalIgnoreCase)) {
				if(!NativeApi.AutomationGetCdlStats((uint)type, out uint code, out uint data, out uint total, out uint jumps, out uint functions)) {
					throw new HostException("unsupported", "CDL is unavailable");
				}
				return new Dictionary<string, object?> {
					["domain"] = MemoryDomains.CanonicalName(type),
					["code_bytes"] = code,
					["data_bytes"] = data,
					["total_bytes"] = total,
					["jump_target_count"] = jumps,
					["function_count"] = functions
				};
			}
			if(!string.Equals(action, "ranges", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "cdl action must be stats or ranges");
			}
			if(length == 0) length = 256;
			if(length > 65536) length = 65536;
			byte[] flags = new byte[length];
			NativeApi.AutomationGetCdlData((uint)type, offset, length, flags);
			List<Dictionary<string, object?>> ranges = new();
			uint i = 0;
			while(i < length) {
				if(flags[i] == 0) {
					i++;
					continue;
				}
				byte flag = flags[i];
				uint start = i;
				while(i < length && flags[i] == flag) i++;
				ranges.Add(new Dictionary<string, object?> {
					["start"] = offset + start,
					["length"] = i - start,
					["flags"] = flag
				});
			}
			if(limit == 0) limit = 50;
			int totalRanges = ranges.Count;
			List<Dictionary<string, object?>> page = ranges.GetRange(0, Math.Min((int)limit, ranges.Count));
			return new Dictionary<string, object?> {
				["domain"] = MemoryDomains.CanonicalName(type),
				["ranges"] = page,
				["total"] = totalRanges,
				["has_more"] = totalRanges > page.Count
			};
		}

		public Dictionary<string, object?> Labels(string action, uint address, string? domain, string? label, string? comment)
		{
			RequireRom();
			if(string.Equals(action, "clear", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationClearLabels();
				return new Dictionary<string, object?> { ["cleared"] = true };
			}
			string useDomain = string.IsNullOrWhiteSpace(domain) ? "snesPrgRom" : domain!;
			if(!MemoryDomains.TryResolve(useDomain, out MemoryType type)) {
				throw new HostException("invalid_domain", "Unknown memory domain: " + useDomain);
			}
			if(string.Equals(action, "set", StringComparison.OrdinalIgnoreCase)) {
				if(string.IsNullOrWhiteSpace(label)) {
					throw new HostException("invalid_params", "labels set requires label");
				}
				if(!NativeApi.AutomationSetLabel(address, (uint)type, label, comment ?? "")) {
					throw new HostException("unsupported", "Failed to set label");
				}
				return new Dictionary<string, object?> { ["address"] = address, ["domain"] = MemoryDomains.CanonicalName(type), ["label"] = label };
			}
			if(string.Equals(action, "lookup", StringComparison.OrdinalIgnoreCase)) {
				IntPtr buffer = System.Runtime.InteropServices.Marshal.AllocHGlobal(256);
				try {
					bool found = NativeApi.AutomationGetLabel(address, (uint)type, buffer, 256);
					string text = found ? (System.Runtime.InteropServices.Marshal.PtrToStringUTF8(buffer) ?? "") : "";
					return new Dictionary<string, object?> {
						["address"] = address,
						["domain"] = MemoryDomains.CanonicalName(type),
						["label"] = text,
						["found"] = found
					};
				} finally {
					System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer);
				}
			}
			throw new HostException("invalid_params", "labels action must be set, clear, or lookup");
		}

		private string ConsoleNameRunning()
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			return ConsoleName(status.ConsoleType);
		}

		private static List<string> CpuNames()
		{
			uint count = NativeApi.AutomationGetCpuTypes(null, 0);
			if(count == 0) {
				return new List<string>();
			}
			uint[] ids = new uint[count];
			NativeApi.AutomationGetCpuTypes(ids, count);
			List<string> names = new();
			foreach(uint id in ids) {
				names.Add(((CpuType)id).ToString().ToLowerInvariant());
			}
			return names;
		}

		private static string[] ButtonsFor(string console)
		{
			return console switch {
				"nes" or "gameboy" => new[] { "a", "b", "up", "down", "left", "right", "select", "start" },
				"gba" => new[] { "a", "b", "l", "r", "up", "down", "left", "right", "select", "start" },
				_ => new[] { "a", "b", "x", "y", "l", "r", "up", "down", "left", "right", "select", "start" }
			};
		}

		private static Dictionary<string, object?> RewindInfo(bool running)
		{
			if(!running) {
				return new Dictionary<string, object?> {
					["enabled"] = false,
					["buffer_mb"] = 0u,
					["history_frames"] = 0u,
					["history_blocks"] = 0u,
					["memory_bytes"] = 0u
				};
			}
			NativeApi.AutomationGetRewindInfo(out AutomationRewindInfo info);
			return new Dictionary<string, object?> {
				["enabled"] = info.Enabled != 0,
				["buffer_mb"] = info.BufferMb,
				["history_frames"] = info.HistoryFrames,
				["history_blocks"] = info.HistoryBlocks,
				["memory_bytes"] = info.MemoryBytes
			};
		}

		private static HostException StepError(uint error, bool back)
		{
			return error switch {
				2 => new HostException("no_history", "step back needs recorded rewind history"),
				1 => new HostException("timeout", back ? "step back did not complete before timeout" : "step did not complete before timeout"),
				_ => new HostException("timeout", "step did not complete before timeout")
			};
		}

		private static HostException RewindError(uint error)
		{
			return error switch {
				2 => new HostException("no_history", "rewind needs more recorded history than is available"),
				3 => new HostException("not_paused", "rewind requires the emulator to be paused"),
				4 => new HostException("movie_active", "rewind is unavailable while a movie is playing or recording"),
				1 => new HostException("timeout", "rewind did not complete before timeout"),
				_ => new HostException("timeout", "rewind did not complete")
			};
		}

		private static Dictionary<string, object?> Capabilities(string console, bool debugger, bool running)
		{
			bool snes = console == "snes";
			return new Dictionary<string, object?> {
				["step"] = debugger,
				["step_back"] = debugger && running,
				["rewind"] = running,
				["eval"] = debugger,
				["callstack"] = debugger,
				["trace"] = debugger,
				["freeze"] = debugger,
				["access_counts"] = debugger,
				["cdl"] = debugger,
				["labels"] = debugger,
				["layers"] = snes,
				["ppu_state"] = snes && debugger,
				["cpu_state"] = snes && debugger,
				["registers"] = snes && debugger,
				["events"] = debugger,
				["ppu_view"] = debugger,
				["assemble"] = debugger,
				["cheats"] = true,
				["profiler"] = debugger
			};
		}

		private void RequireRom()
		{
			if(!NativeApi.IsRunning()) {
				throw new HostException("no_rom", "No ROM is loaded");
			}
		}

		private static AutomationBreakpointPolicy NewPolicy()
		{
			return new AutomationBreakpointPolicy {
				FilterOp = new byte[8],
				PublicId = new byte[32],
				Name = new byte[64]
			};
		}

		private static AutomationHitRecord NewHit()
		{
			return new AutomationHitRecord {
				Id = new byte[32],
				Name = new byte[64],
				Type = new byte[16],
				StopKind = new byte[16],
				Disasm = new byte[160]
			};
		}

		private static void WriteFixed(byte[] dest, string value)
		{
			Array.Clear(dest, 0, dest.Length);
			byte[] bytes = System.Text.Encoding.UTF8.GetBytes(value ?? "");
			Array.Copy(bytes, dest, Math.Min(bytes.Length, dest.Length - 1));
		}

		private static byte[] FixedBytes(string value, int size)
		{
			byte[] dest = new byte[size];
			WriteFixed(dest, value);
			return dest;
		}

		private static Dictionary<string, object?> BreakpointToDict(AutomationBreakpointPolicy policy, string id)
		{
			string type = policy.Type == 1 ? "read" : policy.Type == 2 ? "write" : "exec";
			return new Dictionary<string, object?> {
				["id"] = id,
				["name"] = DecodeCString(policy.Name),
				["type"] = type,
				["address"] = policy.Address,
				["pause_on_hit"] = policy.PauseOnHit != 0,
				["pause_mode"] = policy.ExactStop != 0 ? "exact" : "frame_end",
				["once"] = policy.Once != 0,
				["capture_registers"] = policy.CaptureRegisters != 0,
				["capture_disasm"] = policy.CaptureDisasm != 0
			};
		}

		private static Dictionary<string, object?> HitToDict(AutomationHitRecord hit)
		{
			Dictionary<string, object?> result = new() {
				["id"] = DecodeCString(hit.Id),
				["name"] = DecodeCString(hit.Name),
				["type"] = DecodeCString(hit.Type),
				["addr"] = hit.Addr,
				["val"] = hit.Val,
				["frame"] = hit.Frame,
				["cycle"] = hit.Cycle,
				["scanline"] = hit.Scanline,
				["master_clock"] = hit.MasterClock,
				["stop_kind"] = DecodeCString(hit.StopKind)
			};
			if(hit.HasRegisters != 0) {
				result["registers"] = new Dictionary<string, object?> {
					["A"] = hit.A,
					["X"] = hit.X,
					["Y"] = hit.Y,
					["SP"] = hit.SP,
					["D"] = hit.D,
					["PC"] = hit.PC,
					["K"] = hit.K,
					["DBR"] = hit.DBR,
					["P"] = hit.PS,
					["E"] = hit.EmulationMode
				};
			}
			string disasm = DecodeCString(hit.Disasm);
			if(!string.IsNullOrEmpty(disasm)) {
				result["disasm"] = disasm;
			}
			return result;
		}

		private static Dictionary<string, object?> LayersDict(AutomationLayerState layers)
		{
			return new Dictionary<string, object?> {
				["system"] = "SNES",
				["layers"] = new Dictionary<string, object?> {
					["bg1"] = layers.Bg1 != 0,
					["bg2"] = layers.Bg2 != 0,
					["bg3"] = layers.Bg3 != 0,
					["bg4"] = layers.Bg4 != 0,
					["sprites"] = layers.Sprites != 0,
					["obj1"] = layers.Sprites != 0,
					["obj2"] = layers.Sprites != 0,
					["obj3"] = layers.Sprites != 0,
					["obj4"] = layers.Sprites != 0
				},
				["notes"] = "Mesen exposes bg1-bg4 and a single sprites hide flag. obj1-obj4 all map to sprites."
			};
		}

		public Dictionary<string, object?> Events(string action, uint limit, uint offset, bool preview, uint? scanline, uint? cycle)
		{
			RequireRom();
			if(limit == 0) limit = 50;
			if(limit > 200) limit = 200;

			if(string.Equals(action, "snapshot", StringComparison.OrdinalIgnoreCase)) {
				uint count = NativeApi.AutomationTakeEventSnapshot(0);
				Dictionary<string, object?> snap = WithStatus(new Dictionary<string, object?> {
					["action"] = "snapshot",
					["count"] = count
				}, "none");
				if(preview) {
					AttachEventPreview(snap);
				}
				return snap;
			}

			if(string.Equals(action, "get", StringComparison.OrdinalIgnoreCase)) {
				if(scanline == null || cycle == null) {
					throw new HostException("invalid_params", "events get requires scanline and cycle");
				}
				if(!NativeApi.AutomationGetEventViewerEvent((ushort)scanline.Value, (ushort)cycle.Value, out AutomationDebugEvent evt)) {
					return new Dictionary<string, object?> { ["action"] = "get", ["found"] = false };
				}
				return new Dictionary<string, object?> {
					["action"] = "get",
					["found"] = true,
					["event"] = EventToDict(evt)
				};
			}

			if(!string.Equals(action, "list", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "events action must be snapshot, list, or get");
			}

			AutomationDebugEvent[] rowsNative = new AutomationDebugEvent[limit];
			uint n = NativeApi.AutomationGetDebugEvents(rowsNative, limit, offset, out uint total);
			List<Dictionary<string, object?>> rows = new();
			for(int i = 0; i < n; i++) {
				rows.Add(EventToDict(rowsNative[i]));
			}
			Dictionary<string, object?> result = new() {
				["action"] = "list",
				["events"] = rows,
				["total"] = total,
				["limit"] = limit,
				["offset"] = offset,
				["has_more"] = offset + n < total
			};
			if(preview) {
				AttachEventPreview(result);
			}
			return result;
		}

		public Dictionary<string, object?> PpuView(string kind, bool preview, uint layer, uint start, uint columns, uint rows, uint? format, uint palette, uint limit, uint offset)
		{
			RequireRom();
			uint kindCode = kind.ToLowerInvariant() switch {
				"tiles" => 0u,
				"tilemap" => 1u,
				"sprites" => 2u,
				"palette" => 3u,
				_ => throw new HostException("invalid_params", "ppu_view kind must be tiles, tilemap, sprites, or palette")
			};
			if(limit == 0) limit = 50;
			if(limit > 200) limit = 200;
			if(columns == 0) columns = 16;
			if(rows == 0) rows = 16;

			AutomationSpriteRow[] sprites = new AutomationSpriteRow[256];
			byte[] cgram = new byte[4096];
			byte[] png = preview ? new byte[8 * 1024 * 1024] : Array.Empty<byte>();
			if(!NativeApi.AutomationGetPpuView(
				kindCode,
				preview ? 1u : 0u,
				layer,
				start,
				columns,
				rows,
				format ?? 0xFFFFFFFFu,
				palette,
				out AutomationPpuViewInfo info,
				sprites,
				(uint)sprites.Length,
				cgram,
				(uint)cgram.Length,
				preview ? png : null,
				preview ? (uint)png.Length : 0) || info.Valid == 0) {
				throw new HostException("unsupported", "PPU view is unavailable for this console");
			}

			Dictionary<string, object?> result = new() { ["kind"] = kind.ToLowerInvariant() };
			if(kindCode == 0) {
				result["width"] = info.Width;
				result["height"] = info.Height;
				result["columns"] = info.Columns;
				result["rows"] = info.Rows;
				result["format"] = info.Format;
				result["domain"] = DomainName(info.Domain);
				result["start"] = info.Start;
				result["palette"] = info.Palette;
			} else if(kindCode == 1) {
				result["layer"] = info.Layer;
				result["width"] = info.Width;
				result["height"] = info.Height;
				result["bpp"] = info.Bpp;
				result["tile_width"] = info.TileWidth;
				result["tile_height"] = info.TileHeight;
				result["scroll_x"] = info.ScrollX;
				result["scroll_y"] = info.ScrollY;
				result["scroll_width"] = info.ScrollWidth;
				result["scroll_height"] = info.ScrollHeight;
				result["row_count"] = info.RowCount;
				result["column_count"] = info.ColumnCount;
				result["tilemap_address"] = info.TilemapAddress;
				result["tileset_address"] = info.TilesetAddress;
			} else if(kindCode == 2) {
				List<Dictionary<string, object?>> page = new();
				uint total = info.SpriteCount;
				uint startIndex = offset < total ? offset : total;
				uint end = Math.Min(total, startIndex + limit);
				for(uint i = startIndex; i < end && i < sprites.Length; i++) {
					page.Add(new Dictionary<string, object?> {
						["index"] = sprites[i].Index,
						["x"] = sprites[i].X,
						["y"] = sprites[i].Y,
						["width"] = sprites[i].Width,
						["height"] = sprites[i].Height,
						["tile"] = sprites[i].Tile,
						["palette"] = sprites[i].Palette,
						["visible"] = sprites[i].Visible != 0
					});
				}
				result["sprites"] = page;
				result["total"] = total;
				result["visible_count"] = info.VisibleCount;
				result["limit"] = limit;
				result["offset"] = offset;
				result["has_more"] = offset + (uint)page.Count < total;
			} else {
				result["color_count"] = info.ColorCount;
				result["cgram_size"] = info.CgramSize;
				uint copy = info.CgramSize < (uint)cgram.Length ? info.CgramSize : (uint)cgram.Length;
				byte[] dump = new byte[copy];
				Array.Copy(cgram, dump, copy);
				result["cgram"] = Convert.ToBase64String(dump);
				if(info.Domain != 0 || copy > 0) {
					result["domain"] = DomainName(info.Domain);
				}
			}

			if(preview && info.PngSize > 0 && info.PngSize <= png.Length) {
				byte[] encoded = new byte[info.PngSize];
				Array.Copy(png, encoded, info.PngSize);
				result["png_base64"] = Convert.ToBase64String(encoded);
				result["preview_width"] = info.PreviewWidth;
				result["preview_height"] = info.PreviewHeight;
			}
			return result;
		}

		public Dictionary<string, object?> Assemble(string code, uint address, bool write, string? domain)
		{
			RequireRom();
			short[] assembled = new short[100000];
			uint size = NativeApi.AutomationAssemble(code.Replace("\r\n", "\n"), address, assembled, (uint)assembled.Length);
			List<byte> bytes = new();
			List<Dictionary<string, object?>> errors = new();
			int line = 1;
			for(int i = 0; i < size; i++) {
				short value = assembled[i];
				if(value == -1) {
					line++;
					continue;
				}
				if(value < 0) {
					errors.Add(new Dictionary<string, object?> {
						["line"] = line,
						["message"] = AssemblerError(value)
					});
					continue;
				}
				bytes.Add((byte)(value & 0xFF));
			}

			bool ok = errors.Count == 0;
			Dictionary<string, object?> result = new() {
				["ok"] = ok,
				["address"] = address,
				["bytes"] = bytes,
				["length"] = bytes.Count,
				["errors"] = errors,
				["written"] = false
			};
			if(write) {
				if(!ok) {
					throw new HostException("invalid_params", "assemble failed; bytes were not written");
				}
				string target = domain ?? DefaultAssembleDomain();
				WriteRange(target, address, bytes.ToArray());
				result["written"] = true;
				result["domain"] = target;
				return WithStatus(result, "none");
			}
			return result;
		}

		public Dictionary<string, object?> Cheats(string action, List<Dictionary<string, string>> cheats, string? type, string? code)
		{
			RequireRom();
			if(string.Equals(action, "list", StringComparison.OrdinalIgnoreCase)) {
				return new Dictionary<string, object?> {
					["action"] = "list",
					["cheats"] = _cheats,
					["count"] = _cheats.Count
				};
			}
			if(string.Equals(action, "clear", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationClearCheats();
				_cheats.Clear();
				return WithStatus(new Dictionary<string, object?> {
					["action"] = "clear",
					["count"] = 0
				}, "none");
			}
			if(string.Equals(action, "convert", StringComparison.OrdinalIgnoreCase)) {
				string cheatCode = code ?? (cheats.Count > 0 ? cheats[0].GetValueOrDefault("code") ?? "" : "");
				string cheatType = type ?? (cheats.Count > 0 ? cheats[0].GetValueOrDefault("type") : null) ?? DefaultCheatType();
				if(string.IsNullOrWhiteSpace(cheatCode)) {
					throw new HostException("invalid_params", "cheats convert requires code");
				}
				AutomationCheatCode native = MakeCheat(cheatType, cheatCode);
				bool ok = NativeApi.AutomationConvertCheat(native, out AutomationInternalCheat converted);
				Dictionary<string, object?> result = new() {
					["action"] = "convert",
					["ok"] = ok,
					["type"] = cheatType,
					["code"] = cheatCode
				};
				if(ok) {
					result["address"] = converted.Address;
					result["value"] = converted.Value;
					result["domain"] = DomainName(converted.MemType);
					result["ram"] = converted.IsRamCode != 0;
					result["compare"] = converted.Compare;
				}
				return result;
			}
			if(!string.Equals(action, "set", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "cheats action must be list, set, clear, or convert");
			}

			AutomationCheatCode[] nativeCodes = new AutomationCheatCode[cheats.Count];
			_cheats.Clear();
			for(int i = 0; i < cheats.Count; i++) {
				string cheatCode = cheats[i].GetValueOrDefault("code") ?? "";
				string cheatType = cheats[i].GetValueOrDefault("type") ?? DefaultCheatType();
				nativeCodes[i] = MakeCheat(cheatType, cheatCode);
				_cheats.Add(new Dictionary<string, object?> { ["type"] = cheatType, ["code"] = cheatCode });
			}
			NativeApi.AutomationSetCheats(nativeCodes, (uint)nativeCodes.Length);
			return WithStatus(new Dictionary<string, object?> {
				["action"] = "set",
				["count"] = _cheats.Count,
				["cheats"] = _cheats
			}, "none");
		}

		public Dictionary<string, object?> Profiler(string action, uint limit, uint offset)
		{
			RequireRom();
			if(limit == 0) limit = 50;
			if(limit > 200) limit = 200;
			if(string.Equals(action, "reset", StringComparison.OrdinalIgnoreCase)) {
				NativeApi.AutomationResetProfiler();
				return WithStatus(new Dictionary<string, object?> {
					["action"] = "reset",
					["reset"] = true
				}, "none");
			}
			if(!string.Equals(action, "get", StringComparison.OrdinalIgnoreCase)) {
				throw new HostException("invalid_params", "profiler action must be get or reset");
			}

			AutomationProfiledFunction[] native = new AutomationProfiledFunction[limit];
			for(int i = 0; i < native.Length; i++) {
				native[i].Name = new byte[64];
			}
			uint n = NativeApi.AutomationGetProfiler(native, limit, offset, out uint total);
			List<Dictionary<string, object?>> rows = new();
			for(int i = 0; i < n; i++) {
				Dictionary<string, object?> row = new() {
					["address"] = native[i].Address,
					["call_count"] = native[i].CallCount,
					["cycle_count"] = native[i].InclusiveCycles
				};
				string name = DecodeCString(native[i].Name);
				if(!string.IsNullOrEmpty(name)) {
					row["name"] = name;
				}
				rows.Add(row);
			}
			return new Dictionary<string, object?> {
				["action"] = "get",
				["cpu_usage"] = NativeApi.AutomationGetProfilerCpuUsage(),
				["rows"] = rows,
				["total"] = total,
				["limit"] = limit,
				["offset"] = offset,
				["has_more"] = offset + n < total
			};
		}

		private static Dictionary<string, object?> EventToDict(AutomationDebugEvent evt)
		{
			Dictionary<string, object?> row = new() {
				["type"] = EventTypeName(evt.Type),
				["scanline"] = evt.Scanline,
				["cycle"] = evt.Cycle
			};
			if(evt.HasAddress != 0) {
				row["addr"] = evt.Address;
			}
			return row;
		}

		private static string EventTypeName(uint type)
		{
			return type switch {
				1 => "nmi",
				2 => "irq",
				3 => "breakpoint",
				4 => "bg_color",
				5 => "sprite_zero",
				6 => "dmc_dma",
				7 => "dma",
				_ => "register"
			};
		}

		private void AttachEventPreview(Dictionary<string, object?> result)
		{
			if(!NativeApi.AutomationGetEventPreview(null, 0, out uint pngSize, out uint width, out uint height) || pngSize == 0) {
				return;
			}
			byte[] png = new byte[pngSize];
			if(!NativeApi.AutomationGetEventPreview(png, pngSize, out pngSize, out width, out height)) {
				return;
			}
			result["png_base64"] = Convert.ToBase64String(png);
			result["preview_width"] = width;
			result["preview_height"] = height;
		}

		private static string AssemblerError(short code)
		{
			return code switch {
				-2 => "Invalid syntax",
				-3 => "Relative jump is out of range (-128 to 127)",
				-4 => "Cannot redefine an existing label",
				-5 => "Operand is missing",
				-6 => "Operand is out of range (invalid value)",
				-7 => "Hexadecimal string is invalid",
				-8 => "Operand cannot contain spaces",
				-9 => "Invalid text trailing at the end of line",
				-10 => "Unknown label",
				-11 => "Invalid instruction",
				-12 => "Invalid binary value",
				-13 => "Invalid operands for instruction",
				-14 => "Invalid label name",
				_ => "Assembler error"
			};
		}

		private string DefaultAssembleDomain()
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			return ConsoleName(status.ConsoleType) switch {
				"nes" => "nesMemory",
				"gameboy" => "gameboyMemory",
				"gba" => "gbaMemory",
				"pcengine" => "pceMemory",
				"sms" => "smsMemory",
				"ws" => "wsMemory",
				_ => "snesMemory"
			};
		}

		private string DefaultCheatType()
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			return ConsoleName(status.ConsoleType) switch {
				"nes" => "nes_game_genie",
				"gameboy" => "gb_game_genie",
				"pcengine" => "pce_address",
				"sms" => "sms_game_genie",
				_ => "snes_pro_action_replay"
			};
		}

		private static uint ParseCheatType(string type)
		{
			return type.ToLowerInvariant() switch {
				"nes_game_genie" or "nesgamegenie" => 0u,
				"nes_pro_action_rocky" or "nesproactionrocky" => 1u,
				"nes_custom" or "nescustom" => 2u,
				"gb_game_genie" or "gbgamegenie" => 3u,
				"gb_game_shark" or "gbgameshark" => 4u,
				"snes_game_genie" or "snesgamegenie" => 5u,
				"snes_pro_action_replay" or "snesproactionreplay" => 6u,
				"pce_raw" or "pceraw" => 7u,
				"pce_address" or "pceaddress" => 8u,
				"sms_pro_action_replay" or "smsproactionreplay" => 9u,
				"sms_game_genie" or "smsgamegenie" => 10u,
				_ => throw new HostException("invalid_params", "Unknown cheat type: " + type)
			};
		}

		private static AutomationCheatCode MakeCheat(string type, string code)
		{
			return new AutomationCheatCode {
				Type = ParseCheatType(type),
				Code = FixedBytes(code.Trim(), 16)
			};
		}

		private static string DomainName(uint memoryType)
		{
			if(memoryType > (uint)MemoryType.None) {
				return "";
			}
			return MemoryDomains.CanonicalName((MemoryType)memoryType);
		}

		private string GuessSlotPath(uint slot)
		{
			NativeApi.AutomationGetStatus(out AutomationStatus status);
			string romName = DecodeCString(status.RomName);
			string baseName = Path.GetFileNameWithoutExtension(romName);
			return Path.Combine(_bootstrap.HomeFolder, "SaveStates", baseName + "_" + slot + ".mss");
		}

		private static string DecodeCString(byte[]? bytes)
		{
			if(bytes == null || bytes.Length == 0) {
				return "";
			}
			int len = Array.IndexOf(bytes, (byte)0);
			if(len < 0) {
				len = bytes.Length;
			}
			return Encoding.UTF8.GetString(bytes, 0, len);
		}

		private static string ConsoleName(uint consoleType)
		{
			return consoleType switch {
				0 => "snes",
				1 => "gameboy",
				2 => "nes",
				3 => "pcengine",
				4 => "sms",
				5 => "gba",
				6 => "ws",
				_ => "unknown"
			};
		}
	}
}
