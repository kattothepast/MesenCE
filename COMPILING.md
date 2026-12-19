# Compiling MesenCE

This repository builds a headless native core (`MesenCore`), the AutomationHost process, and the MCP sidecar.

## Windows

Requires Visual Studio 2022 or 2026 with the C++ toolchain, and the [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0).

1. Build InteropDLL as `Release` / `x64`:

```bat
msbuild Mesen.sln /p:Configuration=Release /p:Platform=x64 /t:InteropDLL
```

This produces `bin\win-x64\Release\MesenCore.dll`.

2. Build the host:

```bat
dotnet build AutomationHost/AutomationHost.csproj -c Release
```

The host binary is `AutomationHost/bin/Release/net9.0/AutomationHost.exe`. The native core is copied next to the host when `MesenCore.dll` is present.

## Linux

Requires Clang or GCC with C++17 support, and the [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0).

1. Build the native core:

```bash
make core
```

This produces `MesenCore.so` (typically under `InteropDLL/obj.linux-x64/`). Clang usually produces faster code than GCC (`USE_GCC=true make core`).

2. Build the host:

```bash
dotnet build AutomationHost/AutomationHost.csproj -c Release
```

The host binary is `AutomationHost/bin/Release/net9.0/AutomationHost`. Set `MESEN_CORE_PATH` to `MesenCore.so` when the host cannot load the library from its output directory.

## Sidecar

```bash
cd mcp && npm install && npm run build && npm test
```

See [mcp/README.md](mcp/README.md).
