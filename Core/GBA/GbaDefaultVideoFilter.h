#pragma once
#include "pch.h"
#include "Shared/Video/BaseVideoFilter.h"
#include "Shared/SettingTypes.h"

class Emulator;

class GbaDefaultVideoFilter : public BaseVideoFilter
{
private:
	uint32_t _calculatedPalette[0x8000] = {};
	VideoConfig _videoConfig = {};

	bool _gbaAdjustColors = false;

	void InitLookupTable();

	__forceinline uint32_t GetPixel(uint16_t* ppuFrame, uint32_t offset);

protected:
	void OnBeforeApplyFilter() override;
	FrameInfo GetFrameInfo() override;

public:
	GbaDefaultVideoFilter(Emulator* emu, bool applyNtscFilter);

	void ApplyFilter(uint16_t* ppuOutputBuffer) override;
};
