using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;

namespace Mesen.AutomationHost.Native
{
	internal static class NativeApi
	{
		public const string DllName = "MesenCore";

		static NativeApi()
		{
			NativeLibrary.SetDllImportResolver(typeof(NativeApi).Assembly, Resolve);
		}

		private static IntPtr Resolve(string libraryName, Assembly assembly, DllImportSearchPath? searchPath)
		{
			if(!string.Equals(libraryName, DllName, StringComparison.OrdinalIgnoreCase) &&
				!string.Equals(libraryName, DllName + ".dll", StringComparison.OrdinalIgnoreCase) &&
				!string.Equals(libraryName, DllName + ".so", StringComparison.OrdinalIgnoreCase) &&
				!string.Equals(libraryName, "lib" + DllName + ".so", StringComparison.OrdinalIgnoreCase)) {
				return IntPtr.Zero;
			}

			foreach(string candidate in GetCoreCandidates()) {
				if(!string.IsNullOrWhiteSpace(candidate) && File.Exists(candidate) && NativeLibrary.TryLoad(candidate, out IntPtr handle)) {
					return handle;
				}
			}

			return IntPtr.Zero;
		}

		private static string[] GetCoreCandidates()
		{
			string baseDir = AppContext.BaseDirectory;
			string? env = Environment.GetEnvironmentVariable("MESEN_CORE_PATH");
			string repoRoot = Path.GetFullPath(Path.Combine(baseDir, "..", "..", "..", ".."));
			List<string> candidates = new();
			if(!string.IsNullOrWhiteSpace(env) && File.Exists(env)) {
				candidates.Add(env);
			}

			if(OperatingSystem.IsWindows()) {
				candidates.Add(Path.Combine(baseDir, "MesenCore.dll"));
				candidates.Add(Path.Combine(repoRoot, "bin", "win-x64", "Release", "MesenCore.dll"));
				candidates.Add(Path.Combine(repoRoot, "bin", "win-x64", "Debug", "MesenCore.dll"));
				candidates.Add(Path.GetFullPath(Path.Combine(baseDir, "..", "..", "..", "..", "..", "bin", "win-x64", "Release", "MesenCore.dll")));
			} else {
				candidates.Add(Path.Combine(baseDir, "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "bin", "linux-x64", "Release", "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "bin", "linux-x64", "Debug", "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "InteropDLL", "obj.linux-x64", "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "bin", "linux-arm64", "Release", "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "bin", "linux-arm64", "Debug", "MesenCore.so"));
				candidates.Add(Path.Combine(repoRoot, "InteropDLL", "obj.linux-arm64", "MesenCore.so"));
			}

			return candidates.ToArray();
		}

		[DllImport(DllName)] public static extern void InitDll();
		[DllImport(DllName)] public static extern void InitializeEmu([MarshalAs(UnmanagedType.LPUTF8Str)] string homeFolder, IntPtr windowHandle, IntPtr viewerHandle, [MarshalAs(UnmanagedType.I1)] bool softwareRenderer, [MarshalAs(UnmanagedType.I1)] bool noAudio, [MarshalAs(UnmanagedType.I1)] bool noVideo, [MarshalAs(UnmanagedType.I1)] bool noInput);
		[DllImport(DllName)] public static extern void Release();
		[DllImport(DllName)] public static extern void Stop();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool IsRunning();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool IsPaused();
		[DllImport(DllName)] public static extern void Pause();
		[DllImport(DllName)] public static extern void Resume();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool LoadRom([MarshalAs(UnmanagedType.LPUTF8Str)] string filepath, [MarshalAs(UnmanagedType.LPUTF8Str)] string? patchFile);
		[DllImport(DllName)] public static extern void SetEmulationFlag(EmulationFlags flag, [MarshalAs(UnmanagedType.I1)] bool enabled);
		[DllImport(DllName)] public static extern uint GetMemorySize(MemoryType type);
		[DllImport(DllName, EntryPoint = "GetMemoryValues")] private static extern void GetMemoryValuesWrapper(MemoryType type, uint start, uint end, [In, Out] byte[] buffer);
		[DllImport(DllName)] public static extern void SetMemoryValues(MemoryType type, uint address, [In] byte[] data, int length);
		[DllImport(DllName)] public static extern void SaveState(uint stateIndex);
		[DllImport(DllName)] public static extern void LoadState(uint stateIndex);
		[DllImport(DllName)] public static extern void SaveStateFile([MarshalAs(UnmanagedType.LPUTF8Str)] string filepath);
		[DllImport(DllName)] public static extern void InitializeDebugger();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool IsDebuggerRunning();
		[DllImport(DllName)] public static extern void SetInputOverrides(uint index, DebugControllerState state);

		[DllImport(DllName)] public static extern void AutomationRedirectLogsToStderr();
		[DllImport(DllName)] public static extern void AutomationInit();
		[DllImport(DllName)] public static extern uint AutomationGetApiVersion();
		[DllImport(DllName)] public static extern void AutomationApplyTestSettings();
		[DllImport(DllName)] public static extern void AutomationGetStatus(out AutomationStatus status);
		[DllImport(DllName)] public static extern void AutomationPause();
		[DllImport(DllName)] public static extern void AutomationUnpause();
		[DllImport(DllName)] public static extern void AutomationReset();
		[DllImport(DllName)] public static extern AutomationFrameAdvanceResult AutomationFrameAdvance(uint count, uint timeoutMs);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetFrameHash(IntPtr outHash, uint maxLength, out uint frameIndex);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationCaptureScreenshot([Out] byte[]? pngBuffer, uint maxLength, out AutomationScreenshotInfo info);
		[DllImport(DllName)] public static extern uint AutomationSaveStateBlob([Out] byte[]? buffer, uint bufferSize);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationLoadStateBlob([In] byte[] buffer, uint size);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationLoadStateFile([MarshalAs(UnmanagedType.LPUTF8Str)] string filepath);
		[DllImport(DllName)] public static extern void AutomationSetInput(uint port, DebugControllerState state);
		[DllImport(DllName)] public static extern void AutomationSetInputOnce(uint port, DebugControllerState state);
		[DllImport(DllName)] public static extern void AutomationInvalidateCapture();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetRegisters(out AutomationCpuRegisters regs);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetRegister([MarshalAs(UnmanagedType.LPUTF8Str)] string name, uint value);
		[DllImport(DllName)] public static extern uint AutomationDisassemble(uint address, uint count, [Out] AutomationDisasmLine[] output);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationAddBreakpoint(AutomationBreakpointPolicy policy);
		[DllImport(DllName)] public static extern uint AutomationRemoveBreakpoints([MarshalAs(UnmanagedType.LPUTF8Str)] string? publicId, [MarshalAs(UnmanagedType.I1)] bool all);
		[DllImport(DllName)] public static extern uint AutomationListBreakpoints([Out] AutomationBreakpointPolicy[]? output, uint maxCount);
		[DllImport(DllName)] public static extern uint AutomationGetBreakpointHits([Out] AutomationHitRecord[]? output, uint maxCount, uint clear, out uint dropped);
		[DllImport(DllName)] public static extern uint AutomationBreakpointCount();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetLayers(out AutomationLayerState layers);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetLayers(AutomationLayerState layers);
		[DllImport(DllName)] public static extern void AutomationGetSpeed(out AutomationSpeedState speed);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetSpeed(uint hasPercent, uint percent, uint hasFrameskip, uint frameskip, uint hasUnthrottled, uint unthrottled);
		[DllImport(DllName)] public static extern void AutomationGetTiming(out ulong masterClock, out uint masterClockRate, out uint frameCount);
		[DllImport(DllName)] public static extern void AutomationGetVisibleSize(out uint width, out uint height);
		[DllImport(DllName)] public static extern uint AutomationGetCpuTypes([Out] uint[]? output, uint maxCount);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationStep(uint type, uint count, uint timeoutMs, out uint error);
		[DllImport(DllName)] public static extern void AutomationGetRewindInfo(out AutomationRewindInfo info);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationRewind(uint frames, uint timeoutMs, out uint error);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationEval([MarshalAs(UnmanagedType.LPUTF8Str)] string expression, out long value, out int resultType);
		[DllImport(DllName)] public static extern uint AutomationGetCallstack([Out] uint[]? sources, [Out] uint[]? targets, [Out] uint[]? returns, [Out] uint[]? flags, uint maxCount);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetSnesCpuState(out AutomationCpuRegisters regs);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetSnesCpuState(AutomationCpuRegisters regs);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetSnesPpuState(out uint cycle, out uint scanline, out uint hclock, out uint frameCount, out uint bgMode, out uint forcedBlank, out uint brightness, out uint overscan);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetSnesPpuState(uint hasBgMode, uint bgMode, uint hasForcedBlank, uint forcedBlank, uint hasBrightness, uint brightness);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetTrace(uint enabled);
		[DllImport(DllName)] public static extern uint AutomationGetTrace(IntPtr output, uint rowStride, uint startOffset, uint maxCount, [Out] uint[]? pcs);
		[DllImport(DllName)] public static extern void AutomationClearTrace();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationFreeze(uint start, uint end, uint freeze);
		[DllImport(DllName)] public static extern uint AutomationGetFrozen(uint start, uint length, [Out] byte[]? output);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetAccessCounts(uint memoryType, uint offset, uint length, [Out] uint[]? readCounts, [Out] uint[]? writeCounts, [Out] uint[]? execCounts);
		[DllImport(DllName)] public static extern void AutomationResetAccessCounts();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetCdlStats(uint memoryType, out uint codeBytes, out uint dataBytes, out uint totalBytes, out uint jumpTargets, out uint functions);
		[DllImport(DllName)] public static extern uint AutomationGetCdlData(uint memoryType, uint offset, uint length, [Out] byte[] output);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationSetLabel(uint address, uint memoryType, [MarshalAs(UnmanagedType.LPUTF8Str)] string label, [MarshalAs(UnmanagedType.LPUTF8Str)] string comment);
		[DllImport(DllName)] public static extern void AutomationClearLabels();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetLabel(uint address, uint memoryType, IntPtr outLabel, uint maxLength);
		[DllImport(DllName)] public static extern uint AutomationTakeEventSnapshot(uint forAutoRefresh);
		[DllImport(DllName)] public static extern uint AutomationGetDebugEvents([Out] AutomationDebugEvent[]? output, uint maxCount, uint offset, out uint total);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetEventViewerEvent(ushort scanline, ushort cycle, out AutomationDebugEvent output);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetEventPreview([Out] byte[]? pngBuffer, uint maxLength, out uint pngSize, out uint width, out uint height);
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationGetPpuView(uint kind, uint preview, uint layer, uint start, uint columns, uint rows, uint format, uint paletteIndex, out AutomationPpuViewInfo info, [Out] AutomationSpriteRow[]? sprites, uint maxSprites, [Out] byte[]? cgram, uint maxCgram, [Out] byte[]? pngBuffer, uint maxPng);
		[DllImport(DllName)] public static extern uint AutomationAssemble([MarshalAs(UnmanagedType.LPUTF8Str)] string code, uint startAddress, [Out] short[] output, uint maxCount);
		[DllImport(DllName)] public static extern void AutomationSetCheats([In] AutomationCheatCode[] codes, uint length);
		[DllImport(DllName)] public static extern void AutomationClearCheats();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool AutomationConvertCheat(AutomationCheatCode input, out AutomationInternalCheat output);
		[DllImport(DllName)] public static extern uint AutomationGetProfiler([Out] AutomationProfiledFunction[]? output, uint maxCount, uint offset, out uint total);
		[DllImport(DllName)] public static extern void AutomationResetProfiler();
		[DllImport(DllName)] public static extern int AutomationGetProfilerCpuUsage();
		[DllImport(DllName)] public static extern void MoviePlay([MarshalAs(UnmanagedType.LPUTF8Str)] string filename);
		[DllImport(DllName)] public static extern void MovieStop();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool MoviePlaying();
		[DllImport(DllName)][return: MarshalAs(UnmanagedType.I1)] public static extern bool MovieRecording();
		[DllImport(DllName)] public static extern void MovieRecord(RecordMovieOptions options);

		public static byte[] GetMemoryValues(MemoryType type, uint start, uint end)
		{
			byte[] buffer = new byte[end - start + 1];
			GetMemoryValuesWrapper(type, start, end, buffer);
			return buffer;
		}

		public static string GetFrameHash(out uint frameIndex)
		{
			IntPtr buffer = Marshal.AllocHGlobal(128);
			try {
				if(!AutomationGetFrameHash(buffer, 128, out frameIndex)) {
					frameIndex = 0;
					return "";
				}
				return Marshal.PtrToStringUTF8(buffer) ?? "";
			} finally {
				Marshal.FreeHGlobal(buffer);
			}
		}
	}

	internal enum EmulationFlags : uint
	{
		MaximumSpeed = 0x04,
		ConsoleMode = 0x10,
		OutputToStdout = 0x40
	}

	internal enum MemoryType
	{
		SnesMemory,
		SpcMemory,
		Sa1Memory,
		NecDspMemory,
		GsuMemory,
		Cx4Memory,
		St018Memory,
		GameboyMemory,
		NesMemory,
		NesPpuMemory,
		PceMemory,
		SmsMemory,
		GbaMemory,
		WsMemory,
		SnesPrgRom,
		SnesWorkRam,
		SnesSaveRam,
		SnesVideoRam,
		SnesSpriteRam,
		SnesCgRam,
		SnesRegister,
		SpcRam,
		SpcRom,
		SpcDspRegisters,
		DspProgramRom,
		DspDataRom,
		DspDataRam,
		Sa1InternalRam,
		GsuWorkRam,
		Cx4DataRam,
		BsxPsRam,
		BsxMemoryPack,
		St018PrgRom,
		St018DataRom,
		St018WorkRam,
		SufamiTurboFirmware,
		SufamiTurboSecondCart,
		SufamiTurboSecondCartRam,
		GbPrgRom,
		GbWorkRam,
		GbCartRam,
		GbHighRam,
		GbBootRom,
		GbVideoRam,
		GbSpriteRam,
		GbBgPaletteRam,
		GbObjPaletteRam,
		NesPrgRom,
		NesInternalRam,
		NesWorkRam,
		NesSaveRam,
		NesNametableRam,
		NesMapperRam,
		NesSpriteRam,
		NesSecondarySpriteRam,
		NesPaletteRam,
		NesChrRam,
		NesChrRom,
		PcePrgRom,
		PceWorkRam,
		PceSaveRam,
		PceCdromRam,
		PceCardRam,
		PceAdpcmRam,
		PceArcadeCardRam,
		PceVideoRam,
		PceVideoRamVdc2,
		PceSpriteRam,
		PceSpriteRamVdc2,
		PcePaletteRam,
		SmsPrgRom,
		SmsWorkRam,
		SmsCartRam,
		SmsBootRom,
		SmsVideoRam,
		SmsPaletteRam,
		SmsPort,
		GbaPrgRom,
		GbaBootRom,
		GbaSaveRam,
		GbaIntWorkRam,
		GbaExtWorkRam,
		GbaVideoRam,
		GbaSpriteRam,
		GbaPaletteRam,
		WsPrgRom,
		WsWorkRam,
		WsCartRam,
		WsCartEeprom,
		WsBootRom,
		WsInternalEeprom,
		WsPort,
		None
	}

	internal enum CpuType : byte
	{
		Snes,
		Spc,
		NecDsp,
		Sa1,
		Gsu,
		Cx4,
		St018,
		Gameboy,
		Nes,
		Pce,
		Sms,
		Gba,
		Ws
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct DebugControllerState
	{
		[MarshalAs(UnmanagedType.I1)] public bool A;
		[MarshalAs(UnmanagedType.I1)] public bool B;
		[MarshalAs(UnmanagedType.I1)] public bool X;
		[MarshalAs(UnmanagedType.I1)] public bool Y;
		[MarshalAs(UnmanagedType.I1)] public bool L;
		[MarshalAs(UnmanagedType.I1)] public bool R;
		[MarshalAs(UnmanagedType.I1)] public bool U;
		[MarshalAs(UnmanagedType.I1)] public bool D;
		[MarshalAs(UnmanagedType.I1)] public bool Up;
		[MarshalAs(UnmanagedType.I1)] public bool Down;
		[MarshalAs(UnmanagedType.I1)] public bool Left;
		[MarshalAs(UnmanagedType.I1)] public bool Right;
		[MarshalAs(UnmanagedType.I1)] public bool Select;
		[MarshalAs(UnmanagedType.I1)] public bool Start;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationStatus
	{
		public uint ApiVersion;
		public uint Running;
		public uint Paused;
		public uint DebuggerActive;
		public uint ExecutionStopped;
		public uint FrameCount;
		public uint ConsoleType;
		public uint ScreenWidth;
		public uint ScreenHeight;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 2000)] public byte[] RomPath;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 512)] public byte[] RomName;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationFrameAdvanceResult
	{
		public uint FramesAdvanced;
		public uint FrameCount;
		public uint Paused;
		public uint DebuggerBreak;
		public uint TimedOut;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationRewindInfo
	{
		public uint Enabled;
		public uint BufferMb;
		public uint HistoryFrames;
		public uint HistoryBlocks;
		public uint MemoryBytes;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationScreenshotInfo
	{
		public uint FrameIndex;
		public uint Width;
		public uint Height;
		public uint PngSize;
		public uint Valid;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationCpuRegisters
	{
		public uint A;
		public uint X;
		public uint Y;
		public uint SP;
		public uint D;
		public uint PC;
		public uint K;
		public uint DBR;
		public uint PS;
		public uint EmulationMode;
		public ulong CycleCount;
		public uint Valid;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationDisasmLine
	{
		public uint Address;
		public uint Length;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 160)] public byte[] Text;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationBreakpointPolicy
	{
		public int NativeId;
		public uint Type;
		public uint Address;
		public uint PauseOnHit;
		public uint ExactStop;
		public uint Once;
		public uint CaptureRegisters;
		public uint CaptureDisasm;
		public uint HasFilter;
		public int FilterValue;
		public uint FilterMask;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public byte[] FilterOp;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PublicId;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 64)] public byte[] Name;
		public uint Enabled;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationHitRecord
	{
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] Id;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 64)] public byte[] Name;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)] public byte[] Type;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)] public byte[] StopKind;
		public uint Addr;
		public int Val;
		public uint Frame;
		public uint Cycle;
		public uint Scanline;
		public uint HasRegisters;
		public uint A;
		public uint X;
		public uint Y;
		public uint SP;
		public uint D;
		public uint PC;
		public uint K;
		public uint DBR;
		public uint PS;
		public uint EmulationMode;
		public ulong CycleCount;
		public ulong MasterClock;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 160)] public byte[] Disasm;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationLayerState
	{
		public uint Supported;
		public uint Bg1;
		public uint Bg2;
		public uint Bg3;
		public uint Bg4;
		public uint Sprites;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationSpeedState
	{
		public uint Percent;
		public uint Frameskip;
		public uint Unthrottled;
		public uint FrameSkippingDisabled;
		public uint MaximumSpeed;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct RecordMovieOptions
	{
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 2000)] public byte[] Filename;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 250)] public byte[] Author;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 10000)] public byte[] Description;
		public uint RecordFrom;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationDebugEvent
	{
		public uint Type;
		public uint ProgramCounter;
		public short Scanline;
		public ushort Cycle;
		public uint Address;
		public int Value;
		public uint Flags;
		public uint Color;
		public uint HasAddress;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationPpuViewInfo
	{
		public uint Kind;
		public uint Width;
		public uint Height;
		public uint Columns;
		public uint Rows;
		public uint Format;
		public uint Domain;
		public uint Start;
		public uint Palette;
		public uint Layer;
		public uint Bpp;
		public uint TileWidth;
		public uint TileHeight;
		public uint ScrollX;
		public uint ScrollY;
		public uint ScrollWidth;
		public uint ScrollHeight;
		public uint RowCount;
		public uint ColumnCount;
		public uint TilemapAddress;
		public uint TilesetAddress;
		public uint ColorCount;
		public uint CgramSize;
		public uint SpriteCount;
		public uint VisibleCount;
		public uint PreviewWidth;
		public uint PreviewHeight;
		public uint PngSize;
		public uint Valid;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationSpriteRow
	{
		public short Index;
		public short X;
		public short Y;
		public ushort Width;
		public ushort Height;
		public int Tile;
		public short Palette;
		public byte Visible;
		public byte Padding;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationCheatCode
	{
		public uint Type;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)] public byte[] Code;
	}

	[StructLayout(LayoutKind.Sequential)]
	internal struct AutomationInternalCheat
	{
		public uint MemType;
		public uint Address;
		public short Compare;
		public byte Value;
		public byte Padding;
		public uint Type;
		public uint IsRamCode;
		public uint IsAbsoluteAddress;
	}

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
	internal struct AutomationProfiledFunction
	{
		public uint Address;
		public uint MemoryType;
		public ulong CallCount;
		public ulong InclusiveCycles;
		public ulong ExclusiveCycles;
		[MarshalAs(UnmanagedType.ByValArray, SizeConst = 64)] public byte[] Name;
	}
}
