using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Mesen.AutomationHost.Native;
using Microsoft.Win32.SafeHandles;

namespace Mesen.AutomationHost
{
	internal static class Program
	{
		private const int StdOutputHandle = -11;

		[DllImport("kernel32.dll", SetLastError = true)]
		private static extern IntPtr GetStdHandle(int nStdHandle);

		[DllImport("kernel32.dll", SetLastError = true)]
		private static extern IntPtr GetCurrentProcess();

		[DllImport("kernel32.dll", SetLastError = true)]
		private static extern bool DuplicateHandle(IntPtr hSourceProcessHandle, IntPtr hSourceHandle, IntPtr hTargetProcessHandle, out IntPtr lpTargetHandle, uint dwDesiredAccess, bool bInheritHandle, uint dwOptions);

		[DllImport("libc", SetLastError = true)]
		private static extern int dup(int fd);

		private static int Main(string[] args)
		{
			Stream protocolOut = DuplicateStdout();
			Stream protocolIn = Console.OpenStandardInput();

			string? home = null;
			string? rom = null;
			for(int i = 0; i < args.Length; i++) {
				if(args[i] == "--home" && i + 1 < args.Length) {
					home = args[++i];
				} else if(args[i] == "--rom" && i + 1 < args.Length) {
					rom = args[++i];
				} else if(args[i] == "--help" || args[i] == "-h") {
					Console.Error.WriteLine("Usage: AutomationHost --home <dir> [--rom <path>]");
					Console.Error.WriteLine("Protocol: newline-delimited JSON on stdin/stdout. See PROTOCOL.md.");
					return 0;
				} else {
					Console.Error.WriteLine("Unknown argument: " + args[i]);
					return 2;
				}
			}

			if(string.IsNullOrWhiteSpace(home)) {
				Console.Error.WriteLine("Missing required --home directory.");
				return 2;
			}

			HostBootstrap? bootstrap = null;
			try {
				NativeApi.AutomationRedirectLogsToStderr();
				Console.SetOut(Console.Error);
				Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });

				bootstrap = new HostBootstrap(home);
				bootstrap.Start();

				EmulatorSession session = new(bootstrap);
				if(!string.IsNullOrWhiteSpace(rom)) {
					session.LoadRom(rom);
				}

				Console.Error.WriteLine("[AutomationHost] ready home=" + bootstrap.HomeFolder);
				ProtocolServer server = new(session, protocolIn, protocolOut);
				return server.Run();
			} catch(DllNotFoundException ex) {
				Console.Error.WriteLine("[AutomationHost] MesenCore was not found. Build the native core or set MESEN_CORE_PATH.");
				Console.Error.WriteLine(ex.Message);
				return 3;
			} catch(Exception ex) {
				Console.Error.WriteLine("[AutomationHost] fatal: " + ex);
				return 1;
			} finally {
				bootstrap?.Stop();
			}
		}

		private static Stream DuplicateStdout()
		{
			if(OperatingSystem.IsWindows()) {
				IntPtr stdout = GetStdHandle(StdOutputHandle);
				IntPtr process = GetCurrentProcess();
				if(!DuplicateHandle(process, stdout, process, out IntPtr duplicate, 0, false, 2)) {
					throw new IOException("Failed to duplicate stdout for the protocol stream.");
				}
				return new FileStream(new SafeFileHandle(duplicate, true), FileAccess.Write);
			}

			int copy = dup(1);
			if(copy < 0) {
				throw new IOException("Failed to duplicate stdout for the protocol stream.");
			}
			return new FileStream(new SafeFileHandle((IntPtr)copy, true), FileAccess.Write);
		}
	}
}
