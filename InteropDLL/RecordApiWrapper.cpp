#include "Common.h"
#include "Core/Shared/Emulator.h"
#include "Core/Shared/Movies/MovieManager.h"
#include "Core/Shared/Movies/MovieTypes.h"

extern unique_ptr<Emulator> _emu;

extern "C"
{
	DllExport void __stdcall MoviePlay(char* filename)
	{
		_emu->GetMovieManager()->Play(string(filename));
	}

	DllExport void __stdcall MovieStop()
	{
		_emu->GetMovieManager()->Stop();
	}

	DllExport bool __stdcall MoviePlaying()
	{
		return _emu->GetMovieManager()->Playing();
	}

	DllExport bool __stdcall MovieRecording()
	{
		return _emu->GetMovieManager()->Recording();
	}

	DllExport void __stdcall MovieRecord(RecordMovieOptions options)
	{
		_emu->GetMovieManager()->Record(options);
	}
}
