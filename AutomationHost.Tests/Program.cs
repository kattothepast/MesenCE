using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Mesen.AutomationHost.Tests
{
	internal static class Program
	{
		private static int _failed;
		private static int _passed;

		private static int Main(string[] args)
		{
			string hostPath = FindHost(args);
			if(!File.Exists(hostPath)) {
				Console.Error.WriteLine("FAIL host_missing: AutomationHost executable not found at " + hostPath);
				return 2;
			}

			string work = Path.Combine(Path.GetTempPath(), "mesence-automation-tests-" + Guid.NewGuid().ToString("N"));
			Directory.CreateDirectory(work);
			try {
				Run("smoke_missing_rom", () => SmokeMissingRom(hostPath, Path.Combine(work, "home-smoke")));
				string romA = SnesTestRom.Write(Path.Combine(work, "roms"), "auto_a.sfc", "MESENCE AUTO A");
				string romB = SnesTestRom.Write(Path.Combine(work, "roms"), "auto_b.sfc", "MESENCE AUTO B");
				Run("snes_fixture", () => SnesFixture(hostPath, Path.Combine(work, "home-snes"), romA, romB));
				Run("snes_debug", () => SnesDebug(hostPath, Path.Combine(work, "home-debug"), romA));
				Run("snes_log_only_nmi_frame_advance", () => SnesLogOnlyNmiFrameAdvance(hostPath, Path.Combine(work, "home-log-only"), romA));
				Run("snes_filter_miss_frame_advance", () => SnesFilterMissFrameAdvance(hostPath, Path.Combine(work, "home-filter-miss"), romA));
				Run("snes_exact_nmi_frame_advance", () => SnesExactNmiFrameAdvance(hostPath, Path.Combine(work, "home-exact-nmi"), romA));
				Run("snes_frame_end_breakpoint_continue", () => SnesFrameEndBreakpointContinue(hostPath, Path.Combine(work, "home-frame-end"), romA));
				Run("snes_step_with_log_only_breakpoint", () => SnesStepWithLogOnlyBreakpoint(hostPath, Path.Combine(work, "home-step-log-only"), romA));
				Run("snes_step_after_frame_advance", () => SnesStepAfterFrameAdvance(hostPath, Path.Combine(work, "home-step-after-advance"), romA));
				Run("snes_rewind_status", () => SnesRewindStatus(hostPath, Path.Combine(work, "home-rewind-status"), romA));
				Run("snes_step_back", () => SnesStepBack(hostPath, Path.Combine(work, "home-step-back"), romA));
				Run("snes_rewind_commit", () => SnesRewindCommit(hostPath, Path.Combine(work, "home-rewind-commit"), romA));
				Run("snes_rewind_rejects_missing_history", () => SnesRewindRejectsMissingHistory(hostPath, Path.Combine(work, "home-rewind-missing"), romA));
				Run("snes_rewind_history_clears_on_reset_and_load", () => SnesRewindHistoryClearsOnResetAndLoad(hostPath, Path.Combine(work, "home-rewind-clear"), romA));
				Run("snes_missing_features", () => SnesMissingFeatures(hostPath, Path.Combine(work, "home-missing"), romA));
				string? alttpEnv = Environment.GetEnvironmentVariable("MESEN_TEST_ROM");
				string alttp = !string.IsNullOrWhiteSpace(alttpEnv)
					? alttpEnv
					: @"C:\Users\cody\Projects\alttpr-baserom\alttp_rando.sfc";
				if(File.Exists(alttp)) {
					Run("alttp_boot_smoke", () => AlttpSmoke(hostPath, Path.Combine(work, "home-alttp"), alttp));
				} else {
					Console.WriteLine("SKIP alttp_boot_smoke: ROM not found");
				}
			} finally {
				try { Directory.Delete(work, true); } catch { }
			}

			Console.WriteLine($"Passed: {_passed}  Failed: {_failed}");
			return _failed == 0 ? 0 : 1;
		}

		private static void Run(string name, Action test)
		{
			try {
				test();
				_passed++;
				Console.WriteLine("PASS " + name);
			} catch(Exception ex) {
				_failed++;
				Console.WriteLine("FAIL " + name + ": " + ex.Message);
			}
		}

		private static void SmokeMissingRom(string hostPath, string home)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			JsonElement ping = client.Call("ping");
			Assert(ping.GetProperty("pong").GetBoolean(), "ping should succeed without a ROM");
			Assert(ping.GetProperty("protocol_version").GetInt32() == 2, "ping should advertise protocol v2");

			JsonElement info = client.Call("get_info");
			Assert(!info.GetProperty("running").GetBoolean(), "host should start with no ROM");

			HostError error = client.CallError("load_rom", new Dictionary<string, object?> { ["path"] = Path.Combine(home, "missing.sfc") });
			Assert(error.Code == "rom_not_found" || error.Code == "load_failed", "missing ROM should fail clearly, got " + error.Code);

			HostError noRom = client.CallError("frame_advance", new Dictionary<string, object?> { ["count"] = 1 });
			Assert(noRom.Code == "no_rom", "frame_advance without ROM should be no_rom");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesFixture(string hostPath, string home, string romA, string romB)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			JsonElement loaded = client.Call("load_rom", new Dictionary<string, object?> { ["path"] = romA });
			Assert(loaded.GetProperty("running").GetBoolean(), "ROM should be running");
			Assert(loaded.GetProperty("paused").GetBoolean(), "ROM should start paused");

			uint idleStart = loaded.GetProperty("frame_count").GetUInt32();
			Thread.Sleep(250);
			JsonElement idle = client.Call("get_info");
			Assert(idle.GetProperty("frame_count").GetUInt32() == idleStart, "idle pause must not advance frames");

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 12 });
			Assert(advanced.GetProperty("frames_advanced").GetUInt32() == 12, "frame_advance count must be exact, got " + advanced.GetProperty("frames_advanced").GetUInt32());
			Assert(advanced.GetProperty("paused").GetBoolean(), "frame_advance must leave the emulator paused");
			Assert(!advanced.GetProperty("debugger_break").GetBoolean(), "frame_advance should not report a debugger break for PauseOnNextFrame");

			JsonElement infoAfterAdvance = client.Call("get_info");
			Assert(infoAfterAdvance.GetProperty("master_clock").GetUInt64() > 0, "master_clock should be reported after frames");
			Assert(infoAfterAdvance.GetProperty("domains").GetArrayLength() > 0, "loaded console should advertise memory domains");
			bool hasWorkRam = false;
			foreach(JsonElement domain in infoAfterAdvance.GetProperty("domains").EnumerateArray()) {
				if(string.Equals(domain.GetString(), "snesWorkRam", StringComparison.OrdinalIgnoreCase)) {
					hasWorkRam = true;
				}
			}
			Assert(hasWorkRam, "SNES domains should include snesWorkRam");

			ulong pausedClock = infoAfterAdvance.GetProperty("master_clock").GetUInt64();
			JsonElement pausedReadA = client.Call("read_range", new Dictionary<string, object?> {
				["domain"] = "snesWorkRam",
				["address"] = 0x10,
				["length"] = 2
			});
			Thread.Sleep(150);
			JsonElement pausedInfo = client.Call("get_info");
			Assert(pausedInfo.GetProperty("paused").GetBoolean(), "idle hold must remain paused");
			JsonElement pausedReadB = client.Call("read_range", new Dictionary<string, object?> {
				["domain"] = "snesWorkRam",
				["address"] = 0x10,
				["length"] = 2
			});
			Assert(pausedReadA.GetProperty("data").GetString() == pausedReadB.GetProperty("data").GetString(), "paused reads must stay stable");
			Assert(pausedInfo.GetProperty("master_clock").GetUInt64() == pausedClock, "paused master_clock must stay stable");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2 });
			JsonElement clockAfter = client.Call("get_info");
			Assert(clockAfter.GetProperty("master_clock").GetUInt64() > pausedClock, "master_clock should advance with frames");

			JsonElement shot = client.Call("screenshot");
			byte[] png = Convert.FromBase64String(shot.GetProperty("png_base64").GetString() ?? "");
			Assert(png.Length > 8, "screenshot PNG must be nonempty");
			Assert(png[0] == 0x89 && png[1] == 0x50 && png[2] == 0x4E && png[3] == 0x47, "screenshot must start with PNG magic");
			Assert(shot.GetProperty("width").GetUInt32() == infoAfterAdvance.GetProperty("screen_width").GetUInt32(), "screenshot width must match visible screen_width");
			Assert(shot.GetProperty("height").GetUInt32() == infoAfterAdvance.GetProperty("screen_height").GetUInt32(), "screenshot height must match visible screen_height");

			JsonElement hash = client.Call("frame_hash");
			Assert(!string.IsNullOrWhiteSpace(hash.GetProperty("hash").GetString()), "frame hash should be present");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8 });
			JsonElement wram = client.Call("read_range", new Dictionary<string, object?> {
				["domain"] = "snesWorkRam",
				["address"] = 0x10,
				["length"] = 2
			});
			byte[] before = Convert.FromBase64String(wram.GetProperty("data").GetString() ?? "");
			Assert(before.Length == 2, "WRAM read should return 2 bytes");
			Assert(before[0] > 0, "NMI handler should increment the WRAM frame counter");

			JsonElement saved = client.Call("mem_state", new Dictionary<string, object?> { ["op"] = "save" });
			string blob = saved.GetProperty("data").GetString() ?? "";
			Assert(blob.Length > 16, "mem_state save should return a blob");

			client.Call("set_input", new Dictionary<string, object?> {
				["port"] = 0,
				["buttons"] = new Dictionary<string, object?> { ["a"] = true }
			});
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 6 });
			JsonElement afterInput = client.Call("read_range", new Dictionary<string, object?> {
				["domain"] = "snesMemory",
				["address"] = 0x4218,
				["length"] = 2
			});
			byte[] inputBytes = Convert.FromBase64String(afterInput.GetProperty("data").GetString() ?? "");
			Assert(inputBytes.Length == 2, "Joypad register read should return $4218-$4219");
			Assert(((inputBytes[0] | inputBytes[1]) & 0x80) != 0, "A button override should be visible in $4218/$4219, got 0x" + inputBytes[0].ToString("X2") + " 0x" + inputBytes[1].ToString("X2"));

			client.Call("mem_state", new Dictionary<string, object?> { ["op"] = "load", ["data"] = blob });
			JsonElement restored = client.Call("read_range", new Dictionary<string, object?> {
				["domain"] = "snesWorkRam",
				["address"] = 0x10,
				["length"] = 2
			});
			byte[] after = Convert.FromBase64String(restored.GetProperty("data").GetString() ?? "");
			Assert(after[0] == before[0] && after[1] == before[1], "save/restore should round-trip WRAM");

			client.Call("load_rom", new Dictionary<string, object?> { ["path"] = romB });
			HostError wrong = client.CallError("mem_state", new Dictionary<string, object?> { ["op"] = "load", ["data"] = blob });
			Assert(wrong.Code == "invalid_state", "wrong-ROM state should be rejected, got " + wrong.Code);

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesDebug(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8 });

			JsonElement regs = client.Call("get_registers");
			Assert(regs.GetProperty("registers").GetProperty("PC").GetUInt32() > 0, "PC should be readable");

			JsonElement disasm = client.Call("disassemble", new Dictionary<string, object?> { ["address"] = 0x8030, ["count"] = 2 });
			string text = disasm.GetProperty("instructions")[0].GetProperty("disasm").GetString() ?? "";
			Assert(text.IndexOf("WAI", StringComparison.OrdinalIgnoreCase) >= 0, "WAI loop should disassemble, got " + text);

			JsonElement added = client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "exec",
				["address"] = 0x8030,
				["pause_on_hit"] = true,
				["pause_mode"] = "frame_end",
				["name"] = "wai"
			});
			Assert(!string.IsNullOrWhiteSpace(added.GetProperty("id").GetString()), "breakpoint id");

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4 });
			Assert(advanced.GetProperty("paused").GetBoolean(), "frame-end breakpoint should leave the host paused");

			JsonElement hits = client.Call("get_breakpoint_hits", new Dictionary<string, object?> { ["clear"] = true });
			Assert(hits.GetProperty("hits").GetArrayLength() > 0, "expected breakpoint hits");
			string stopKind = hits.GetProperty("hits")[0].GetProperty("stop_kind").GetString() ?? "";
			Assert(stopKind == "frame_end" || stopKind == "exact" || stopKind == "none", "stop_kind should be reported, got " + stopKind);
			Assert(hits.GetProperty("hits")[0].GetProperty("master_clock").GetUInt64() > 0, "breakpoint hits must include master_clock");
			Assert(hits.GetProperty("hits")[0].TryGetProperty("cycle", out _), "breakpoint hits must include cycle");
			Assert(hits.GetProperty("hits")[0].TryGetProperty("scanline", out _), "breakpoint hits must include scanline");

			JsonElement layers = client.Call("layers_get");
			Assert(layers.GetProperty("layers").GetProperty("bg1").GetBoolean(), "bg1 should start enabled");
			client.Call("layers_set", new Dictionary<string, object?> {
				["layers"] = new Dictionary<string, object?> { ["bg1"] = false }
			});
			JsonElement layersAfter = client.Call("layers_get");
			Assert(!layersAfter.GetProperty("layers").GetProperty("bg1").GetBoolean(), "bg1 should disable");

			JsonElement speed = client.Call("get_speed");
			Assert(speed.GetProperty("frameskip").GetUInt32() == 0, "default frameskip must stay 0");
			HostError skip = client.CallError("set_speed", new Dictionary<string, object?> { ["frameskip"] = 1 });
			Assert(skip.Code == "unsupported", "frameskip > 0 must be rejected, got " + skip.Code);

			JsonElement movie = client.Call("movie_status");
			Assert(!movie.GetProperty("playing").GetBoolean(), "movie should not be playing");

			client.Call("remove_breakpoint", new Dictionary<string, object?> { ["all"] = true });

			JsonElement stepped = client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 1 });
			Assert(stepped.GetProperty("status").GetProperty("paused").GetBoolean(), "step should leave the emulator paused");

			JsonElement eval = client.Call("eval", new Dictionary<string, object?> { ["expression"] = "pc" });
			Assert(eval.TryGetProperty("result_type", out _), "eval should return result_type");

			JsonElement stack = client.Call("callstack");
			Assert(stack.TryGetProperty("frames", out _), "callstack should return frames");

			JsonElement cpu = client.Call("get_cpu_state");
			Assert(cpu.GetProperty("registers").GetProperty("PC").GetUInt32() > 0, "cpu state PC should be readable");

			JsonElement ppu = client.Call("get_ppu_state");
			Assert(ppu.TryGetProperty("scanline", out _), "ppu state should include scanline");

			client.Call("trace", new Dictionary<string, object?> { ["action"] = "start" });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2 });
			JsonElement trace = client.Call("trace", new Dictionary<string, object?> { ["action"] = "read", ["limit"] = 10, ["offset"] = 0 });
			Assert(trace.TryGetProperty("rows", out _), "trace read should return rows");
			client.Call("trace", new Dictionary<string, object?> { ["action"] = "stop" });
			client.Call("trace", new Dictionary<string, object?> { ["action"] = "clear" });

			client.Call("freeze", new Dictionary<string, object?> { ["action"] = "freeze", ["address"] = 0x10, ["length"] = 1 });
			JsonElement frozen = client.Call("freeze", new Dictionary<string, object?> { ["action"] = "list", ["address"] = 0x10, ["length"] = 1 });
			Assert(frozen.TryGetProperty("count", out _), "freeze list should report count");
			client.Call("freeze", new Dictionary<string, object?> { ["action"] = "unfreeze", ["address"] = 0x10, ["length"] = 1 });

			JsonElement counts = client.Call("access_counts", new Dictionary<string, object?> {
				["action"] = "get",
				["domain"] = "snesWorkRam",
				["address"] = 0,
				["length"] = 8
			});
			Assert(counts.GetProperty("counts").GetArrayLength() > 0, "access counts should return rows");
			client.Call("access_counts", new Dictionary<string, object?> { ["action"] = "reset" });

			JsonElement cdl = client.Call("cdl", new Dictionary<string, object?> { ["action"] = "stats", ["domain"] = "snesPrgRom" });
			Assert(cdl.TryGetProperty("total_bytes", out _), "cdl stats should include total_bytes");

			client.Call("labels", new Dictionary<string, object?> {
				["action"] = "set",
				["address"] = 0x8030,
				["domain"] = "snesMemory",
				["label"] = "wai_loop"
			});
			JsonElement label = client.Call("labels", new Dictionary<string, object?> {
				["action"] = "lookup",
				["address"] = 0x8030,
				["domain"] = "snesMemory"
			});
			Assert(label.GetProperty("found").GetBoolean(), "label lookup should find the set label");
			client.Call("labels", new Dictionary<string, object?> { ["action"] = "clear" });

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SettleSnes(HostClient client, string rom)
		{
			client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			JsonElement settled = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8, ["timeout_ms"] = 5000 });
			Assert(settled.GetProperty("frames_advanced").GetUInt32() == 8, "settle frame_advance must complete 8 frames");
			Assert(settled.GetProperty("paused").GetBoolean(), "settle frame_advance must leave the emulator paused");
		}

		private static void SnesLogOnlyNmiFrameAdvance(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "exec",
				["address"] = 0x8100,
				["pause_on_hit"] = false,
				["name"] = "nmi_log"
			});

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });
			Assert(advanced.GetProperty("frames_advanced").GetUInt32() == 4, "log-only NMI breakpoint must still advance 4 frames, got " + advanced.GetProperty("frames_advanced").GetUInt32());
			Assert(advanced.GetProperty("paused").GetBoolean(), "log-only frame_advance must leave the emulator paused");
			Assert(!advanced.GetProperty("debugger_break").GetBoolean(), "log-only hits must not report a debugger break");
			JsonElement ppu = client.Call("get_ppu_state");
			Assert(ppu.GetProperty("scanline").GetUInt32() == 240, "log-only frame_advance must stop at scanline 240, got " + ppu.GetProperty("scanline").GetUInt32());

			JsonElement hits = client.Call("get_breakpoint_hits", new Dictionary<string, object?> { ["clear"] = true });
			Assert(hits.GetProperty("hits").GetArrayLength() > 0, "log-only NMI breakpoint should record hits");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesFilterMissFrameAdvance(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "write",
				["address"] = 0x10,
				["pause_on_hit"] = true,
				["value"] = 0xFF,
				["op"] = "eq",
				["name"] = "wram_never"
			});

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });
			Assert(advanced.GetProperty("frames_advanced").GetUInt32() == 4, "filter-miss breakpoint must still advance 4 frames, got " + advanced.GetProperty("frames_advanced").GetUInt32());
			Assert(advanced.GetProperty("paused").GetBoolean(), "filter-miss frame_advance must leave the emulator paused");
			Assert(!advanced.GetProperty("debugger_break").GetBoolean(), "filter-miss hits must not report a debugger break");

			JsonElement hits = client.Call("get_breakpoint_hits", new Dictionary<string, object?> { ["clear"] = true });
			Assert(hits.GetProperty("hits").GetArrayLength() == 0, "filter-miss breakpoint should record no hits");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesExactNmiFrameAdvance(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);
			uint startFrame = client.Call("get_info").GetProperty("frame_count").GetUInt32();

			client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "exec",
				["address"] = 0x8100,
				["pause_on_hit"] = true,
				["pause_mode"] = "exact",
				["name"] = "nmi_exact"
			});

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });
			uint framesAdvanced = advanced.GetProperty("frames_advanced").GetUInt32();
			Assert(advanced.GetProperty("debugger_break").GetBoolean(), "exact NMI breakpoint must report a debugger break");
			Assert(advanced.GetProperty("paused").GetBoolean(), "exact NMI breakpoint must leave the emulator paused");
			Assert(framesAdvanced < 4, "exact NMI breakpoint must stop before completing all 4 frames, got " + framesAdvanced);
			Assert(advanced.GetProperty("frame_count").GetUInt32() == startFrame + framesAdvanced, "exact stop must report the observed frames_advanced");

			JsonElement hits = client.Call("get_breakpoint_hits", new Dictionary<string, object?> { ["clear"] = true });
			Assert(hits.GetProperty("hits").GetArrayLength() > 0, "exact NMI breakpoint should record a hit");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesFrameEndBreakpointContinue(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "exec",
				["address"] = 0x8100,
				["pause_on_hit"] = true,
				["pause_mode"] = "frame_end",
				["name"] = "nmi_frame_end"
			});

			JsonElement first = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });
			uint firstAdvanced = first.GetProperty("frames_advanced").GetUInt32();
			Assert(first.GetProperty("debugger_break").GetBoolean(), "frame-end breakpoint must report a debugger break");
			Assert(first.GetProperty("paused").GetBoolean(), "frame-end breakpoint must leave the emulator paused");
			Assert(firstAdvanced >= 1, "frame-end breakpoint must finish the hit frame");
			Assert(firstAdvanced < 4, "frame-end breakpoint must stop after the hit frame, got " + firstAdvanced);

			JsonElement hits = client.Call("get_breakpoint_hits", new Dictionary<string, object?> { ["clear"] = true });
			Assert(hits.GetProperty("hits").GetArrayLength() > 0, "frame-end breakpoint should record a hit");

			JsonElement next = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });
			uint nextAdvanced = next.GetProperty("frames_advanced").GetUInt32();
			Assert(next.GetProperty("paused").GetBoolean(), "following frame_advance must leave the emulator paused");
			Assert(nextAdvanced >= 1, "following frame_advance must continue after a frame-end stop, got " + nextAdvanced);

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesStepWithLogOnlyBreakpoint(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			client.Call("add_breakpoint", new Dictionary<string, object?> {
				["type"] = "exec",
				["address"] = 0x8100,
				["pause_on_hit"] = false,
				["name"] = "nmi_log_step"
			});

			JsonElement instruction = client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 1, ["timeout_ms"] = 3000 });
			Assert(instruction.GetProperty("status").GetProperty("paused").GetBoolean(), "instruction step must complete while a log-only breakpoint is armed");

			JsonElement nmi = client.Call("step", new Dictionary<string, object?> { ["type"] = "nmi", ["count"] = 1, ["timeout_ms"] = 3000 });
			Assert(nmi.GetProperty("status").GetProperty("paused").GetBoolean(), "nmi step must complete while a log-only breakpoint is armed");

			JsonElement throughHandler = client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 8, ["timeout_ms"] = 3000 });
			Assert(throughHandler.GetProperty("status").GetProperty("paused").GetBoolean(), "multi-instruction step through the NMI handler must complete while a log-only breakpoint is armed");

			JsonElement continued = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2, ["timeout_ms"] = 5000 });
			Assert(continued.GetProperty("paused").GetBoolean(), "frame_advance after a mid-frame step must complete without runaway");
			Assert(!continued.GetProperty("debugger_break").GetBoolean(), "log-only hits during the following frame_advance must not report a debugger break");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesStepAfterFrameAdvance(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			JsonElement advanced = client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 12, ["timeout_ms"] = 5000 });
			Assert(advanced.GetProperty("frames_advanced").GetUInt32() == 12, "setup frame_advance must complete 12 frames");
			Assert(advanced.GetProperty("paused").GetBoolean(), "setup frame_advance must leave the emulator paused");

			for(int i = 0; i < 8; i++) {
				JsonElement stepped = client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 1, ["timeout_ms"] = 3000 });
				Assert(stepped.GetProperty("status").GetProperty("paused").GetBoolean(), "instruction step after frame_advance must complete and stay paused");
			}

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void AlttpSmoke(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			JsonElement loaded = client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			Assert(loaded.GetProperty("running").GetBoolean(), "ALTTP ROM should load");
			Assert(string.Equals(loaded.GetProperty("console").GetString(), "snes", StringComparison.OrdinalIgnoreCase), "ALTTP should report snes");
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 30 });
			JsonElement info = client.Call("get_info");
			JsonElement shot = client.Call("screenshot");
			Assert(shot.GetProperty("width").GetUInt32() == info.GetProperty("screen_width").GetUInt32(), "ALTTP screenshot width should match visible size");
			Assert(shot.GetProperty("height").GetUInt32() == info.GetProperty("screen_height").GetUInt32(), "ALTTP screenshot height should match visible size");
			Assert(info.GetProperty("master_clock").GetUInt64() > 0, "ALTTP master_clock should advance");

			JsonElement events = client.Call("events", new Dictionary<string, object?> { ["action"] = "snapshot" });
			Assert(events.GetProperty("count").GetUInt32() > 0, "ALTTP event snapshot should return events");
			JsonElement sprites = client.Call("ppu_view", new Dictionary<string, object?> { ["kind"] = "sprites", ["limit"] = 8 });
			Assert(sprites.TryGetProperty("total", out _), "ALTTP sprites summary should include total");
			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesRewindStatus(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			JsonElement loaded = client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			Assert(loaded.GetProperty("capabilities").GetProperty("step_back").GetBoolean(), "loaded SNES should advertise step_back");
			Assert(loaded.GetProperty("capabilities").GetProperty("rewind").GetBoolean(), "loaded SNES should advertise rewind");
			Assert(loaded.GetProperty("rewind").GetProperty("enabled").GetBoolean(), "rewind should be enabled after load_rom");
			Assert(loaded.GetProperty("rewind").GetProperty("buffer_mb").GetUInt32() == 64, "rewind buffer should be pinned to 64 MB");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8, ["timeout_ms"] = 5000 });
			JsonElement info = client.Call("get_info");
			Assert(info.GetProperty("rewind").GetProperty("history_frames").GetUInt32() >= 8, "rewind history should cover the advanced frames");
			Assert(info.GetProperty("paused").GetBoolean(), "status check must leave the emulator paused");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesStepBack(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			JsonElement first = client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 1, ["timeout_ms"] = 3000 });
			Assert(first.GetProperty("status").GetProperty("paused").GetBoolean(), "setup instruction step must pause");
			JsonElement afterFirst = client.Call("get_registers");
			uint pcAfterFirst = afterFirst.GetProperty("registers").GetProperty("PC").GetUInt32();
			ulong clockAfterFirst = client.Call("get_info").GetProperty("master_clock").GetUInt64();

			client.Call("step", new Dictionary<string, object?> { ["type"] = "instruction", ["count"] = 1, ["timeout_ms"] = 3000 });
			ulong clockAfterSecond = client.Call("get_info").GetProperty("master_clock").GetUInt64();
			Assert(clockAfterSecond > clockAfterFirst, "second instruction step must advance the master clock");
			JsonElement backed = client.Call("step", new Dictionary<string, object?> {
				["type"] = "back_instruction",
				["count"] = 1,
				["timeout_ms"] = 15000
			});
			Assert(backed.GetProperty("status").GetProperty("paused").GetBoolean(), "back_instruction must leave the emulator paused");
			Assert(string.Equals(backed.GetProperty("status").GetProperty("stop").GetProperty("reason").GetString(), "step", StringComparison.Ordinal), "back_instruction stop reason should be step");
			JsonElement afterBack = client.Call("get_registers");
			Assert(afterBack.GetProperty("registers").GetProperty("PC").GetUInt32() == pcAfterFirst, "back_instruction should restore the previous instruction PC");
			Assert(client.Call("get_info").GetProperty("master_clock").GetUInt64() == clockAfterFirst, "back_instruction should restore the previous master clock");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2, ["timeout_ms"] = 5000 });
			JsonElement afterAdvance = client.Call("get_info");
			JsonElement backFrame = client.Call("step", new Dictionary<string, object?> {
				["type"] = "back_frame",
				["count"] = 1,
				["timeout_ms"] = 15000
			});
			Assert(backFrame.GetProperty("status").GetProperty("paused").GetBoolean(), "back_frame must leave the emulator paused");
			JsonElement afterBackFrame = client.Call("get_info");
			Assert(afterBackFrame.GetProperty("frame_count").GetUInt32() < afterAdvance.GetProperty("frame_count").GetUInt32(), "back_frame should move the frame counter backward");
			Assert(afterBackFrame.GetProperty("master_clock").GetUInt64() < afterAdvance.GetProperty("master_clock").GetUInt64(), "back_frame should reduce the master clock");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesRewindCommit(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);

			JsonElement checkpoint = client.Call("get_info");
			uint checkpointFrame = checkpoint.GetProperty("frame_count").GetUInt32();
			ulong checkpointClock = checkpoint.GetProperty("master_clock").GetUInt64();
			JsonElement checkpointHash = client.Call("frame_hash");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 6, ["timeout_ms"] = 5000 });
			JsonElement later = client.Call("get_info");
			Assert(later.GetProperty("frame_count").GetUInt32() == checkpointFrame + 6, "setup must advance 6 frames past the checkpoint");

			JsonElement rewound = client.Call("rewind", new Dictionary<string, object?> { ["frames"] = 6, ["timeout_ms"] = 20000 });
			Assert(rewound.GetProperty("frames_rewound").GetUInt32() == 6, "rewind should report the requested frame count");
			Assert(rewound.GetProperty("status").GetProperty("paused").GetBoolean(), "rewind must leave the emulator paused");
			Assert(string.Equals(rewound.GetProperty("status").GetProperty("stop").GetProperty("reason").GetString(), "rewind", StringComparison.Ordinal), "rewind stop reason should be rewind");

			JsonElement restored = client.Call("get_info");
			Assert(restored.GetProperty("frame_count").GetUInt32() == checkpointFrame, "rewind should restore the checkpoint frame, got " + restored.GetProperty("frame_count").GetUInt32());
			Assert(restored.GetProperty("master_clock").GetUInt64() == checkpointClock, "rewind should restore the checkpoint master clock");
			JsonElement restoredHash = client.Call("frame_hash");
			Assert(string.Equals(restoredHash.GetProperty("hash").GetString(), checkpointHash.GetProperty("hash").GetString(), StringComparison.OrdinalIgnoreCase), "rewind should restore the checkpoint frame hash");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2, ["timeout_ms"] = 5000 });
			JsonElement continued = client.Call("get_info");
			Assert(continued.GetProperty("frame_count").GetUInt32() == checkpointFrame + 2, "frame_advance after rewind must continue from the restored frame");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesRewindRejectsMissingHistory(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 2, ["timeout_ms"] = 5000 });
			JsonElement before = client.Call("get_info");
			uint frameBefore = before.GetProperty("frame_count").GetUInt32();
			ulong clockBefore = before.GetProperty("master_clock").GetUInt64();

			HostError missing = client.CallError("rewind", new Dictionary<string, object?> { ["frames"] = 50, ["timeout_ms"] = 5000 });
			Assert(missing.Code == "no_history", "rewind past recorded history must fail closed with no_history, got " + missing.Code);

			JsonElement after = client.Call("get_info");
			Assert(after.GetProperty("frame_count").GetUInt32() == frameBefore, "failed rewind must not change the frame counter");
			Assert(after.GetProperty("master_clock").GetUInt64() == clockBefore, "failed rewind must not change the master clock");
			Assert(after.GetProperty("paused").GetBoolean(), "failed rewind must leave the emulator paused");

			client.Call("unpause");
			HostError running = client.CallError("rewind", new Dictionary<string, object?> { ["frames"] = 1, ["timeout_ms"] = 5000 });
			Assert(running.Code == "not_paused", "rewind while running must fail with not_paused, got " + running.Code);
			client.Call("pause");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesRewindHistoryClearsOnResetAndLoad(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			SettleSnes(client, rom);
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8, ["timeout_ms"] = 5000 });
			JsonElement saved = client.Call("mem_state", new Dictionary<string, object?> { ["op"] = "save" });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4, ["timeout_ms"] = 5000 });

			client.Call("mem_state", new Dictionary<string, object?> {
				["op"] = "load",
				["data"] = saved.GetProperty("data").GetString()
			});
			JsonElement afterLoad = client.Call("get_info");
			HostError loadRewind = client.CallError("rewind", new Dictionary<string, object?> { ["frames"] = 1, ["timeout_ms"] = 5000 });
			Assert(loadRewind.Code == "no_history", "rewind after load_state must fail closed until new frames are recorded, got " + loadRewind.Code);
			JsonElement stillLoaded = client.Call("get_info");
			Assert(stillLoaded.GetProperty("frame_count").GetUInt32() == afterLoad.GetProperty("frame_count").GetUInt32(), "failed rewind after load_state must not change the frame");

			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 6, ["timeout_ms"] = 5000 });
			client.Call("reset");
			JsonElement afterReset = client.Call("get_info");
			HostError resetRewind = client.CallError("rewind", new Dictionary<string, object?> { ["frames"] = 1, ["timeout_ms"] = 5000 });
			Assert(resetRewind.Code == "no_history", "rewind after reset must fail closed until new frames are recorded, got " + resetRewind.Code);
			JsonElement stillReset = client.Call("get_info");
			Assert(stillReset.GetProperty("frame_count").GetUInt32() == afterReset.GetProperty("frame_count").GetUInt32(), "failed rewind after reset must not change the frame");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static void SnesMissingFeatures(string hostPath, string home, string rom)
		{
			using HostClient client = HostClient.Start(hostPath, home);
			client.Call("load_rom", new Dictionary<string, object?> { ["path"] = rom });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 8 });

			JsonElement snap = client.Call("events", new Dictionary<string, object?> { ["action"] = "snapshot" });
			Assert(snap.GetProperty("count").GetUInt32() > 0, "event snapshot should return at least one event after frames run");
			JsonElement listed = client.Call("events", new Dictionary<string, object?> { ["action"] = "list", ["limit"] = 10, ["offset"] = 0 });
			Assert(listed.GetProperty("events").GetArrayLength() > 0, "event list should return compact rows");
			Assert(listed.GetProperty("events")[0].TryGetProperty("type", out _), "event rows include type");
			Assert(listed.GetProperty("events")[0].TryGetProperty("scanline", out _), "event rows include scanline");
			Assert(listed.GetProperty("events")[0].TryGetProperty("cycle", out _), "event rows include cycle");

			JsonElement palette = client.Call("ppu_view", new Dictionary<string, object?> { ["kind"] = "palette" });
			Assert(palette.GetProperty("cgram_size").GetUInt32() == 512, "SNES palette dump should be CGRAM-sized, got " + palette.GetProperty("cgram_size").GetUInt32());
			byte[] cgram = Convert.FromBase64String(palette.GetProperty("cgram").GetString() ?? "");
			Assert(cgram.Length == 512, "SNES CGRAM dump should be 512 bytes");
			JsonElement sprites = client.Call("ppu_view", new Dictionary<string, object?> { ["kind"] = "sprites", ["limit"] = 8 });
			Assert(sprites.GetProperty("total").GetUInt32() == 128, "SNES sprite dump should report 128 sprites");

			JsonElement assembled = client.Call("assemble", new Dictionary<string, object?> {
				["code"] = "NOP",
				["address"] = 0x8000
			});
			Assert(assembled.GetProperty("ok").GetBoolean(), "NOP should assemble");
			Assert(assembled.GetProperty("bytes")[0].GetByte() == 0xEA, "NOP should assemble to EA");

			JsonElement converted = client.Call("cheats", new Dictionary<string, object?> {
				["action"] = "convert",
				["type"] = "snes_pro_action_replay",
				["code"] = "7E0010FF"
			});
			Assert(converted.GetProperty("ok").GetBoolean(), "PAR cheat should convert");
			Assert(converted.GetProperty("address").GetUInt32() == 0x10, "WRAM PAR address should be domain-relative 0x10");

			JsonElement set = client.Call("cheats", new Dictionary<string, object?> {
				["action"] = "set",
				["cheats"] = new object[] {
					new Dictionary<string, object?> { ["type"] = "snes_pro_action_replay", ["code"] = "7E0010FF" }
				}
			});
			Assert(set.GetProperty("count").GetUInt32() == 1, "cheat set should apply one code");
			Assert(set.TryGetProperty("status", out _), "cheat set should return status");
			JsonElement listedCheats = client.Call("cheats", new Dictionary<string, object?> { ["action"] = "list" });
			Assert(listedCheats.GetProperty("count").GetUInt32() == 1, "cheat list should remember the applied code");
			JsonElement cleared = client.Call("cheats", new Dictionary<string, object?> { ["action"] = "clear" });
			Assert(cleared.GetProperty("count").GetUInt32() == 0, "cheat clear should empty the list");
			Assert(cleared.TryGetProperty("status", out _), "cheat clear should return status");

			client.Call("profiler", new Dictionary<string, object?> { ["action"] = "reset" });
			client.Call("frame_advance", new Dictionary<string, object?> { ["count"] = 4 });
			JsonElement profiler = client.Call("profiler", new Dictionary<string, object?> { ["action"] = "get", ["limit"] = 20, ["offset"] = 0 });
			Assert(profiler.TryGetProperty("rows", out _), "profiler get should return rows");
			Assert(profiler.TryGetProperty("cpu_usage", out _), "profiler get should include cpu_usage");

			client.ShutdownAndWait(TimeSpan.FromSeconds(8));
		}

		private static string FindHost(string[] args)
		{
			if(args.Length > 0 && File.Exists(args[0])) {
				return Path.GetFullPath(args[0]);
			}
			string? env = Environment.GetEnvironmentVariable("AUTOMATION_HOST");
			if(!string.IsNullOrWhiteSpace(env) && File.Exists(env)) {
				return Path.GetFullPath(env);
			}

			string baseDir = AppContext.BaseDirectory;
			string repoRoot = Path.GetFullPath(Path.Combine(baseDir, "..", "..", "..", ".."));
			string[] hostNames = { "AutomationHost.exe", "AutomationHost" };
			List<string> candidates = new();
			foreach(string name in hostNames) {
				candidates.Add(Path.GetFullPath(Path.Combine(repoRoot, "AutomationHost", "bin", "Release", "net9.0", name)));
				candidates.Add(Path.GetFullPath(Path.Combine(repoRoot, "AutomationHost", "bin", "Debug", "net9.0", name)));
				candidates.Add(Path.GetFullPath(Path.Combine(repoRoot, "bin", "linux-x64", "Release", name)));
				candidates.Add(Path.GetFullPath(Path.Combine(repoRoot, "bin", "linux-x64", "Debug", name)));
				candidates.Add(Path.Combine(baseDir, name));
				candidates.Add(Path.GetFullPath(Path.Combine(repoRoot, name)));
			}
			foreach(string candidate in candidates) {
				if(File.Exists(candidate)) {
					return candidate;
				}
			}
			return candidates[0];
		}

		private static void Assert(bool condition, string message)
		{
			if(!condition) {
				throw new Exception(message);
			}
		}
	}

	internal readonly record struct HostError(string Code, string Message);

	internal sealed class HostClient : IDisposable
	{
		private static readonly TimeSpan DefaultReadTimeout = TimeSpan.FromSeconds(20);

		private readonly Process _process;
		private readonly StreamWriter _stdin;
		private readonly StreamReader _stdout;
		private int _nextId = 1;

		private HostClient(Process process)
		{
			_process = process;
			_stdin = process.StandardInput;
			_stdout = process.StandardOutput;
		}

		public static HostClient Start(string hostPath, string home)
		{
			Directory.CreateDirectory(home);
			ProcessStartInfo psi = new() {
				FileName = hostPath,
				Arguments = "--home \"" + home + "\"",
				UseShellExecute = false,
				RedirectStandardInput = true,
				RedirectStandardOutput = true,
				RedirectStandardError = true,
				CreateNoWindow = true,
				WorkingDirectory = Path.GetDirectoryName(hostPath) ?? Environment.CurrentDirectory
			};
			Process process = Process.Start(psi) ?? throw new Exception("failed to start host");
			process.ErrorDataReceived += (_, e) => {
				if(!string.IsNullOrEmpty(e.Data)) {
					Console.Error.WriteLine("[host] " + e.Data);
				}
			};
			process.BeginErrorReadLine();
			return new HostClient(process);
		}

		public JsonElement Call(string method, Dictionary<string, object?>? parms = null)
		{
			JsonDocument doc = Send(method, parms);
			JsonElement root = doc.RootElement.Clone();
			doc.Dispose();
			if(!root.GetProperty("ok").GetBoolean()) {
				throw new Exception(method + " failed: " + root.GetProperty("error").GetRawText());
			}
			return root.GetProperty("result").Clone();
		}

		public HostError CallError(string method, Dictionary<string, object?>? parms = null)
		{
			JsonDocument doc = Send(method, parms);
			JsonElement root = doc.RootElement;
			if(root.GetProperty("ok").GetBoolean()) {
				throw new Exception(method + " unexpectedly succeeded");
			}
			JsonElement error = root.GetProperty("error");
			HostError result = new(error.GetProperty("code").GetString() ?? "", error.GetProperty("message").GetString() ?? "");
			doc.Dispose();
			return result;
		}

		public void ShutdownAndWait(TimeSpan timeout)
		{
			try {
				Call("shutdown");
			} catch {
				try { _stdin.Close(); } catch { }
			}

			if(!_process.WaitForExit((int)timeout.TotalMilliseconds)) {
				try { _process.Kill(true); } catch { }
				throw new Exception("shutdown was not bounded");
			}
		}

		private JsonDocument Send(string method, Dictionary<string, object?>? parms)
		{
			int id = _nextId++;
			Dictionary<string, object?> request = new() {
				["id"] = id,
				["method"] = method,
				["params"] = parms ?? new Dictionary<string, object?>()
			};
			string line = JsonSerializer.Serialize(request);
			_stdin.WriteLine(line);
			_stdin.Flush();

			string? response = ReadLineWithDeadline(method, ReadTimeoutFor(parms));
			if(response == null) {
				throw new Exception("host closed stdout while waiting for " + method);
			}
			if(response.Length == 0 || response[0] != '{') {
				throw new Exception("non-protocol stdout: " + response);
			}

			JsonDocument doc = JsonDocument.Parse(response);
			if(!doc.RootElement.TryGetProperty("id", out JsonElement responseId) || !IdsMatch(responseId, id)) {
				string got = doc.RootElement.TryGetProperty("id", out JsonElement rawId) ? rawId.GetRawText() : "<missing>";
				doc.Dispose();
				throw new Exception(method + " response id mismatch: expected " + id + ", got " + got);
			}
			return doc;
		}

		private static TimeSpan ReadTimeoutFor(Dictionary<string, object?>? parms)
		{
			if(parms != null && parms.TryGetValue("timeout_ms", out object? timeoutObj) && timeoutObj != null) {
				uint timeoutMs = Convert.ToUInt32(timeoutObj);
				return TimeSpan.FromMilliseconds(timeoutMs + 8000);
			}
			return DefaultReadTimeout;
		}

		private string? ReadLineWithDeadline(string method, TimeSpan timeout)
		{
			Task<string?> read = Task.Run(() => _stdout.ReadLine());
			if(!read.Wait(timeout)) {
				try { _process.Kill(true); } catch { }
				throw new Exception(method + " stdout read exceeded " + (int)timeout.TotalMilliseconds + "ms");
			}
			return read.Result;
		}

		private static bool IdsMatch(JsonElement responseId, int expected)
		{
			if(responseId.ValueKind == JsonValueKind.Number && responseId.TryGetInt32(out int numeric)) {
				return numeric == expected;
			}
			if(responseId.ValueKind == JsonValueKind.String) {
				return string.Equals(responseId.GetString(), expected.ToString(), StringComparison.Ordinal);
			}
			return false;
		}

		public void Dispose()
		{
			try { _stdin.Dispose(); } catch { }
			try {
				if(!_process.HasExited) {
					_process.Kill(true);
					_process.WaitForExit(2000);
				}
			} catch { }
			_process.Dispose();
		}
	}
}
