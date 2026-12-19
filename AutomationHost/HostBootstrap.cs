using System;
using System.IO;
using Mesen.AutomationHost.Native;

namespace Mesen.AutomationHost
{
	internal sealed class HostBootstrap
	{
		public string HomeFolder { get; }

		public HostBootstrap(string homeFolder)
		{
			HomeFolder = Path.GetFullPath(homeFolder);
		}

		public void Start()
		{
			Directory.CreateDirectory(HomeFolder);
			Directory.CreateDirectory(Path.Combine(HomeFolder, "Saves"));
			Directory.CreateDirectory(Path.Combine(HomeFolder, "SaveStates"));
			Directory.CreateDirectory(Path.Combine(HomeFolder, "Screenshots"));
			Directory.CreateDirectory(Path.Combine(HomeFolder, "Firmware"));

			NativeApi.InitDll();
			NativeApi.InitializeEmu(HomeFolder, IntPtr.Zero, IntPtr.Zero, true, true, true, true);
			NativeApi.AutomationInit();
			NativeApi.AutomationApplyTestSettings();
			NativeApi.SetEmulationFlag(EmulationFlags.ConsoleMode, true);
			NativeApi.SetEmulationFlag(EmulationFlags.OutputToStdout, false);
			NativeApi.AutomationPause();
		}

		public void Stop()
		{
			try {
				if(NativeApi.IsRunning()) {
					NativeApi.Stop();
				}
			} catch(Exception ex) {
				Console.Error.WriteLine("[AutomationHost] Stop failed: " + ex.Message);
			}

			try {
				NativeApi.Release();
			} catch(Exception ex) {
				Console.Error.WriteLine("[AutomationHost] Release failed: " + ex.Message);
			}
		}
	}
}
