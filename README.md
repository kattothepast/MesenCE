# Mesen Community Edition

MesenCE is a headless multi-system emulator core for Windows and Linux. It supports NES, SNES, Game Boy (GB/SGB/GBC), Game Boy Advance, PC Engine, SMS/Game Gear, and WonderSwan (WS/WSC).

This fork keeps the emulation core, InteropDLL (`MesenCore`), the AutomationHost process, and the `mcp-mesen` sidecar. Desktop frontends are not part of this repository.

## Compiling

See [COMPILING.md](COMPILING.md)

## AutomationHost and MCP

Headless automation lives in `AutomationHost/` and the `mcp-mesen` sidecar in `mcp/`. The host currently targets **net9.0**. HTTP for the sidecar defaults to `127.0.0.1:8767`.

**Windows**

1. Build InteropDLL with MSBuild, `Release` / `x64` (produces `MesenCore.dll`).
2. `dotnet build AutomationHost/AutomationHost.csproj -c Release`

**Linux**

1. `make core` (produces `MesenCore.so`)
2. `dotnet build AutomationHost/AutomationHost.csproj -c Release` (host binary is `AutomationHost`)

**Sidecar**

```bash
cd mcp && npm install && npm run build && npm test
```

See [mcp/README.md](mcp/README.md) and [mcp/AGENTS.md](mcp/AGENTS.md).

CI for the host and sidecar is [`.github/workflows/mcp.yml`](.github/workflows/mcp.yml). Headless ROM tests are in [`.github/workflows/tests.yml`](.github/workflows/tests.yml).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Mesen is available under the GPL V3 license.  Full text here: <http://www.gnu.org/licenses/gpl-3.0.en.html>

Copyright (C) 2014-2026 Sour, 2026 contributors

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
