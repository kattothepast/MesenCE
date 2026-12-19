#pragma once
#include "pch.h"
#include "Shared/Video/BaseVideoFilter.h"

class WsConsole;
class Emulator;

class WsDefaultVideoFilter final : public BaseVideoFilter
{
private:
	Emulator* _emu = nullptr;
	WsConsole* _console = nullptr;
	uint32_t _calculatedPalette[0x1000] = {};
	VideoConfig _videoConfig = {};

	bool _adjustColors = false;

	void InitLookupTable();

protected:
	FrameInfo GetFrameInfo() override;

	void OnBeforeApplyFilter() override;

public:
	WsDefaultVideoFilter(Emulator* emu, WsConsole* console, bool applyNtscFilter);

	void ApplyFilter(uint16_t* ppuOutputBuffer) override;
};
