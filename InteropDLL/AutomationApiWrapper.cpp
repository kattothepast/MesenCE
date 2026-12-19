#include "Common.h"
#include "Core/Shared/Emulator.h"
#include "Core/Shared/EmuSettings.h"
#include "Core/Shared/SaveStateManager.h"
#include "Core/Shared/Video/VideoDecoder.h"
#include "Core/Shared/Interfaces/INotificationListener.h"
#include "Core/Shared/NotificationManager.h"
#include "Core/Shared/Interfaces/IConsole.h"
#include "Core/Shared/DebuggerRequest.h"
#include "Core/Shared/RomInfo.h"
#include "Core/Debugger/Debugger.h"
#include "Core/Debugger/IDebugger.h"
#include "Core/Debugger/DebugTypes.h"
#include "Core/Debugger/Disassembler.h"
#include "Core/Debugger/Breakpoint.h"
#include "Core/SNES/SnesCpuTypes.h"
#include "Core/SNES/SnesPpuTypes.h"
#include "Core/Shared/TimingInfo.h"
#include "Core/Shared/MemoryOperationType.h"
#include "Core/Shared/MemoryType.h"
#include "Core/Shared/CpuType.h"
#include "Core/Debugger/CallstackManager.h"
#include "Core/Debugger/ITraceLogger.h"
#include "Core/Debugger/MemoryAccessCounter.h"
#include "Core/Debugger/CdlManager.h"
#include "Core/Debugger/LabelManager.h"
#include "Core/Debugger/FrozenAddressManager.h"
#include "Core/Debugger/ExpressionEvaluator.h"
#include "Core/Debugger/DebuggerFeatures.h"
#include "Core/Debugger/MemoryDumper.h"
#include "Core/Debugger/PpuTools.h"
#include "Core/Debugger/BaseEventManager.h"
#include "Core/Debugger/IAssembler.h"
#include "Core/Debugger/Profiler.h"
#include "Core/Debugger/DebugUtilities.h"
#include "Core/Debugger/StepBackManager.h"
#include "Core/Shared/CheatManager.h"
#include "Core/Shared/RewindManager.h"
#include "Core/Shared/RewindData.h"
#include "Core/Shared/BaseControlDevice.h"
#include "Core/Shared/Interfaces/IInputProvider.h"
#include "Core/Shared/Movies/MovieManager.h"
#include "Core/NES/NesTypes.h"
#include "Core/NES/Debugger/NesEventManager.h"
#include "Core/NES/Debugger/NesPpuTools.h"
#include "Core/Gameboy/GbTypes.h"
#include "Core/Gameboy/Debugger/GbEventManager.h"
#include "Core/PCE/PceTypes.h"
#include "Core/PCE/Debugger/PceEventManager.h"
#include "Core/SMS/SmsTypes.h"
#include "Core/SMS/Debugger/SmsEventManager.h"
#include "Core/GBA/GbaTypes.h"
#include "Core/GBA/Debugger/GbaEventManager.h"
#include "Core/WS/WsTypes.h"
#include "Core/WS/Debugger/WsEventManager.h"
#include "Core/SNES/Debugger/SnesEventManager.h"
#include "Core/SNES/Debugger/SnesPpuTools.h"
#include "Utilities/FolderUtilities.h"
#include "Utilities/StringUtilities.h"
#include "Utilities/PNGHelper.h"
#include "Utilities/sha1.h"

#include <atomic>
#include <cctype>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>
#include <sstream>
#include <vector>

#ifdef _WIN32
	#include <Windows.h>
	#include <io.h>
	#include <fcntl.h>
#else
	#include <unistd.h>
#endif

extern unique_ptr<Emulator> _emu;

static void GetVisibleScreenSize(uint32_t& width, uint32_t& height);
static bool CropScreenshotPng(vector<uint8_t>& png, uint32_t& width, uint32_t& height);

static constexpr uint32_t AutomationApiVersion = 2;
static constexpr uint32_t MaxScreenshotBytes = 8 * 1024 * 1024;
static constexpr uint32_t MaxSaveStateBytes = 32 * 1024 * 1024;

struct AutomationStatus
{
	uint32_t ApiVersion;
	uint32_t Running;
	uint32_t Paused;
	uint32_t DebuggerActive;
	uint32_t ExecutionStopped;
	uint32_t FrameCount;
	uint32_t ConsoleType;
	uint32_t ScreenWidth;
	uint32_t ScreenHeight;
	char RomPath[2000];
	char RomName[512];
};

struct AutomationFrameAdvanceResult
{
	uint32_t FramesAdvanced;
	uint32_t FrameCount;
	uint32_t Paused;
	uint32_t DebuggerBreak;
	uint32_t TimedOut;
};

struct AutomationRewindInfo
{
	uint32_t Enabled;
	uint32_t BufferMb;
	uint32_t HistoryFrames;
	uint32_t HistoryBlocks;
	uint32_t MemoryBytes;
};

struct AutomationScreenshotInfo
{
	uint32_t FrameIndex;
	uint32_t Width;
	uint32_t Height;
	uint32_t PngSize;
	uint32_t Valid;
};

struct AutomationCpuRegisters
{
	uint32_t A;
	uint32_t X;
	uint32_t Y;
	uint32_t SP;
	uint32_t D;
	uint32_t PC;
	uint32_t K;
	uint32_t DBR;
	uint32_t PS;
	uint32_t EmulationMode;
	uint64_t CycleCount;
	uint32_t Valid;
};

struct AutomationDisasmLine
{
	uint32_t Address;
	uint32_t Length;
	char Text[160];
};

struct AutomationLayerState
{
	uint32_t Supported;
	uint32_t Bg1;
	uint32_t Bg2;
	uint32_t Bg3;
	uint32_t Bg4;
	uint32_t Sprites;
};

struct AutomationSpeedState
{
	uint32_t Percent;
	uint32_t Frameskip;
	uint32_t Unthrottled;
	uint32_t FrameSkippingDisabled;
	uint32_t MaximumSpeed;
};

struct AutomationDebugEvent
{
	uint32_t Type;
	uint32_t ProgramCounter;
	int16_t Scanline;
	uint16_t Cycle;
	uint32_t Address;
	int32_t Value;
	uint32_t Flags;
	uint32_t Color;
	uint32_t HasAddress;
};

struct AutomationPpuViewInfo
{
	uint32_t Kind;
	uint32_t Width;
	uint32_t Height;
	uint32_t Columns;
	uint32_t Rows;
	uint32_t Format;
	uint32_t Domain;
	uint32_t Start;
	uint32_t Palette;
	uint32_t Layer;
	uint32_t Bpp;
	uint32_t TileWidth;
	uint32_t TileHeight;
	uint32_t ScrollX;
	uint32_t ScrollY;
	uint32_t ScrollWidth;
	uint32_t ScrollHeight;
	uint32_t RowCount;
	uint32_t ColumnCount;
	uint32_t TilemapAddress;
	uint32_t TilesetAddress;
	uint32_t ColorCount;
	uint32_t CgramSize;
	uint32_t SpriteCount;
	uint32_t VisibleCount;
	uint32_t PreviewWidth;
	uint32_t PreviewHeight;
	uint32_t PngSize;
	uint32_t Valid;
};

struct AutomationSpriteRow
{
	int16_t Index;
	int16_t X;
	int16_t Y;
	uint16_t Width;
	uint16_t Height;
	int32_t Tile;
	int16_t Palette;
	uint8_t Visible;
	uint8_t Padding;
};

struct AutomationCheatCode
{
	uint32_t Type;
	char Code[16];
};

struct AutomationInternalCheat
{
	uint32_t MemType;
	uint32_t Address;
	int16_t Compare;
	uint8_t Value;
	uint8_t Padding;
	uint32_t Type;
	uint32_t IsRamCode;
	uint32_t IsAbsoluteAddress;
};

struct AutomationProfiledFunction
{
	uint32_t Address;
	uint32_t MemoryType;
	uint64_t CallCount;
	uint64_t InclusiveCycles;
	uint64_t ExclusiveCycles;
	char Name[64];
};

static bool _eventSnapshotReady = false;

class AutomationCaptureState : public INotificationListener
{
public:
	virtual ~AutomationCaptureState() = default;

private:
	std::mutex _mutex;
	std::condition_variable _cv;
	std::atomic<uint32_t> _generation { 0 };
	std::atomic<bool> _codeBreak { false };
	std::atomic<bool> _frameEvent { false };
	std::atomic<bool> _frameEndBreak { false };
	std::atomic<bool> _exactBreak { false };

	bool _valid = false;
	uint32_t _frameIndex = 0;
	uint32_t _width = 0;
	uint32_t _height = 0;
	string _hash;
	vector<uint8_t> _ppuCopy;
	vector<uint8_t> _png;
	uint32_t _pngWidth = 0;
	uint32_t _pngHeight = 0;
	bool _oneShotPorts[8] = {};

	void InvalidateLocked()
	{
		_valid = false;
		_frameIndex = 0;
		_width = 0;
		_height = 0;
		_hash.clear();
		_ppuCopy.clear();
		_png.clear();
		_pngWidth = 0;
		_pngHeight = 0;
		_generation++;
	}

	void CaptureCompletedFrameLocked()
	{
		PpuFrameInfo frame = _emu->GetPpuFrame();
		if(!frame.FrameBuffer || frame.FrameBufferSize == 0) {
			InvalidateLocked();
			return;
		}

		_ppuCopy.assign(frame.FrameBuffer, frame.FrameBuffer + frame.FrameBufferSize);
		_hash = SHA1::GetHash(_ppuCopy.data(), _ppuCopy.size());
		_frameIndex = frame.FrameCount;
		_width = frame.Width;
		_height = frame.Height;
		_png.clear();
		_valid = true;
		_generation++;
	}

public:
	void ProcessNotification(ConsoleNotificationType type, void* parameter) override
	{
		switch(type) {
			case ConsoleNotificationType::PpuFrameDone: {
				ClearOneShotInputs();
				auto lock = std::unique_lock<std::mutex>(_mutex);
				CaptureCompletedFrameLocked();
				_frameEvent = true;
				_cv.notify_all();
				break;
			}

			case ConsoleNotificationType::CodeBreak:
				HandleCodeBreak(parameter);
				_cv.notify_all();
				break;

			case ConsoleNotificationType::GamePaused:
			case ConsoleNotificationType::DebuggerResumed:
			case ConsoleNotificationType::GameResumed:
				_cv.notify_all();
				break;

			case ConsoleNotificationType::GameLoaded:
			case ConsoleNotificationType::StateLoaded:
			case ConsoleNotificationType::GameReset:
			case ConsoleNotificationType::BeforeGameLoad:
			case ConsoleNotificationType::BeforeGameUnload:
			case ConsoleNotificationType::EmulationStopped:
			case ConsoleNotificationType::GameLoadFailed: {
				auto lock = std::unique_lock<std::mutex>(_mutex);
				InvalidateLocked();
				_codeBreak = false;
				_cv.notify_all();
				break;
			}

			default:
				break;
		}
	}

	void Invalidate()
	{
		auto lock = std::unique_lock<std::mutex>(_mutex);
		InvalidateLocked();
		_eventSnapshotReady = false;
	}

	void ClearBreak()
	{
		_codeBreak = false;
		_frameEndBreak = false;
		_exactBreak = false;
	}

	bool HasBreak()
	{
		return _codeBreak;
	}

	bool HasExactBreak()
	{
		return _exactBreak;
	}

	bool HasFrameEndBreak()
	{
		return _frameEndBreak;
	}

	void HandleCodeBreak(void* parameter);
	void ClearOneShotInputs();
	void SetOneShotPort(uint32_t port);
	void ClearOneShotPort(uint32_t port);

	void WaitForSignal(uint32_t timeoutMs)
	{
		auto lock = std::unique_lock<std::mutex>(_mutex);
		_cv.wait_for(lock, std::chrono::milliseconds(timeoutMs));
	}

	bool GetHash(char* outHash, uint32_t maxLength, uint32_t& frameIndex)
	{
		auto lock = std::unique_lock<std::mutex>(_mutex);
		if(!_valid) {
			PpuFrameInfo frame = _emu->GetPpuFrame();
			if(frame.FrameBuffer && frame.FrameBufferSize > 0 && _emu->IsRunning()) {
				CaptureCompletedFrameLocked();
			}
		}
		if(!_valid) {
			return false;
		}
		StringUtilities::CopyToBuffer(_hash, outHash, maxLength);
		frameIndex = _frameIndex;
		return true;
	}

	bool EncodeScreenshot(vector<uint8_t>& png, uint32_t& width, uint32_t& height, uint32_t& frameIndex)
	{
		_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();

		auto lock = std::unique_lock<std::mutex>(_mutex);
		if(!_valid) {
			if(_emu->IsRunning()) {
				CaptureCompletedFrameLocked();
			}
		}
		if(!_valid) {
			return false;
		}

		if(_png.empty()) {
			std::stringstream stream;
			_emu->GetVideoDecoder()->TakeScreenshot(stream);
			string data = stream.str();
			if(data.size() < 8) {
				return false;
			}
			_png.assign(data.begin(), data.end());
			FrameInfo size = _emu->GetVideoDecoder()->GetFrameInfo();
			_pngWidth = size.Width;
			_pngHeight = size.Height;
		}

		png = _png;
		width = _pngWidth ? _pngWidth : _width;
		height = _pngHeight ? _pngHeight : _height;
		frameIndex = _frameIndex;
		if(!png.empty()) {
			vector<uint8_t> cropped = png;
			uint32_t cropW = width;
			uint32_t cropH = height;
			if(CropScreenshotPng(cropped, cropW, cropH)) {
				png = cropped;
				width = cropW;
				height = cropH;
				_png = png;
				_pngWidth = width;
				_pngHeight = height;
			}
		}
		return !png.empty();
	}
};

static shared_ptr<AutomationCaptureState> _automationState;
static std::once_flag _automationInitFlag;

static constexpr uint32_t MaxAutomationBreakpoints = 64;
static constexpr uint32_t MaxAutomationHits = 200;

enum AutomationStopKind : uint32_t
{
	AutomationStopNone = 0,
	AutomationStopExact = 1,
	AutomationStopFrameEnd = 2
};

struct AutomationBreakpointPolicy
{
	int32_t NativeId;
	uint32_t Type;
	uint32_t Address;
	uint32_t PauseOnHit;
	uint32_t ExactStop;
	uint32_t Once;
	uint32_t CaptureRegisters;
	uint32_t CaptureDisasm;
	uint32_t HasFilter;
	int32_t FilterValue;
	uint32_t FilterMask;
	char FilterOp[8];
	char PublicId[32];
	char Name[64];
	uint32_t Enabled;
};

struct AutomationHitRecord
{
	char Id[32];
	char Name[64];
	char Type[16];
	char StopKind[16];
	uint32_t Addr;
	int32_t Val;
	uint32_t Frame;
	uint32_t Cycle;
	uint32_t Scanline;
	uint32_t HasRegisters;
	uint32_t A;
	uint32_t X;
	uint32_t Y;
	uint32_t SP;
	uint32_t D;
	uint32_t PC;
	uint32_t K;
	uint32_t DBR;
	uint32_t PS;
	uint32_t EmulationMode;
	uint64_t CycleCount;
	uint64_t MasterClock;
	char Disasm[160];
};

static std::mutex _debugMutex;
static vector<AutomationBreakpointPolicy> _bpPolicies;
static vector<AutomationHitRecord> _hits;
static uint32_t _hitsDropped = 0;
static int32_t _nextNativeBpId = 1;
static uint32_t _speedPercent = 100;
static bool _speedUnthrottled = true;
static bool _keepFrameSkippingDisabled = true;

static Debugger* GetAutomationDebugger()
{
	DebuggerRequest req = _emu->GetDebugger(true);
	return req.GetDebugger();
}

static EventViewerCategoryCfg VisibleCategory()
{
	EventViewerCategoryCfg cfg = {};
	cfg.Visible = true;
	cfg.Color = 0xFFFFFF;
	return cfg;
}

static void EnableEventCategories(Debugger* dbg, CpuType cpu)
{
	BaseEventManager* events = dbg ? dbg->GetEventManager(cpu) : nullptr;
	if(!events) {
		return;
	}

	EventViewerCategoryCfg vis = VisibleCategory();
	switch(cpu) {
		case CpuType::Snes:
		case CpuType::Spc:
		case CpuType::Sa1:
		case CpuType::Gsu:
		case CpuType::Cx4:
		case CpuType::NecDsp:
		case CpuType::St018: {
			SnesEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.Nmi = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.PpuRegisterReads = vis;
			cfg.PpuRegisterCgramWrites = vis;
			cfg.PpuRegisterVramWrites = vis;
			cfg.PpuRegisterOamWrites = vis;
			cfg.PpuRegisterMode7Writes = vis;
			cfg.PpuRegisterBgOptionWrites = vis;
			cfg.PpuRegisterBgScrollWrites = vis;
			cfg.PpuRegisterWindowWrites = vis;
			cfg.PpuRegisterOtherWrites = vis;
			cfg.ApuRegisterReads = vis;
			cfg.ApuRegisterWrites = vis;
			cfg.CpuRegisterReads = vis;
			cfg.CpuRegisterWrites = vis;
			cfg.WorkRamRegisterReads = vis;
			cfg.WorkRamRegisterWrites = vis;
			cfg.ShowPreviousFrameEvents = true;
			for(int i = 0; i < 8; i++) {
				cfg.ShowDmaChannels[i] = 1;
			}
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Nes: {
			NesEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.Nmi = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.MapperRegisterWrites = vis;
			cfg.MapperRegisterReads = vis;
			cfg.ApuRegisterWrites = vis;
			cfg.ApuRegisterReads = vis;
			cfg.ControlRegisterWrites = vis;
			cfg.ControlRegisterReads = vis;
			cfg.Ppu2000Write = vis;
			cfg.Ppu2001Write = vis;
			cfg.Ppu2003Write = vis;
			cfg.Ppu2004Write = vis;
			cfg.Ppu2005Write = vis;
			cfg.Ppu2006Write = vis;
			cfg.Ppu2007Write = vis;
			cfg.Ppu2002Read = vis;
			cfg.Ppu2004Read = vis;
			cfg.Ppu2007Read = vis;
			cfg.DmcDmaReads = vis;
			cfg.OtherDmaReads = vis;
			cfg.SpriteZeroHit = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Gameboy: {
			GbEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.PpuRegisterCgramWrites = vis;
			cfg.PpuRegisterVramWrites = vis;
			cfg.PpuRegisterOamWrites = vis;
			cfg.PpuRegisterBgScrollWrites = vis;
			cfg.PpuRegisterWindowWrites = vis;
			cfg.PpuRegisterOtherWrites = vis;
			cfg.PpuRegisterCgramReads = vis;
			cfg.PpuRegisterVramReads = vis;
			cfg.PpuRegisterOamReads = vis;
			cfg.PpuRegisterBgScrollReads = vis;
			cfg.PpuRegisterWindowReads = vis;
			cfg.PpuRegisterOtherReads = vis;
			cfg.ApuRegisterReads = vis;
			cfg.ApuRegisterWrites = vis;
			cfg.SerialReads = vis;
			cfg.SerialWrites = vis;
			cfg.TimerReads = vis;
			cfg.TimerWrites = vis;
			cfg.InputReads = vis;
			cfg.InputWrites = vis;
			cfg.OtherRegisterReads = vis;
			cfg.OtherRegisterWrites = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Pce: {
			PceEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.VdcStatusReads = vis;
			cfg.VdcVramWrites = vis;
			cfg.VdcVramReads = vis;
			cfg.VdcRegSelectWrites = vis;
			cfg.VdcControlWrites = vis;
			cfg.VdcRcrWrites = vis;
			cfg.VdcHvConfigWrites = vis;
			cfg.VdcMemoryWidthWrites = vis;
			cfg.VdcScrollWrites = vis;
			cfg.VdcDmaWrites = vis;
			cfg.VceWrites = vis;
			cfg.VceReads = vis;
			cfg.PsgWrites = vis;
			cfg.PsgReads = vis;
			cfg.TimerWrites = vis;
			cfg.TimerReads = vis;
			cfg.IoWrites = vis;
			cfg.IoReads = vis;
			cfg.IrqControlWrites = vis;
			cfg.IrqControlReads = vis;
			cfg.CdRomWrites = vis;
			cfg.CdRomReads = vis;
			cfg.AdpcmWrites = vis;
			cfg.AdpcmReads = vis;
			cfg.ArcadeCardWrites = vis;
			cfg.ArcadeCardReads = vis;
			cfg.VpcWrites = vis;
			cfg.VpcReads = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Sms: {
			SmsEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.Nmi = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.VdpPaletteWrite = vis;
			cfg.VdpVramWrite = vis;
			cfg.VdpVCounterRead = vis;
			cfg.VdpHCounterRead = vis;
			cfg.VdpVramRead = vis;
			cfg.VdpControlPortRead = vis;
			cfg.VdpControlPortWrite = vis;
			cfg.PsgWrite = vis;
			cfg.IoWrite = vis;
			cfg.IoRead = vis;
			cfg.MemoryControlWrite = vis;
			cfg.GameGearPortWrite = vis;
			cfg.GameGearPortRead = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Gba: {
			GbaEventViewerConfig cfg = {};
			cfg.Irq = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.PaletteReads = vis;
			cfg.PaletteWrites = vis;
			cfg.VramReads = vis;
			cfg.VramWrites = vis;
			cfg.OamReads = vis;
			cfg.OamWrites = vis;
			cfg.PpuRegisterBgScrollReads = vis;
			cfg.PpuRegisterBgScrollWrites = vis;
			cfg.PpuRegisterWindowReads = vis;
			cfg.PpuRegisterWindowWrites = vis;
			cfg.PpuRegisterOtherReads = vis;
			cfg.PpuRegisterOtherWrites = vis;
			cfg.DmaRegisterReads = vis;
			cfg.DmaRegisterWrites = vis;
			cfg.ApuRegisterReads = vis;
			cfg.ApuRegisterWrites = vis;
			cfg.SerialReads = vis;
			cfg.SerialWrites = vis;
			cfg.TimerReads = vis;
			cfg.TimerWrites = vis;
			cfg.InputReads = vis;
			cfg.InputWrites = vis;
			cfg.OtherRegisterReads = vis;
			cfg.OtherRegisterWrites = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		case CpuType::Ws: {
			WsEventViewerConfig cfg = {};
			cfg.PpuPaletteRead = vis;
			cfg.PpuPaletteWrite = vis;
			cfg.PpuVramRead = vis;
			cfg.PpuVramWrite = vis;
			cfg.PpuVCounterRead = vis;
			cfg.PpuScrollRead = vis;
			cfg.PpuScrollWrite = vis;
			cfg.PpuWindowRead = vis;
			cfg.PpuWindowWrite = vis;
			cfg.PpuOtherRead = vis;
			cfg.PpuOtherWrite = vis;
			cfg.AudioRead = vis;
			cfg.AudioWrite = vis;
			cfg.SerialRead = vis;
			cfg.SerialWrite = vis;
			cfg.DmaRead = vis;
			cfg.DmaWrite = vis;
			cfg.InputRead = vis;
			cfg.InputWrite = vis;
			cfg.IrqRead = vis;
			cfg.IrqWrite = vis;
			cfg.TimerRead = vis;
			cfg.TimerWrite = vis;
			cfg.EepromRead = vis;
			cfg.EepromWrite = vis;
			cfg.CartRead = vis;
			cfg.CartWrite = vis;
			cfg.OtherRead = vis;
			cfg.OtherWrite = vis;
			cfg.Irq = vis;
			cfg.MarkedBreakpoints = vis;
			cfg.ShowPreviousFrameEvents = true;
			events->SetConfiguration(cfg);
			break;
		}
		default:
			break;
	}
}

static bool EncodeArgbPng(uint32_t* pixels, uint32_t width, uint32_t height, vector<uint8_t>& png)
{
	std::stringstream stream;
	if(!PNGHelper::WritePNG(stream, pixels, width, height, 32)) {
		return false;
	}
	string data = stream.str();
	png.assign(data.begin(), data.end());
	return png.size() >= 8;
}

static MemoryType DefaultVramMemory(ConsoleType console, MemoryDumper* dumper)
{
	switch(console) {
		case ConsoleType::Snes: return MemoryType::SnesVideoRam;
		case ConsoleType::Nes:
			if(dumper && dumper->GetMemorySize(MemoryType::NesChrRam) > 0) {
				return MemoryType::NesChrRam;
			}
			return MemoryType::NesChrRom;
		case ConsoleType::Gameboy: return MemoryType::GbVideoRam;
		case ConsoleType::PcEngine: return MemoryType::PceVideoRam;
		case ConsoleType::Sms: return MemoryType::SmsVideoRam;
		case ConsoleType::Gba: return MemoryType::GbaVideoRam;
		case ConsoleType::Ws: return MemoryType::WsWorkRam;
		default: return MemoryType::None;
	}
}

static MemoryType DefaultSpriteMemory(ConsoleType console)
{
	switch(console) {
		case ConsoleType::Snes: return MemoryType::SnesSpriteRam;
		case ConsoleType::Nes: return MemoryType::NesSpriteRam;
		case ConsoleType::Gameboy: return MemoryType::GbSpriteRam;
		case ConsoleType::PcEngine: return MemoryType::PceSpriteRam;
		case ConsoleType::Gba: return MemoryType::GbaSpriteRam;
		default: return MemoryType::None;
	}
}

static MemoryType DefaultPaletteMemory(ConsoleType console)
{
	switch(console) {
		case ConsoleType::Snes: return MemoryType::SnesCgRam;
		case ConsoleType::Nes: return MemoryType::NesPaletteRam;
		case ConsoleType::Gameboy: return MemoryType::GbBgPaletteRam;
		case ConsoleType::PcEngine: return MemoryType::PcePaletteRam;
		case ConsoleType::Sms: return MemoryType::SmsPaletteRam;
		case ConsoleType::Gba: return MemoryType::GbaPaletteRam;
		default: return MemoryType::None;
	}
}

static TileFormat DefaultTileFormat(CpuType cpu)
{
	switch(cpu) {
		case CpuType::Nes: return TileFormat::NesBpp2;
		case CpuType::Gameboy: return TileFormat::Bpp2;
		case CpuType::Pce: return TileFormat::Bpp4;
		case CpuType::Sms: return TileFormat::SmsBpp4;
		case CpuType::Gba: return TileFormat::GbaBpp4;
		case CpuType::Ws: return TileFormat::Bpp2;
		default: return TileFormat::Bpp4;
	}
}

static void GetVisibleScreenSize(uint32_t& width, uint32_t& height)
{
	FrameInfo size = { 256, 224 };
	if(_emu->GetVideoDecoder()) {
		size = _emu->GetVideoDecoder()->GetBaseFrameInfo(true);
	}
	width = size.Width;
	height = size.Height;
	if(_emu->IsRunning() && _emu->GetConsoleType() == ConsoleType::Snes && height >= 239) {
		bool overscanMode = false;
		Debugger* dbg = GetAutomationDebugger();
		if(dbg) {
			SnesPpuState ppu = {};
			dbg->GetPpuState(ppu, CpuType::Snes);
			overscanMode = ppu.OverscanMode;
		}
		if(!overscanMode) {
			height = 224;
		}
	}
}

static bool CropScreenshotPng(vector<uint8_t>& png, uint32_t& width, uint32_t& height)
{
	uint32_t visW = width;
	uint32_t visH = height;
	GetVisibleScreenSize(visW, visH);
	if(visW == 0 || visH == 0 || (visW == width && visH == height)) {
		width = visW ? visW : width;
		height = visH ? visH : height;
		return true;
	}
	if(visW > width || visH > height) {
		return true;
	}

	vector<uint32_t> pixels;
	uint32_t pngW = 0;
	uint32_t pngH = 0;
	if(!PNGHelper::ReadPNG(png, pixels, pngW, pngH) || pngW == 0 || pngH == 0) {
		return false;
	}

	uint32_t cropW = visW < pngW ? visW : pngW;
	uint32_t cropH = visH < pngH ? visH : pngH;
	uint32_t top = (pngH > cropH) ? ((pngH - cropH) / 2) : 0;
	uint32_t left = (pngW > cropW) ? ((pngW - cropW) / 2) : 0;
	vector<uint32_t> cropped(cropW * cropH);
	for(uint32_t y = 0; y < cropH; y++) {
		memcpy(cropped.data() + y * cropW, pixels.data() + (top + y) * pngW + left, cropW * sizeof(uint32_t));
	}

	std::stringstream stream;
	if(!PNGHelper::WritePNG(stream, cropped.data(), cropW, cropH)) {
		return false;
	}
	string data = stream.str();
	png.assign(data.begin(), data.end());
	width = cropW;
	height = cropH;
	return !png.empty();
}

static void ResumeDebugger()
{
	Debugger* dbg = GetAutomationDebugger();
	if(dbg) {
		dbg->ResumeFromBreak();
	}
}

static bool FrameBoundaryArmed()
{
	Debugger* dbg = GetAutomationDebugger();
	IDebugger* cpu = dbg ? dbg->GetMainDebugger() : nullptr;
	StepRequest* step = cpu ? cpu->GetStepRequest() : nullptr;
	return step && step->HasScanlineBreakRequest();
}

static bool FilterMatches(const AutomationBreakpointPolicy& policy, int32_t value)
{
	if(!policy.HasFilter) {
		return true;
	}
	int32_t left = value;
	int32_t right = policy.FilterValue;
	if(policy.FilterMask != 0) {
		left &= (int32_t)policy.FilterMask;
		right &= (int32_t)policy.FilterMask;
	}
	string op = policy.FilterOp[0] ? policy.FilterOp : "eq";
	if(op == "ne") {
		return left != right;
	}
	if(op == "lt") {
		return left < right;
	}
	if(op == "le") {
		return left <= right;
	}
	if(op == "gt") {
		return left > right;
	}
	if(op == "ge") {
		return left >= right;
	}
	return left == right;
}

static const char* TypeName(uint32_t type)
{
	switch(type) {
		case 1: return "read";
		case 2: return "write";
		default: return "exec";
	}
}

static BreakpointTypeFlags TypeFlags(uint32_t type)
{
	switch(type) {
		case 1: return BreakpointTypeFlags::Read;
		case 2: return BreakpointTypeFlags::Write;
		default: return BreakpointTypeFlags::Execute;
	}
}

static void ApplyNativeBreakpointsLocked()
{
	Debugger* dbg = GetAutomationDebugger();
	if(!dbg) {
		return;
	}
	vector<Breakpoint> native;
	native.reserve(_bpPolicies.size());
	for(AutomationBreakpointPolicy& policy : _bpPolicies) {
		if(!policy.Enabled) {
			continue;
		}
		Breakpoint bp;
		bp.Initialize((uint32_t)policy.NativeId, CpuType::Snes, MemoryType::SnesMemory, TypeFlags(policy.Type), (int32_t)policy.Address, (int32_t)policy.Address, true);
		native.push_back(bp);
	}
	dbg->SetBreakpoints(native.empty() ? nullptr : native.data(), (uint32_t)native.size());
}

static void CaptureHitLocked(const AutomationBreakpointPolicy& policy, BreakEvent* evt, uint32_t stopKind)
{
	AutomationHitRecord hit = {};
	StringUtilities::CopyToBuffer(policy.PublicId, hit.Id, sizeof(hit.Id));
	StringUtilities::CopyToBuffer(policy.Name, hit.Name, sizeof(hit.Name));
	StringUtilities::CopyToBuffer(TypeName(policy.Type), hit.Type, sizeof(hit.Type));
	StringUtilities::CopyToBuffer(stopKind == AutomationStopExact ? "exact" : (stopKind == AutomationStopFrameEnd ? "frame_end" : "none"), hit.StopKind, sizeof(hit.StopKind));
	if(evt) {
		hit.Addr = evt->Operation.Address;
		hit.Val = evt->Operation.Value;
	} else {
		hit.Addr = policy.Address;
	}
	hit.Frame = _emu->GetFrameCount();

	Debugger* dbg = GetAutomationDebugger();
	if(dbg) {
		SnesPpuState ppu = {};
		dbg->GetPpuState(ppu, CpuType::Snes);
		hit.Cycle = ppu.Cycle;
		hit.Scanline = ppu.Scanline;
		hit.MasterClock = _emu->GetMasterClock();
		if(policy.CaptureRegisters) {
			SnesCpuState cpu = {};
			dbg->GetCpuState(cpu, CpuType::Snes);
			hit.HasRegisters = 1;
			hit.A = cpu.A;
			hit.X = cpu.X;
			hit.Y = cpu.Y;
			hit.SP = cpu.SP;
			hit.D = cpu.D;
			hit.PC = ((uint32_t)cpu.K << 16) | cpu.PC;
			hit.K = cpu.K;
			hit.DBR = cpu.DBR;
			hit.PS = cpu.PS;
			hit.EmulationMode = cpu.EmulationMode ? 1 : 0;
			hit.CycleCount = cpu.CycleCount;
		}
		if(policy.CaptureDisasm && dbg->GetDisassembler()) {
			CodeLineData line = {};
			uint32_t pc = dbg->GetProgramCounter(CpuType::Snes, true);
			if(dbg->GetDisassembler()->GetDisassemblyOutput(CpuType::Snes, pc, &line, 1) > 0) {
				StringUtilities::CopyToBuffer(line.Text, hit.Disasm, sizeof(hit.Disasm));
			}
		}
	}

	if(_hits.size() >= MaxAutomationHits) {
		_hits.erase(_hits.begin());
		_hitsDropped++;
	}
	_hits.push_back(hit);
}

void AutomationCaptureState::HandleCodeBreak(void* parameter)
{
	BreakEvent* evt = (BreakEvent*)parameter;
	if(!evt || evt->Source != BreakSource::Breakpoint) {
		_codeBreak = true;
		return;
	}

	auto lock = std::unique_lock<std::mutex>(_debugMutex);
	AutomationBreakpointPolicy* policy = nullptr;
	for(AutomationBreakpointPolicy& candidate : _bpPolicies) {
		if(candidate.Enabled && candidate.NativeId == evt->BreakpointId) {
			policy = &candidate;
			break;
		}
	}
	if(!policy) {
		_codeBreak = true;
		_exactBreak = true;
		return;
	}

	if(!FilterMatches(*policy, evt->Operation.Value)) {
		lock.unlock();
		ResumeDebugger();
		return;
	}

	uint32_t stopKind = AutomationStopNone;
	if(policy->PauseOnHit) {
		stopKind = policy->ExactStop ? AutomationStopExact : AutomationStopFrameEnd;
	}
	CaptureHitLocked(*policy, evt, stopKind);

	if(policy->Once) {
		policy->Enabled = 0;
		ApplyNativeBreakpointsLocked();
	}

	if(!policy->PauseOnHit) {
		lock.unlock();
		ResumeDebugger();
		return;
	}

	if(policy->ExactStop) {
		_codeBreak = true;
		_exactBreak = true;
		return;
	}

	_frameEndBreak = true;
	lock.unlock();
	ResumeDebugger();
	if(!FrameBoundaryArmed()) {
		_emu->PauseOnNextFrame();
	}
}

void AutomationCaptureState::ClearOneShotInputs()
{
	Debugger* dbg = GetAutomationDebugger();
	if(!dbg) {
		return;
	}
	DebugControllerState released = {};
	for(uint32_t port = 0; port < 8; port++) {
		if(_oneShotPorts[port]) {
			dbg->SetInputOverrides(port, released);
			_oneShotPorts[port] = false;
		}
	}
}

void AutomationCaptureState::SetOneShotPort(uint32_t port)
{
	if(port < 8) {
		_oneShotPorts[port] = true;
	}
}

void AutomationCaptureState::ClearOneShotPort(uint32_t port)
{
	if(port < 8) {
		_oneShotPorts[port] = false;
	}
}

static void EnsureAutomationState()
{
	std::call_once(_automationInitFlag, []() {
		_automationState.reset(new AutomationCaptureState());
		_emu->GetNotificationManager()->RegisterNotificationListener(_automationState);
	});
}

static bool WaitUntil(const std::function<bool()>& predicate, uint32_t timeoutMs)
{
	auto start = std::chrono::steady_clock::now();
	while(!predicate()) {
		auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
		if(elapsed >= timeoutMs) {
			return false;
		}
		_automationState->WaitForSignal(10);
	}
	return true;
}

static uint32_t AutomationHistoryFrames()
{
	if(!_emu || !_emu->IsRunning()) {
		return 0;
	}
	uint32_t frames = 0;
	deque<RewindData> history = _emu->GetRewindManager()->GetHistory();
	for(RewindData& block : history) {
		if(block.FrameCount > 0) {
			frames += (uint32_t)block.FrameCount;
		}
	}
	return frames;
}

class AutomationReplayInput : public IInputProvider
{
public:
	deque<ControlDeviceState> Logs[BaseControlDevice::PortCount];

	bool SetInput(BaseControlDevice* device) override
	{
		uint8_t port = device->GetPort();
		if(port >= BaseControlDevice::PortCount || Logs[port].empty()) {
			return false;
		}
		device->SetRawState(Logs[port].front());
		Logs[port].pop_front();
		return true;
	}
};

static bool AutomationAdvanceReplayFrame(uint32_t timeoutMs)
{
	_automationState->ClearBreak();
	_emu->PauseOnNextFrame();
	bool ok = WaitUntil([&]() {
		if(!_emu->IsRunning()) {
			return true;
		}
		if(!_emu->IsPaused()) {
			return false;
		}
		if(_automationState->HasExactBreak()) {
			return true;
		}
		return _automationState->HasBreak();
	},
		timeoutMs);
	return ok && !_automationState->HasExactBreak() && !_automationState->HasFrameEndBreak();
}

static string ReadSaveStateRomName(istream& stream)
{
	char header[3] = {};
	stream.read(header, 3);
	if(memcmp(header, "MSS", 3) != 0) {
		return "";
	}

	auto readU32 = [&]() -> uint32_t {
		uint8_t bytes[4] = {};
		stream.read((char*)bytes, 4);
		return (uint32_t)bytes[0] | ((uint32_t)bytes[1] << 8) | ((uint32_t)bytes[2] << 16) | ((uint32_t)bytes[3] << 24);
	};

	readU32(); //emu version
	uint32_t formatVersion = readU32();
	if(formatVersion <= 3) {
		stream.seekg(40, ios::cur);
	}
	readU32(); //console type

	uint32_t frameBufferSize = readU32();
	readU32();
	readU32();
	readU32();
	uint32_t compressedSize = readU32();
	if(compressedSize > 1024 * 1024 * 2 || frameBufferSize > 1024 * 1024 * 4) {
		return "";
	}
	stream.seekg(compressedSize, ios::cur);

	uint32_t nameLength = readU32();
	if(nameLength == 0 || nameLength > 10000) {
		return "";
	}
	vector<char> nameBuffer(nameLength);
	stream.read(nameBuffer.data(), nameLength);
	return string(nameBuffer.data(), nameLength);
}

static string CurrentRomFileName()
{
	if(!_emu->IsRunning()) {
		return "";
	}
	return FolderUtilities::GetFilename(_emu->GetRomInfo().RomFile.GetFileName(), true);
}

extern "C"
{
	DllExport void __stdcall AutomationRedirectLogsToStderr()
	{
		fflush(stdout);
#ifdef _WIN32
		HANDLE stderrHandle = GetStdHandle(STD_ERROR_HANDLE);
		if(stderrHandle && stderrHandle != INVALID_HANDLE_VALUE) {
			SetStdHandle(STD_OUTPUT_HANDLE, stderrHandle);
			int fd = _open_osfhandle((intptr_t)stderrHandle, _O_WRONLY);
			if(fd >= 0) {
				_dup2(fd, 1);
			}
		}
#else
		dup2(STDERR_FILENO, STDOUT_FILENO);
#endif
	}

	DllExport void __stdcall AutomationInit()
	{
		EnsureAutomationState();
	}

	DllExport uint32_t __stdcall AutomationGetApiVersion()
	{
		return AutomationApiVersion;
	}

	DllExport void __stdcall AutomationApplyTestSettings()
	{
		EmuSettings* settings = _emu->GetSettings();

		EmulationConfig emuCfg = settings->GetEmulationConfig();
		emuCfg.RunAheadFrames = 0;
		emuCfg.EmulationSpeed = 100;
		settings->SetEmulationConfig(emuCfg);

		SnesConfig snes = settings->GetSnesConfig();
		snes.Port1.Type = ControllerType::SnesController;
		snes.Port2.Type = ControllerType::SnesController;
		snes.DisableFrameSkipping = true;
		snes.EnableRandomPowerOnState = false;
		snes.RamPowerOnState = RamState::AllZeros;
		snes.Region = ConsoleRegion::Ntsc;
		settings->SetSnesConfig(snes);

		settings->SetFlagState(EmulationFlags::ConsoleMode, true);
		settings->SetFlagState(EmulationFlags::MaximumSpeed, true);
		settings->SetFlagState(EmulationFlags::OutputToStdout, false);
		settings->SetDebuggerFlag(DebuggerFlags::SnesDebuggerEnabled, true);
		settings->GetPreferences().RewindBufferSize = 64;

		DebugConfig debugCfg = settings->GetDebugConfig();
		debugCfg.DisassembleUnidentifiedData = true;
		settings->SetDebugConfig(debugCfg);

		_speedPercent = 100;
		_speedUnthrottled = true;
		_keepFrameSkippingDisabled = true;
	}

	DllExport void __stdcall AutomationGetStatus(AutomationStatus& status)
	{
		EnsureAutomationState();
		memset(&status, 0, sizeof(status));
		status.ApiVersion = AutomationApiVersion;
		status.Running = _emu->IsRunning() ? 1 : 0;
		status.Paused = _emu->IsPaused() ? 1 : 0;
		status.DebuggerActive = _emu->GetDebugger(false).GetDebugger() != nullptr ? 1 : 0;
		if(status.DebuggerActive) {
			status.ExecutionStopped = _emu->GetDebugger(false).GetDebugger()->IsExecutionStopped() ? 1 : 0;
		} else {
			status.ExecutionStopped = status.Paused;
		}
		status.FrameCount = _emu->GetFrameCount();
		status.ConsoleType = (uint32_t)_emu->GetConsoleType();

		uint32_t visW = 0;
		uint32_t visH = 0;
		GetVisibleScreenSize(visW, visH);
		status.ScreenWidth = visW;
		status.ScreenHeight = visH;

		if(_emu->IsRunning()) {
			RomInfo romInfo = _emu->GetRomInfo();
			string romPath = romInfo.RomFile;
			string romName = FolderUtilities::GetFilename(romInfo.RomFile.GetFileName(), true);
			StringUtilities::CopyToBuffer(romPath, status.RomPath, sizeof(status.RomPath));
			StringUtilities::CopyToBuffer(romName, status.RomName, sizeof(status.RomName));
		}
	}

	DllExport void __stdcall AutomationPause()
	{
		EnsureAutomationState();
		if(!_emu->IsRunning()) {
			return;
		}
		if(!_emu->IsPaused()) {
			_emu->Pause();
		}
		WaitUntil([]() { return !_emu->IsRunning() || _emu->IsPaused(); }, 5000);
	}

	DllExport void __stdcall AutomationUnpause()
	{
		EnsureAutomationState();
		_automationState->ClearBreak();
		if(_emu->IsRunning() && _emu->IsPaused()) {
			_emu->Resume();
		}
	}

	DllExport void __stdcall AutomationReset()
	{
		EnsureAutomationState();
		if(!_emu->IsRunning()) {
			return;
		}
		AutomationPause();
		_emu->Reset();
		_emu->GetRewindManager()->InitHistory();
		_automationState->Invalidate();
		AutomationPause();
	}

	DllExport AutomationFrameAdvanceResult __stdcall AutomationFrameAdvance(uint32_t count, uint32_t timeoutMs)
	{
		EnsureAutomationState();
		AutomationFrameAdvanceResult result = {};
		if(!_emu->IsRunning()) {
			result.TimedOut = 0;
			return result;
		}

		if(timeoutMs == 0) {
			timeoutMs = 30000;
		}

		_automationState->ClearBreak();
		uint32_t startFrame = _emu->GetFrameCount();

		for(uint32_t i = 0; i < count; i++) {
			if(_automationState->HasExactBreak() || _automationState->HasFrameEndBreak()) {
				result.DebuggerBreak = 1;
				break;
			}

			//Drop the previous frame-boundary CodeBreak so a later log-only pause cannot
			//reuse that flag and look like the next frame has already completed.
			_automationState->ClearBreak();
			_emu->PauseOnNextFrame();

			bool ok = WaitUntil([&]() {
				if(!_emu->IsRunning()) {
					return true;
				}
				if(!_emu->IsPaused()) {
					return false;
				}
				//Prefer an exact stop even if the SNES frame counter already incremented at vblank.
				if(_automationState->HasExactBreak()) {
					return true;
				}
				//A log-only or filter-miss hit can pause after the frame counter increments and
				//before scanline 240. That transient pause is not frame completion. The frame
				//step reports its own CodeBreak when the armed boundary is reached.
				return _automationState->HasBreak();
			},
				timeoutMs);

			result.FramesAdvanced = _emu->GetFrameCount() >= startFrame ? _emu->GetFrameCount() - startFrame : 0;

			if(!ok) {
				result.TimedOut = 1;
				AutomationPause();
				break;
			}

			if(_automationState->HasExactBreak()) {
				result.DebuggerBreak = 1;
				AutomationPause();
				break;
			}

			if(_automationState->HasFrameEndBreak()) {
				result.DebuggerBreak = 1;
				AutomationPause();
				break;
			}
		}

		AutomationPause();
		_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();

		result.FrameCount = _emu->GetFrameCount();
		result.FramesAdvanced = result.FrameCount >= startFrame ? result.FrameCount - startFrame : 0;
		result.Paused = _emu->IsPaused() ? 1 : 0;
		if(_automationState->HasExactBreak() || _automationState->HasFrameEndBreak()) {
			result.DebuggerBreak = 1;
		} else if(result.FramesAdvanced >= count) {
			result.DebuggerBreak = 0;
			_automationState->ClearBreak();
		}
		return result;
	}

	DllExport bool __stdcall AutomationGetFrameHash(char* outHash, uint32_t maxLength, uint32_t& frameIndex)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning()) {
			return false;
		}
		_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();
		if(outHash && maxLength > 0) {
			memset(outHash, 0, maxLength);
		}
		return _automationState->GetHash(outHash, maxLength, frameIndex);
	}

	DllExport bool __stdcall AutomationCaptureScreenshot(uint8_t* pngBuffer, uint32_t maxLength, AutomationScreenshotInfo& info)
	{
		EnsureAutomationState();
		memset(&info, 0, sizeof(info));
		if(!_emu->IsRunning()) {
			return false;
		}

		vector<uint8_t> png;
		uint32_t width = 0;
		uint32_t height = 0;
		uint32_t frameIndex = 0;
		if(!_automationState->EncodeScreenshot(png, width, height, frameIndex)) {
			return false;
		}

		info.FrameIndex = frameIndex;
		info.Width = width;
		info.Height = height;
		info.PngSize = (uint32_t)png.size();
		info.Valid = 1;

		if(pngBuffer && maxLength > 0) {
			uint32_t pngSize = (uint32_t)png.size();
			uint32_t copySize = maxLength < pngSize ? maxLength : pngSize;
			memcpy(pngBuffer, png.data(), copySize);
			if(copySize != png.size()) {
				return false;
			}
		}
		return png.size() <= MaxScreenshotBytes;
	}

	DllExport uint32_t __stdcall AutomationSaveStateBlob(uint8_t* buffer, uint32_t bufferSize)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning()) {
			return 0;
		}

		std::stringstream stream;
		{
			auto lock = _emu->AcquireLock();
			_emu->GetSaveStateManager()->SaveState(stream);
		}

		string data = stream.str();
		if(data.empty() || data.size() > MaxSaveStateBytes) {
			return 0;
		}
		if(buffer && bufferSize > 0) {
			if(data.size() > bufferSize) {
				return (uint32_t)data.size();
			}
			memcpy(buffer, data.data(), data.size());
		}
		return (uint32_t)data.size();
	}

	DllExport bool __stdcall AutomationLoadStateBlob(uint8_t* buffer, uint32_t size)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning() || !buffer || size < 16) {
			return false;
		}

		string blob((char*)buffer, (char*)buffer + size);
		std::stringstream peek(blob);
		string stateRom = ReadSaveStateRomName(peek);
		string currentRom = CurrentRomFileName();
		if(stateRom.empty() || currentRom.empty() || stateRom != currentRom) {
			return false;
		}

		std::stringstream stream(blob);
		bool loaded = false;
		{
			auto lock = _emu->AcquireLock();
			loaded = _emu->GetSaveStateManager()->LoadState(stream);
		}
		if(loaded) {
			_emu->GetRewindManager()->InitHistory();
			_automationState->Invalidate();
			_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();
		}
		return loaded;
	}

	DllExport bool __stdcall AutomationLoadStateFile(char* filepath)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning() || !filepath) {
			return false;
		}

		ifstream file(filepath, ios::in | ios::binary);
		if(!file) {
			return false;
		}
		string stateRom = ReadSaveStateRomName(file);
		string currentRom = CurrentRomFileName();
		if(stateRom.empty() || currentRom.empty() || stateRom != currentRom) {
			return false;
		}

		bool loaded = _emu->GetSaveStateManager()->LoadState(string(filepath), false);
		if(loaded) {
			_emu->GetRewindManager()->InitHistory();
			_automationState->Invalidate();
			_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();
		}
		return loaded;
	}

	DllExport void __stdcall AutomationSetInput(uint32_t port, DebugControllerState state)
	{
		EnsureAutomationState();
		_automationState->ClearOneShotPort(port);
		DebuggerRequest dbgRequest = _emu->GetDebugger(true);
		if(dbgRequest.GetDebugger()) {
			dbgRequest.GetDebugger()->SetInputOverrides(port, state);
		}
	}

	DllExport void __stdcall AutomationSetInputOnce(uint32_t port, DebugControllerState state)
	{
		AutomationSetInput(port, state);
		_automationState->SetOneShotPort(port);
	}

	DllExport void __stdcall AutomationInvalidateCapture()
	{
		EnsureAutomationState();
		_automationState->Invalidate();
	}

	DllExport bool __stdcall AutomationGetRegisters(AutomationCpuRegisters& regs)
	{
		EnsureAutomationState();
		memset(&regs, 0, sizeof(regs));
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesCpuState cpu = {};
		dbg->GetCpuState(cpu, CpuType::Snes);
		regs.A = cpu.A;
		regs.X = cpu.X;
		regs.Y = cpu.Y;
		regs.SP = cpu.SP;
		regs.D = cpu.D;
		regs.PC = cpu.PC;
		regs.K = cpu.K;
		regs.DBR = cpu.DBR;
		regs.PS = cpu.PS;
		regs.EmulationMode = cpu.EmulationMode ? 1 : 0;
		regs.CycleCount = cpu.CycleCount;
		regs.Valid = 1;
		return true;
	}

	DllExport bool __stdcall AutomationSetRegister(const char* name, uint32_t value)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || !name || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesCpuState cpu = {};
		dbg->GetCpuState(cpu, CpuType::Snes);
		string key = name;
		for(char& c : key) {
			c = (char)toupper((unsigned char)c);
		}
		if(key == "A") {
			cpu.A = (uint16_t)value;
		} else if(key == "X") {
			cpu.X = (uint16_t)value;
		} else if(key == "Y") {
			cpu.Y = (uint16_t)value;
		} else if(key == "SP" || key == "S") {
			cpu.SP = (uint16_t)value;
		} else if(key == "D") {
			cpu.D = (uint16_t)value;
		} else if(key == "PC") {
			if(value > 0xFFFF) {
				cpu.K = (uint8_t)((value >> 16) & 0xFF);
				cpu.PC = (uint16_t)(value & 0xFFFF);
			} else {
				cpu.PC = (uint16_t)value;
			}
		} else if(key == "K" || key == "PB") {
			cpu.K = (uint8_t)value;
		} else if(key == "DBR" || key == "DB") {
			cpu.DBR = (uint8_t)value;
		} else if(key == "PS" || key == "P") {
			cpu.PS = (uint8_t)value;
		} else if(key == "E" || key == "EMULATIONMODE") {
			cpu.EmulationMode = value != 0;
		} else {
			return false;
		}
		dbg->SetCpuState(cpu, CpuType::Snes);
		return true;
	}

	DllExport uint32_t __stdcall AutomationDisassemble(uint32_t address, uint32_t count, AutomationDisasmLine output[])
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !output || count == 0 || !_emu->IsRunning()) {
			return 0;
		}
		if(count > 64) {
			count = 64;
		}
		if(address <= 0xFFFF) {
			SnesCpuState cpu = {};
			dbg->GetCpuState(cpu, CpuType::Snes);
			address |= ((uint32_t)cpu.K << 16);
		}
		vector<CodeLineData> lines(count);
		uint32_t written = dbg->GetDisassembler()->GetDisassemblyOutput(CpuType::Snes, address, lines.data(), count);
		for(uint32_t i = 0; i < written; i++) {
			output[i].Address = (uint32_t)lines[i].Address;
			output[i].Length = lines[i].OpSize;
			memset(output[i].Text, 0, sizeof(output[i].Text));
			StringUtilities::CopyToBuffer(string(lines[i].Text), output[i].Text, sizeof(output[i].Text));
		}
		return written;
	}

	DllExport bool __stdcall AutomationAddBreakpoint(AutomationBreakpointPolicy policy)
	{
		EnsureAutomationState();
		auto lock = std::unique_lock<std::mutex>(_debugMutex);
		if(_bpPolicies.size() >= MaxAutomationBreakpoints) {
			return false;
		}
		policy.Enabled = 1;
		policy.NativeId = _nextNativeBpId++;
		_bpPolicies.push_back(policy);
		ApplyNativeBreakpointsLocked();
		return true;
	}

	DllExport uint32_t __stdcall AutomationRemoveBreakpoints(const char* publicId, bool all)
	{
		EnsureAutomationState();
		auto lock = std::unique_lock<std::mutex>(_debugMutex);
		uint32_t removed = 0;
		if(all) {
			removed = (uint32_t)_bpPolicies.size();
			_bpPolicies.clear();
		} else if(publicId) {
			for(auto it = _bpPolicies.begin(); it != _bpPolicies.end();) {
				if(strcmp(it->PublicId, publicId) == 0) {
					it = _bpPolicies.erase(it);
					removed++;
				} else {
					++it;
				}
			}
		}
		ApplyNativeBreakpointsLocked();
		return removed;
	}

	DllExport uint32_t __stdcall AutomationListBreakpoints(AutomationBreakpointPolicy output[], uint32_t maxCount)
	{
		EnsureAutomationState();
		auto lock = std::unique_lock<std::mutex>(_debugMutex);
		uint32_t n = 0;
		for(AutomationBreakpointPolicy& policy : _bpPolicies) {
			if(!policy.Enabled) {
				continue;
			}
			if(output && n < maxCount) {
				output[n] = policy;
			}
			n++;
		}
		return n;
	}

	DllExport uint32_t __stdcall AutomationGetBreakpointHits(AutomationHitRecord output[], uint32_t maxCount, uint32_t clear, uint32_t& dropped)
	{
		EnsureAutomationState();
		auto lock = std::unique_lock<std::mutex>(_debugMutex);
		dropped = _hitsDropped;
		uint32_t n = 0;
		for(AutomationHitRecord& hit : _hits) {
			if(output && n < maxCount) {
				output[n] = hit;
			}
			n++;
			if(n >= maxCount) {
				break;
			}
		}
		if(clear) {
			if(n >= _hits.size()) {
				_hits.clear();
			} else {
				_hits.erase(_hits.begin(), _hits.begin() + n);
			}
			_hitsDropped = 0;
		}
		return n;
	}

	DllExport uint32_t __stdcall AutomationBreakpointCount()
	{
		auto lock = std::unique_lock<std::mutex>(_debugMutex);
		uint32_t n = 0;
		for(AutomationBreakpointPolicy& policy : _bpPolicies) {
			if(policy.Enabled) {
				n++;
			}
		}
		return n;
	}

	DllExport bool __stdcall AutomationGetLayers(AutomationLayerState& layers)
	{
		EnsureAutomationState();
		memset(&layers, 0, sizeof(layers));
		if(!_emu->IsRunning()) {
			return false;
		}
		if(_emu->GetConsoleType() != ConsoleType::Snes) {
			layers.Supported = 0;
			return true;
		}
		SnesConfig snes = _emu->GetSettings()->GetSnesConfig();
		layers.Supported = 1;
		layers.Bg1 = snes.HideBgLayer1 ? 0 : 1;
		layers.Bg2 = snes.HideBgLayer2 ? 0 : 1;
		layers.Bg3 = snes.HideBgLayer3 ? 0 : 1;
		layers.Bg4 = snes.HideBgLayer4 ? 0 : 1;
		layers.Sprites = snes.HideSprites ? 0 : 1;
		return true;
	}

	DllExport bool __stdcall AutomationSetLayers(AutomationLayerState layers)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning() || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesConfig snes = _emu->GetSettings()->GetSnesConfig();
		snes.HideBgLayer1 = layers.Bg1 == 0;
		snes.HideBgLayer2 = layers.Bg2 == 0;
		snes.HideBgLayer3 = layers.Bg3 == 0;
		snes.HideBgLayer4 = layers.Bg4 == 0;
		snes.HideSprites = layers.Sprites == 0;
		_emu->GetSettings()->SetSnesConfig(snes);
		return true;
	}

	DllExport void __stdcall AutomationGetSpeed(AutomationSpeedState& speed)
	{
		EnsureAutomationState();
		memset(&speed, 0, sizeof(speed));
		speed.Percent = _speedPercent;
		speed.Unthrottled = _speedUnthrottled ? 1 : 0;
		speed.Frameskip = 0;
		speed.FrameSkippingDisabled = _emu->GetSettings()->GetSnesConfig().DisableFrameSkipping ? 1 : 0;
		speed.MaximumSpeed = _emu->GetSettings()->CheckFlag(EmulationFlags::MaximumSpeed) ? 1 : 0;
	}

	DllExport bool __stdcall AutomationSetSpeed(uint32_t hasPercent, uint32_t percent, uint32_t hasFrameskip, uint32_t frameskip, uint32_t hasUnthrottled, uint32_t unthrottled)
	{
		EnsureAutomationState();
		if(hasFrameskip && frameskip > 0) {
			return false;
		}
		if(hasPercent) {
			if(percent < 1) {
				percent = 1;
			}
			if(percent > 5000) {
				percent = 5000;
			}
			_speedPercent = percent;
			EmulationConfig cfg = _emu->GetSettings()->GetEmulationConfig();
			cfg.EmulationSpeed = percent;
			_emu->GetSettings()->SetEmulationConfig(cfg);
		}
		if(hasUnthrottled) {
			_speedUnthrottled = unthrottled != 0;
			_emu->GetSettings()->SetFlagState(EmulationFlags::MaximumSpeed, _speedUnthrottled);
		}
		if(hasFrameskip) {
			SnesConfig snes = _emu->GetSettings()->GetSnesConfig();
			snes.DisableFrameSkipping = true;
			_emu->GetSettings()->SetSnesConfig(snes);
			_keepFrameSkippingDisabled = true;
		}
		return true;
	}

	DllExport void __stdcall AutomationGetTiming(uint64_t& masterClock, uint32_t& masterClockRate, uint32_t& frameCount)
	{
		EnsureAutomationState();
		masterClock = 0;
		masterClockRate = 0;
		frameCount = _emu->GetFrameCount();
		if(!_emu->IsRunning()) {
			return;
		}
		CpuType cpu = CpuType::Snes;
		vector<CpuType> cpus = _emu->GetCpuTypes();
		if(!cpus.empty()) {
			cpu = cpus[0];
		}
		TimingInfo timing = _emu->GetTimingInfo(cpu);
		masterClock = timing.MasterClock ? timing.MasterClock : _emu->GetMasterClock();
		masterClockRate = timing.MasterClockRate ? timing.MasterClockRate : _emu->GetMasterClockRate();
		frameCount = timing.FrameCount ? timing.FrameCount : _emu->GetFrameCount();
	}

	DllExport void __stdcall AutomationGetVisibleSize(uint32_t& width, uint32_t& height)
	{
		EnsureAutomationState();
		GetVisibleScreenSize(width, height);
	}

	DllExport uint32_t __stdcall AutomationGetCpuTypes(uint32_t output[], uint32_t maxCount)
	{
		vector<CpuType> cpus = _emu->IsRunning() ? _emu->GetCpuTypes() : vector<CpuType> {};
		uint32_t n = 0;
		for(CpuType cpu : cpus) {
			if(output && n < maxCount) {
				output[n] = (uint32_t)cpu;
			}
			n++;
		}
		return n;
	}

	DllExport bool __stdcall AutomationStep(uint32_t type, uint32_t count, uint32_t timeoutMs, uint32_t& error)
	{
		EnsureAutomationState();
		error = 0;
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			error = 5;
			return false;
		}
		if(count == 0) {
			count = 1;
		}
		bool stepBack = type >= 8 && type <= 10;
		if(timeoutMs == 0) {
			timeoutMs = stepBack ? 15000 : 5000;
		}
		if(stepBack && AutomationHistoryFrames() == 0) {
			error = 2;
			return false;
		}
		CpuType cpu = dbg->GetMainCpuType();
		StepType stepType = StepType::Step;
		int32_t stepCount = (int32_t)count;
		switch(type) {
			case 1: stepType = StepType::StepOver; break;
			case 2: stepType = StepType::StepOut; break;
			case 3: stepType = StepType::CpuCycleStep; break;
			case 4: stepType = StepType::PpuScanline; break;
			case 5: stepType = StepType::PpuFrame; break;
			case 6: stepType = StepType::RunToNmi; break;
			case 7: stepType = StepType::RunToIrq; break;
			case 8:
				stepType = StepType::StepBack;
				stepCount = (int32_t)StepBackType::Instruction;
				break;
			case 9:
				stepType = StepType::StepBack;
				stepCount = (int32_t)StepBackType::Scanline;
				break;
			case 10:
				stepType = StepType::StepBack;
				stepCount = (int32_t)StepBackType::Frame;
				break;
			default: stepType = StepType::Step; break;
		}

		uint32_t repeats = stepBack ? count : 1;
		if(!stepBack) {
			stepCount = (int32_t)count;
		}
		for(uint32_t i = 0; i < repeats; i++) {
			_automationState->ClearBreak();
			dbg->Step(cpu, stepCount, stepType, BreakSource::Unspecified);
			bool ok = WaitUntil([&]() {
				Debugger* d = GetAutomationDebugger();
				if(!_emu->IsRunning()) {
					return true;
				}
				//A leftover pause from the previous break is still paused, but ClearBreak()
				//dropped that notification. The step is done only after a new CodeBreak.
				//WAI/STP halt steps can complete without advancing the master clock.
				return d && d->IsPaused() && _automationState->HasBreak();
			},
				timeoutMs);
			if(!ok) {
				error = 1;
				AutomationPause();
				return false;
			}
		}
		AutomationPause();
		return true;
	}

	DllExport void __stdcall AutomationGetRewindInfo(AutomationRewindInfo& info)
	{
		EnsureAutomationState();
		memset(&info, 0, sizeof(info));
		if(!_emu->IsRunning()) {
			return;
		}
		info.Enabled = _emu->GetSettings()->GetPreferences().RewindBufferSize > 0 ? 1 : 0;
		info.BufferMb = _emu->GetSettings()->GetPreferences().RewindBufferSize;
		info.HistoryFrames = AutomationHistoryFrames();
		RewindStats stats = _emu->GetRewindManager()->GetStats();
		info.HistoryBlocks = stats.HistorySize;
		info.MemoryBytes = stats.MemoryUsage;
	}

	DllExport bool __stdcall AutomationRewind(uint32_t frames, uint32_t timeoutMs, uint32_t& error)
	{
		EnsureAutomationState();
		error = 0;
		if(!_emu->IsRunning()) {
			error = 5;
			return false;
		}
		if(!_emu->IsPaused()) {
			error = 3;
			return false;
		}
		MovieManager* movies = _emu->GetMovieManager();
		if(movies && (movies->Playing() || movies->Recording())) {
			error = 4;
			return false;
		}
		if(frames == 0) {
			frames = 1;
		}
		if(timeoutMs == 0) {
			timeoutMs = 20000;
		}
		if(AutomationHistoryFrames() < frames) {
			error = 2;
			return false;
		}

		RewindManager* rewind = _emu->GetRewindManager();
		deque<RewindData> history = rewind->GetHistory();
		int32_t block = (int32_t)history.size() - 1;
		uint32_t remaining = frames;
		uint32_t framesIntoBlock = 0;
		while(block >= 0) {
			uint32_t inBlock = history[block].FrameCount > 0 ? (uint32_t)history[block].FrameCount : 0;
			if(inBlock >= remaining) {
				framesIntoBlock = inBlock - remaining;
				remaining = 0;
				break;
			}
			remaining -= inBlock;
			block--;
		}
		if(remaining > 0 || block < 0 || history[block].GetStateSize() == 0) {
			error = 2;
			return false;
		}

		AutomationPause();
		{
			auto lock = _emu->AcquireLock();
			history[block].LoadState(_emu.get(), history, block, true);
		}
		_automationState->Invalidate();
		_automationState->ClearBreak();

		AutomationReplayInput replay;
		if(framesIntoBlock > 0) {
			for(int port = 0; port < BaseControlDevice::PortCount; port++) {
				deque<ControlDeviceState>& logs = history[block].InputLogs[port];
				uint32_t keep = framesIntoBlock;
				if(logs.size() < keep) {
					keep = (uint32_t)logs.size();
				}
				for(uint32_t i = 0; i < keep; i++) {
					replay.Logs[port].push_back(logs[i]);
				}
			}
			_emu->RegisterInputProvider(&replay);
			for(uint32_t i = 0; i < framesIntoBlock; i++) {
				if(!AutomationAdvanceReplayFrame(timeoutMs)) {
					_emu->UnregisterInputProvider(&replay);
					error = 1;
					AutomationPause();
					return false;
				}
			}
			_emu->UnregisterInputProvider(&replay);
		}

		rewind->InitHistory();
		_automationState->Invalidate();
		_automationState->ClearBreak();
		AutomationPause();
		_emu->GetVideoDecoder()->WaitForAsyncFrameDecode();
		return true;
	}

	DllExport bool __stdcall AutomationEval(const char* expression, int64_t& value, int32_t& resultType)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		value = 0;
		resultType = (int32_t)EvalResultType::Invalid;
		if(!dbg || !expression || !_emu->IsRunning()) {
			return false;
		}
		EvalResultType type = EvalResultType::Invalid;
		value = dbg->EvaluateExpression(expression, dbg->GetMainCpuType(), type, false);
		resultType = (int32_t)type;
		return type == EvalResultType::Numeric || type == EvalResultType::Boolean;
	}

	DllExport uint32_t __stdcall AutomationGetCallstack(uint32_t sources[], uint32_t targets[], uint32_t returns[], uint32_t flags[], uint32_t maxCount)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return 0;
		}
		CallstackManager* mgr = dbg->GetCallstackManager(dbg->GetMainCpuType());
		if(!mgr) {
			return 0;
		}
		uint32_t size = 256;
		vector<StackFrameInfo> frames(size);
		mgr->GetCallstack(frames.data(), size);
		uint32_t n = size < maxCount ? size : maxCount;
		for(uint32_t i = 0; i < n; i++) {
			if(sources) {
				sources[i] = frames[i].Source;
			}
			if(targets) {
				targets[i] = frames[i].Target;
			}
			if(returns) {
				returns[i] = frames[i].Return;
			}
			if(flags) {
				flags[i] = (uint32_t)frames[i].Flags;
			}
		}
		return size;
	}

	DllExport bool __stdcall AutomationGetSnesCpuState(AutomationCpuRegisters& regs)
	{
		return AutomationGetRegisters(regs);
	}

	DllExport bool __stdcall AutomationSetSnesCpuState(AutomationCpuRegisters regs)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesCpuState cpu = {};
		dbg->GetCpuState(cpu, CpuType::Snes);
		cpu.A = (uint16_t)regs.A;
		cpu.X = (uint16_t)regs.X;
		cpu.Y = (uint16_t)regs.Y;
		cpu.SP = (uint16_t)regs.SP;
		cpu.D = (uint16_t)regs.D;
		cpu.PC = (uint16_t)regs.PC;
		cpu.K = (uint8_t)regs.K;
		cpu.DBR = (uint8_t)regs.DBR;
		cpu.PS = (uint8_t)regs.PS;
		cpu.EmulationMode = regs.EmulationMode != 0;
		dbg->SetCpuState(cpu, CpuType::Snes);
		return true;
	}

	DllExport bool __stdcall AutomationGetSnesPpuState(uint32_t& cycle, uint32_t& scanline, uint32_t& hclock, uint32_t& frameCount, uint32_t& bgMode, uint32_t& forcedBlank, uint32_t& brightness, uint32_t& overscan)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesPpuState ppu = {};
		dbg->GetPpuState(ppu, CpuType::Snes);
		cycle = ppu.Cycle;
		scanline = ppu.Scanline;
		hclock = ppu.HClock;
		frameCount = ppu.FrameCount;
		bgMode = ppu.BgMode;
		forcedBlank = ppu.ForcedBlank ? 1 : 0;
		brightness = ppu.ScreenBrightness;
		overscan = ppu.OverscanMode ? 1 : 0;
		return true;
	}

	DllExport bool __stdcall AutomationSetSnesPpuState(uint32_t hasBgMode, uint32_t bgMode, uint32_t hasForcedBlank, uint32_t forcedBlank, uint32_t hasBrightness, uint32_t brightness)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || _emu->GetConsoleType() != ConsoleType::Snes) {
			return false;
		}
		SnesPpuState ppu = {};
		dbg->GetPpuState(ppu, CpuType::Snes);
		if(hasBgMode) {
			ppu.BgMode = (uint8_t)bgMode;
		}
		if(hasForcedBlank) {
			ppu.ForcedBlank = forcedBlank != 0;
		}
		if(hasBrightness) {
			ppu.ScreenBrightness = (uint8_t)brightness;
		}
		dbg->SetPpuState(ppu, CpuType::Snes);
		return true;
	}

	DllExport bool __stdcall AutomationSetTrace(uint32_t enabled)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		ITraceLogger* logger = dbg->GetTraceLogger(dbg->GetMainCpuType());
		if(!logger) {
			return false;
		}
		TraceLoggerOptions options = {};
		options.Enabled = enabled != 0;
		options.IndentCode = false;
		options.UseLabels = true;
		logger->SetOptions(options);
		return true;
	}

	DllExport uint32_t __stdcall AutomationGetTrace(char output[], uint32_t rowStride, uint32_t startOffset, uint32_t maxCount, uint32_t pcs[])
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || maxCount == 0) {
			return 0;
		}
		vector<TraceRow> rows(maxCount);
		uint32_t n = dbg->GetExecutionTrace(rows.data(), startOffset, maxCount);
		for(uint32_t i = 0; i < n; i++) {
			if(pcs) {
				pcs[i] = rows[i].ProgramCounter;
			}
			if(output && rowStride > 0) {
				StringUtilities::CopyToBuffer(string(rows[i].LogOutput, rows[i].LogSize), output + i * rowStride, rowStride);
			}
		}
		return n;
	}

	DllExport void __stdcall AutomationClearTrace()
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(dbg) {
			dbg->ClearExecutionTrace();
		}
	}

	DllExport bool __stdcall AutomationFreeze(uint32_t start, uint32_t end, uint32_t freeze)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		FrozenAddressManager* mgr = dbg->GetFrozenAddressManager(dbg->GetMainCpuType());
		if(!mgr) {
			return false;
		}
		if(end < start) {
			end = start;
		}
		mgr->UpdateFrozenAddresses(start, end, freeze != 0);
		return true;
	}

	DllExport uint32_t __stdcall AutomationGetFrozen(uint32_t start, uint32_t length, uint8_t output[])
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || length == 0) {
			return 0;
		}
		FrozenAddressManager* mgr = dbg->GetFrozenAddressManager(dbg->GetMainCpuType());
		if(!mgr) {
			return 0;
		}
		vector<bool> flags(length);
		//GetFrozenState writes bools; copy into bytes.
		vector<uint8_t> tmp(length);
		bool* bools = new bool[length];
		mgr->GetFrozenState(start, start + length - 1, bools);
		uint32_t frozen = 0;
		for(uint32_t i = 0; i < length; i++) {
			if(output) {
				output[i] = bools[i] ? 1 : 0;
			}
			if(bools[i]) {
				frozen++;
			}
		}
		delete[] bools;
		return frozen;
	}

	DllExport bool __stdcall AutomationGetAccessCounts(uint32_t memoryType, uint32_t offset, uint32_t length, uint32_t readCounts[], uint32_t writeCounts[], uint32_t execCounts[])
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || length == 0) {
			return false;
		}
		MemoryAccessCounter* counter = dbg->GetMemoryAccessCounter();
		if(!counter) {
			return false;
		}
		vector<AddressCounters> counts(length);
		counter->GetAccessCounts(offset, length, (MemoryType)memoryType, counts.data());
		for(uint32_t i = 0; i < length; i++) {
			if(readCounts) {
				readCounts[i] = counts[i].ReadCounter;
			}
			if(writeCounts) {
				writeCounts[i] = counts[i].WriteCounter;
			}
			if(execCounts) {
				execCounts[i] = counts[i].ExecCounter;
			}
		}
		return true;
	}

	DllExport void __stdcall AutomationResetAccessCounts()
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(dbg && dbg->GetMemoryAccessCounter()) {
			dbg->GetMemoryAccessCounter()->ResetCounts();
		}
	}

	DllExport bool __stdcall AutomationGetCdlStats(uint32_t memoryType, uint32_t& codeBytes, uint32_t& dataBytes, uint32_t& totalBytes, uint32_t& jumpTargets, uint32_t& functions)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		CdlManager* cdl = dbg->GetCdlManager();
		if(!cdl) {
			return false;
		}
		CdlStatistics stats = cdl->GetCdlStatistics((MemoryType)memoryType);
		codeBytes = stats.CodeBytes;
		dataBytes = stats.DataBytes;
		totalBytes = stats.TotalBytes;
		jumpTargets = stats.JumpTargetCount;
		functions = stats.FunctionCount;
		return true;
	}

	DllExport uint32_t __stdcall AutomationGetCdlData(uint32_t memoryType, uint32_t offset, uint32_t length, uint8_t output[])
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || !output || length == 0) {
			return 0;
		}
		CdlManager* cdl = dbg->GetCdlManager();
		if(!cdl) {
			return 0;
		}
		cdl->GetCdlData(offset, length, (MemoryType)memoryType, output);
		return length;
	}

	DllExport bool __stdcall AutomationSetLabel(uint32_t address, uint32_t memoryType, const char* label, const char* comment)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		LabelManager* labels = dbg->GetLabelManager();
		if(!labels) {
			return false;
		}
		labels->SetLabel(address, (MemoryType)memoryType, label ? label : "", comment ? comment : "");
		return true;
	}

	DllExport void __stdcall AutomationClearLabels()
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(dbg && dbg->GetLabelManager()) {
			dbg->GetLabelManager()->ClearLabels();
		}
	}

	DllExport bool __stdcall AutomationGetLabel(uint32_t address, uint32_t memoryType, char* outLabel, uint32_t maxLength)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || !outLabel || maxLength == 0) {
			return false;
		}
		LabelManager* labels = dbg->GetLabelManager();
		if(!labels) {
			return false;
		}
		AddressInfo info = { (int32_t)address, (MemoryType)memoryType };
		string label = labels->GetLabel(info);
		StringUtilities::CopyToBuffer(label, outLabel, maxLength);
		return !label.empty();
	}

	DllExport uint32_t __stdcall AutomationTakeEventSnapshot(uint32_t forAutoRefresh)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return 0;
		}
		CpuType cpu = dbg->GetMainCpuType();
		EnableEventCategories(dbg, cpu);
		BaseEventManager* events = dbg->GetEventManager(cpu);
		if(!events) {
			return 0;
		}
		events->TakeEventSnapshot(forAutoRefresh != 0);
		_eventSnapshotReady = true;
		return events->GetEventCount();
	}

	DllExport uint32_t __stdcall AutomationGetDebugEvents(AutomationDebugEvent output[], uint32_t maxCount, uint32_t offset, uint32_t& total)
	{
		EnsureAutomationState();
		total = 0;
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return 0;
		}
		if(!_eventSnapshotReady) {
			AutomationTakeEventSnapshot(0);
		}
		CpuType cpu = dbg->GetMainCpuType();
		BaseEventManager* events = dbg->GetEventManager(cpu);
		if(!events) {
			return 0;
		}
		uint32_t count = events->GetEventCount();
		total = count;
		if(count == 0 || maxCount == 0) {
			return 0;
		}
		vector<DebugEventInfo> native(count);
		uint32_t written = count;
		events->GetEvents(native.data(), written);
		if(offset >= written) {
			return 0;
		}
		uint32_t n = 0;
		for(uint32_t i = offset; i < written && n < maxCount; i++) {
			if(output) {
				output[n].Type = (uint32_t)native[i].Type;
				output[n].ProgramCounter = native[i].ProgramCounter;
				output[n].Scanline = native[i].Scanline;
				output[n].Cycle = native[i].Cycle;
				output[n].Address = native[i].Operation.Address;
				output[n].Value = native[i].Operation.Value;
				output[n].Flags = native[i].Flags;
				output[n].Color = native[i].Color;
				output[n].HasAddress = native[i].Type == DebugEventType::Register || native[i].Type == DebugEventType::DmcDmaRead || native[i].Type == DebugEventType::DmaRead ? 1 : 0;
			}
			n++;
		}
		return n;
	}

	DllExport bool __stdcall AutomationGetEventViewerEvent(uint16_t scanline, uint16_t cycle, AutomationDebugEvent& output)
	{
		EnsureAutomationState();
		memset(&output, 0, sizeof(output));
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		if(!_eventSnapshotReady) {
			AutomationTakeEventSnapshot(0);
		}
		CpuType cpu = dbg->GetMainCpuType();
		BaseEventManager* events = dbg->GetEventManager(cpu);
		if(!events) {
			return false;
		}
		DebugEventInfo evt = events->GetEvent(scanline, cycle);
		if(evt.ProgramCounter == 0xFFFFFFFF) {
			return false;
		}
		output.Type = (uint32_t)evt.Type;
		output.ProgramCounter = evt.ProgramCounter;
		output.Scanline = evt.Scanline;
		output.Cycle = evt.Cycle;
		output.Address = evt.Operation.Address;
		output.Value = evt.Operation.Value;
		output.Flags = evt.Flags;
		output.Color = evt.Color;
		output.HasAddress = evt.Type == DebugEventType::Register || evt.Type == DebugEventType::DmcDmaRead || evt.Type == DebugEventType::DmaRead ? 1 : 0;
		return true;
	}

	DllExport bool __stdcall AutomationGetEventPreview(uint8_t* pngBuffer, uint32_t maxLength, uint32_t& pngSize, uint32_t& width, uint32_t& height)
	{
		EnsureAutomationState();
		pngSize = 0;
		width = 0;
		height = 0;
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		if(!_eventSnapshotReady) {
			AutomationTakeEventSnapshot(0);
		}
		CpuType cpu = dbg->GetMainCpuType();
		BaseEventManager* events = dbg->GetEventManager(cpu);
		if(!events) {
			return false;
		}
		FrameInfo size = events->GetDisplayBufferSize();
		if(size.Width == 0 || size.Height == 0 || size.Width > 2048 || size.Height > 2048) {
			return false;
		}
		vector<uint32_t> pixels(size.Width * size.Height);
		events->GetDisplayBuffer(pixels.data(), (uint32_t)pixels.size());
		vector<uint8_t> png;
		if(!EncodeArgbPng(pixels.data(), size.Width, size.Height, png)) {
			return false;
		}
		pngSize = (uint32_t)png.size();
		width = size.Width;
		height = size.Height;
		if(pngBuffer && maxLength > 0) {
			if(png.size() > maxLength) {
				return false;
			}
			memcpy(pngBuffer, png.data(), png.size());
		}
		return true;
	}

	DllExport bool __stdcall AutomationGetPpuView(
		uint32_t kind,
		uint32_t preview,
		uint32_t layer,
		uint32_t start,
		uint32_t columns,
		uint32_t rows,
		uint32_t format,
		uint32_t paletteIndex,
		AutomationPpuViewInfo& info,
		AutomationSpriteRow sprites[],
		uint32_t maxSprites,
		uint8_t* cgram,
		uint32_t maxCgram,
		uint8_t* pngBuffer,
		uint32_t maxPng)
	{
		EnsureAutomationState();
		memset(&info, 0, sizeof(info));
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return false;
		}
		CpuType cpu = dbg->GetMainCpuType();
		PpuTools* tools = dbg->GetPpuTools(cpu);
		MemoryDumper* dumper = dbg->GetMemoryDumper();
		if(!tools || !dumper) {
			return false;
		}

		vector<uint8_t> ppuBuf(65536, 0);
		vector<uint8_t> toolsBuf(65536, 0);
		dbg->GetPpuState(*(BaseState*)ppuBuf.data(), cpu);
		tools->GetPpuToolsState(*(BaseState*)toolsBuf.data());

		DebugPaletteInfo palette = tools->GetPaletteInfo({});
		vector<uint32_t> rgb(512);
		uint32_t colorCount = palette.ColorCount < 512 ? palette.ColorCount : 512;
		for(uint32_t i = 0; i < colorCount; i++) {
			rgb[i] = palette.RgbPalette[i];
		}

		info.Kind = kind;
		info.ColorCount = palette.ColorCount;
		info.Valid = 1;

		if(kind == 3) {
			MemoryType palType = palette.HasMemType ? palette.PaletteMemType : DefaultPaletteMemory(_emu->GetConsoleType());
			uint32_t palSize = palType != MemoryType::None ? dumper->GetMemorySize(palType) : 0;
			info.Domain = (uint32_t)palType;
			info.CgramSize = palSize;
			if(cgram && maxCgram > 0 && palSize > 0) {
				uint32_t copy = palSize < maxCgram ? palSize : maxCgram;
				dumper->GetMemoryValues(palType, 0, copy - 1, cgram);
			}
			if(preview) {
				uint32_t cols = 16;
				uint32_t rowsPal = colorCount == 0 ? 1 : (colorCount + cols - 1) / cols;
				uint32_t cell = 8;
				uint32_t w = cols * cell;
				uint32_t h = rowsPal * cell;
				vector<uint32_t> pixels(w * h, 0xFF000000);
				for(uint32_t i = 0; i < colorCount; i++) {
					uint32_t cx = (i % cols) * cell;
					uint32_t cy = (i / cols) * cell;
					uint32_t color = rgb[i] | 0xFF000000;
					for(uint32_t y = 0; y < cell; y++) {
						for(uint32_t x = 0; x < cell; x++) {
							pixels[(cy + y) * w + (cx + x)] = color;
						}
					}
				}
				vector<uint8_t> png;
				if(EncodeArgbPng(pixels.data(), w, h, png)) {
					info.PreviewWidth = w;
					info.PreviewHeight = h;
					info.PngSize = (uint32_t)png.size();
					if(pngBuffer && maxPng >= png.size()) {
						memcpy(pngBuffer, png.data(), png.size());
					}
				}
			}
			return true;
		}

		MemoryType vramType = DefaultVramMemory(_emu->GetConsoleType(), dumper);
		MemoryType spriteType = DefaultSpriteMemory(_emu->GetConsoleType());
		uint32_t vramSize = dumper->GetMemorySize(vramType);
		vector<uint8_t> vram(vramSize ? vramSize : 1);
		if(vramSize > 0) {
			dumper->GetMemoryState(vramType, vram.data());
		}
		uint32_t spriteRamSize = spriteType != MemoryType::None ? dumper->GetMemorySize(spriteType) : 0;
		vector<uint8_t> spriteRam(spriteRamSize ? spriteRamSize : 1);
		if(spriteRamSize > 0) {
			dumper->GetMemoryState(spriteType, spriteRam.data());
		}

		if(kind == 0) {
			if(columns == 0) {
				columns = 16;
			}
			if(rows == 0) {
				rows = 16;
			}
			if(columns > 32) {
				columns = 32;
			}
			if(rows > 32) {
				rows = 32;
			}
			GetTileViewOptions options = {};
			options.MemType = vramType;
			options.Format = format == 0xFFFFFFFF ? DefaultTileFormat(cpu) : (TileFormat)format;
			options.Layout = TileLayout::Normal;
			options.Filter = TileFilter::None;
			options.Background = TileBackground::Default;
			options.Width = (int32_t)columns;
			options.Height = (int32_t)rows;
			options.StartAddress = (int32_t)start;
			options.Palette = (int32_t)paletteIndex;
			options.UseGrayscalePalette = false;
			info.Width = columns * 8;
			info.Height = rows * 8;
			info.Columns = columns;
			info.Rows = rows;
			info.Format = (uint32_t)options.Format;
			info.Domain = (uint32_t)vramType;
			info.Start = start;
			info.Palette = paletteIndex;
			if(preview) {
				vector<uint32_t> pixels(info.Width * info.Height);
				tools->GetTileView(options, vram.data(), vramSize, rgb.data(), pixels.data());
				vector<uint8_t> png;
				if(EncodeArgbPng(pixels.data(), info.Width, info.Height, png)) {
					info.PreviewWidth = info.Width;
					info.PreviewHeight = info.Height;
					info.PngSize = (uint32_t)png.size();
					if(pngBuffer && maxPng >= png.size()) {
						memcpy(pngBuffer, png.data(), png.size());
					}
				}
			}
			return true;
		}

		if(kind == 1) {
			GetTilemapOptions options = {};
			options.Layer = (uint8_t)layer;
			options.DisplayMode = TilemapDisplayMode::Default;
			options.Background = TilemapBackground::Default;
			FrameInfo size = tools->GetTilemapSize(options, *(BaseState*)ppuBuf.data());
			info.Layer = layer;
			info.Width = size.Width;
			info.Height = size.Height;
			vector<uint32_t> pixels(1, 0);
			if(size.Width > 0 && size.Height > 0 && size.Width <= 2048 && size.Height <= 2048) {
				pixels.assign(size.Width * size.Height, 0);
			}
			DebugTilemapInfo tilemap = tools->GetTilemap(options, *(BaseState*)ppuBuf.data(), *(BaseState*)toolsBuf.data(), vram.data(), rgb.data(), pixels.data());
			info.Bpp = tilemap.Bpp;
			info.TileWidth = tilemap.TileWidth;
			info.TileHeight = tilemap.TileHeight;
			info.ScrollX = tilemap.ScrollX;
			info.ScrollY = tilemap.ScrollY;
			info.ScrollWidth = tilemap.ScrollWidth;
			info.ScrollHeight = tilemap.ScrollHeight;
			info.RowCount = tilemap.RowCount;
			info.ColumnCount = tilemap.ColumnCount;
			info.TilemapAddress = tilemap.TilemapAddress;
			info.TilesetAddress = tilemap.TilesetAddress;
			info.Format = (uint32_t)tilemap.Format;
			if(preview && !pixels.empty()) {
				vector<uint8_t> png;
				if(EncodeArgbPng(pixels.data(), size.Width, size.Height, png)) {
					info.PreviewWidth = size.Width;
					info.PreviewHeight = size.Height;
					info.PngSize = (uint32_t)png.size();
					if(pngBuffer && maxPng >= png.size()) {
						memcpy(pngBuffer, png.data(), png.size());
					}
				}
			}
			return true;
		}

		if(kind == 2) {
			GetSpritePreviewOptions options = {};
			options.Background = SpriteBackground::Gray;
			options.Filter = SpriteViewerFilter::Both;
			DebugSpritePreviewInfo previewInfo = tools->GetSpritePreviewInfo(options, *(BaseState*)ppuBuf.data(), *(BaseState*)toolsBuf.data());
			uint32_t spriteCount = previewInfo.SpriteCount;
			if(spriteCount > 256) {
				spriteCount = 256;
			}
			vector<DebugSpriteInfo> native(spriteCount ? spriteCount : 1);
			vector<uint32_t> spritePreviews((spriteCount ? spriteCount : 1) * 128 * 128);
			uint32_t screenW = previewInfo.Width;
			uint32_t screenH = previewInfo.Height;
			if(screenW == 0 || screenH == 0 || screenW > 1024 || screenH > 1024) {
				screenW = 1;
				screenH = 1;
			}
			vector<uint32_t> screen(screenW * screenH, 0);
			tools->GetSpriteList(options, *(BaseState*)ppuBuf.data(), *(BaseState*)toolsBuf.data(), vram.data(), spriteRamSize ? spriteRam.data() : nullptr, rgb.data(), native.data(), spritePreviews.data(), screen.data());
			uint32_t visible = 0;
			uint32_t written = 0;
			for(uint32_t i = 0; i < spriteCount; i++) {
				if(native[i].Visibility == SpriteVisibility::Visible) {
					visible++;
				}
				if(sprites && written < maxSprites) {
					sprites[written].Index = native[i].SpriteIndex >= 0 ? native[i].SpriteIndex : (int16_t)i;
					sprites[written].X = native[i].X;
					sprites[written].Y = native[i].Y;
					sprites[written].Width = native[i].Width;
					sprites[written].Height = native[i].Height;
					sprites[written].Tile = native[i].TileIndex;
					sprites[written].Palette = native[i].Palette;
					sprites[written].Visible = native[i].Visibility == SpriteVisibility::Visible ? 1 : 0;
					written++;
				}
			}
			info.SpriteCount = spriteCount;
			info.VisibleCount = visible;
			info.Width = screenW;
			info.Height = screenH;
			if(preview && previewInfo.Width > 0 && previewInfo.Height > 0) {
				vector<uint8_t> png;
				if(EncodeArgbPng(screen.data(), previewInfo.Width, previewInfo.Height, png)) {
					info.PreviewWidth = screenW;
					info.PreviewHeight = screenH;
					info.PngSize = (uint32_t)png.size();
					if(pngBuffer && maxPng >= png.size()) {
						memcpy(pngBuffer, png.data(), png.size());
					}
				}
			}
			return true;
		}

		return false;
	}

	DllExport uint32_t __stdcall AutomationAssemble(const char* code, uint32_t startAddress, int16_t output[], uint32_t maxCount)
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning() || !code || !output || maxCount == 0) {
			return 0;
		}
		IAssembler* assembler = dbg->GetAssembler(dbg->GetMainCpuType());
		if(!assembler) {
			return 0;
		}
		uint32_t size = assembler->AssembleCode(code, startAddress, output);
		return size < maxCount ? size : maxCount;
	}

	DllExport void __stdcall AutomationSetCheats(AutomationCheatCode codes[], uint32_t length)
	{
		EnsureAutomationState();
		if(!_emu->IsRunning() || !_emu->GetCheatManager()) {
			return;
		}
		vector<CheatCode> native(length);
		for(uint32_t i = 0; i < length; i++) {
			native[i] = {};
			native[i].Type = (CheatType)codes[i].Type;
			StringUtilities::CopyToBuffer(string(codes[i].Code), native[i].Code, sizeof(native[i].Code));
		}
		_emu->GetCheatManager()->SetCheats(native.data(), length);
	}

	DllExport void __stdcall AutomationClearCheats()
	{
		EnsureAutomationState();
		if(_emu->GetCheatManager()) {
			_emu->GetCheatManager()->ClearCheats();
		}
	}

	DllExport bool __stdcall AutomationConvertCheat(AutomationCheatCode input, AutomationInternalCheat& output)
	{
		EnsureAutomationState();
		memset(&output, 0, sizeof(output));
		if(!_emu->GetCheatManager()) {
			return false;
		}
		CheatCode native = {};
		native.Type = (CheatType)input.Type;
		StringUtilities::CopyToBuffer(string(input.Code), native.Code, sizeof(native.Code));
		InternalCheatCode converted = {};
		if(!_emu->GetCheatManager()->GetConvertedCheat(native, converted)) {
			return false;
		}
		output.MemType = (uint32_t)converted.MemType;
		output.Address = converted.Address;
		output.Compare = converted.Compare;
		output.Value = converted.Value;
		output.Type = (uint32_t)converted.Type;
		output.IsRamCode = converted.IsRamCode ? 1 : 0;
		output.IsAbsoluteAddress = converted.IsAbsoluteAddress ? 1 : 0;
		return true;
	}

	DllExport uint32_t __stdcall AutomationGetProfiler(AutomationProfiledFunction output[], uint32_t maxCount, uint32_t offset, uint32_t& total)
	{
		EnsureAutomationState();
		total = 0;
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return 0;
		}
		CallstackManager* mgr = dbg->GetCallstackManager(dbg->GetMainCpuType());
		if(!mgr || !mgr->GetProfiler()) {
			return 0;
		}
		uint32_t functionCount = 0;
		vector<ProfiledFunction> native(100000);
		mgr->GetProfiler()->GetProfilerData(native.data(), functionCount);
		vector<AutomationProfiledFunction> rows;
		rows.reserve(functionCount);
		LabelManager* labels = dbg->GetLabelManager();
		for(uint32_t i = 0; i < functionCount; i++) {
			if(native[i].Address.Address < 0 || native[i].Address.Type == MemoryType::None) {
				continue;
			}
			AutomationProfiledFunction row = {};
			row.Address = (uint32_t)native[i].Address.Address;
			row.MemoryType = (uint32_t)native[i].Address.Type;
			row.CallCount = native[i].CallCount;
			row.InclusiveCycles = native[i].InclusiveCycles;
			row.ExclusiveCycles = native[i].ExclusiveCycles;
			if(labels) {
				string name = labels->GetLabel(native[i].Address);
				StringUtilities::CopyToBuffer(name, row.Name, sizeof(row.Name));
			}
			rows.push_back(row);
		}
		total = (uint32_t)rows.size();
		if(offset >= rows.size() || maxCount == 0) {
			return 0;
		}
		uint32_t n = 0;
		for(uint32_t i = offset; i < rows.size() && n < maxCount; i++) {
			if(output) {
				output[n] = rows[i];
			}
			n++;
		}
		return n;
	}

	DllExport void __stdcall AutomationResetProfiler()
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return;
		}
		CallstackManager* mgr = dbg->GetCallstackManager(dbg->GetMainCpuType());
		if(mgr && mgr->GetProfiler()) {
			mgr->GetProfiler()->Reset();
		}
	}

	DllExport int32_t __stdcall AutomationGetProfilerCpuUsage()
	{
		EnsureAutomationState();
		Debugger* dbg = GetAutomationDebugger();
		if(!dbg || !_emu->IsRunning()) {
			return 0;
		}
		CallstackManager* mgr = dbg->GetCallstackManager(dbg->GetMainCpuType());
		if(!mgr || !mgr->GetProfiler()) {
			return 0;
		}
		mgr->GetProfiler()->UpdateCpuUsage();
		return (int32_t)mgr->GetProfiler()->GetCpuUsage();
	}
}
