## Windows

1) Open the solution in Visual Studio (2022 or 2026)
2) Compile as `Release`/`x64`
3) Set the startup project to the `UI` project and run

## Linux

To build under Linux you need a version of Clang or GCC that supports C++17.  

Additionally, SDL2 and the [.NET 10 SDK](https://learn.microsoft.com/en-us/dotnet/core/install/linux) must also be installed.

Once SDL2 and the .NET 10 SDK are installed, run `make` to compile with Clang.  
To compile with GCC instead, use `USE_GCC=true make`.  
**Note:** Mesen usually runs faster when built with Clang instead of GCC.


## macOS

To build macOS, install SDL2 (i.e via Homebrew) and the [.NET 10 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0).  

Once SDL2 and the .NET 10 SDK are installed, run `make`.

## AutomationHost and MCP sidecar

The headless host currently targets **net9.0**. The GUI still uses the .NET SDK listed above.

### Windows

1. Build InteropDLL with MSBuild as `Release` / `x64`:

```bat
msbuild InteropDLL\InteropDLL.vcxproj /p:Configuration=Release /p:Platform=x64
```

2. Build the host:

```bat
dotnet build AutomationHost/AutomationHost.csproj -c Release
```

The host binary is `AutomationHost/bin/Release/net9.0/AutomationHost.exe`. Native core is `MesenCore.dll`.

### Linux

1. Build the native core:

```bash
make core
```

This produces `MesenCore.so` (typically under `InteropDLL/obj.linux-x64/`).

2. Build the host:

```bash
dotnet build AutomationHost/AutomationHost.csproj -c Release
```

The host binary is `AutomationHost/bin/Release/net9.0/AutomationHost`. Set `MESEN_CORE_PATH` to `MesenCore.so` when the host cannot load the library from its output directory.

### Sidecar

```bash
cd mcp && npm install && npm run build && npm test
```

See [mcp/README.md](mcp/README.md).