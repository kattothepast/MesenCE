#pragma once

#if _WIN32 || _WIN64
	#define DllExport __declspec(dllexport)
#else
	#define __stdcall
	#define DllExport __attribute__((visibility("default")))
#endif