using System;
using System.Collections.Generic;
using Mesen.AutomationHost.Native;

namespace Mesen.AutomationHost
{
	internal static class MemoryDomains
	{
		private static readonly Dictionary<string, MemoryType> Map = BuildMap();

		public static string CanonicalName(MemoryType type)
		{
			string name = type.ToString();
			if(name.Length == 0) {
				return name;
			}
			return char.ToLowerInvariant(name[0]) + name.Substring(1);
		}

		public static List<string> AvailableNames()
		{
			List<string> names = new();
			foreach(MemoryType type in Enum.GetValues<MemoryType>()) {
				if(type == MemoryType.None) {
					continue;
				}
				uint size = 0;
				try {
					size = NativeApi.GetMemorySize(type);
				} catch {
					size = 0;
				}
				if(size > 0) {
					names.Add(CanonicalName(type));
				}
			}
			return names;
		}

		public static string DefaultDomain(string console)
		{
			return console switch {
				"nes" => "nesInternalRam",
				"gameboy" => "gbWorkRam",
				"gba" => "gbaIntWorkRam",
				"pcengine" => "pceWorkRam",
				"sms" => "smsWorkRam",
				"ws" => "wsWorkRam",
				_ => "snesWorkRam"
			};
		}

		public static bool TryResolve(string? name, out MemoryType type)
		{
			type = MemoryType.SnesWorkRam;
			if(string.IsNullOrWhiteSpace(name)) {
				return false;
			}
			return Map.TryGetValue(name.Trim(), out type);
		}

		private static Dictionary<string, MemoryType> BuildMap()
		{
			Dictionary<string, MemoryType> map = new(StringComparer.OrdinalIgnoreCase);
			foreach(MemoryType type in Enum.GetValues<MemoryType>()) {
				if(type == MemoryType.None) {
					continue;
				}
				map[CanonicalName(type)] = type;
				map[type.ToString()] = type;
			}
			return map;
		}
	}
}
