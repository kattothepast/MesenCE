using System;
using System.IO;
using System.Text;

namespace Mesen.AutomationHost.Tests
{
	internal static class SnesTestRom
	{
		public static string Write(string directory, string fileName, string title)
		{
			Directory.CreateDirectory(directory);
			string path = Path.Combine(directory, fileName);
			File.WriteAllBytes(path, Build(title));
			return path;
		}

		public static byte[] Build(string title)
		{
			byte[] rom = new byte[0x8000];
			int pc = 0;

			void Emit(params byte[] bytes)
			{
				foreach(byte b in bytes) {
					rom[pc++] = b;
				}
			}

			// Reset: native mode, 8-bit A, force blank, red backdrop, NMI on, screen on, WAI loop.
			Emit(0x78, 0x18, 0xFB);             // SEI CLC XCE
			Emit(0xC2, 0x30);                   // REP #$30
			Emit(0xA2, 0xFF, 0x1F, 0x9A);       // LDX #$1FFF TXS
			Emit(0xE2, 0x20);                   // SEP #$20
			Emit(0x9C, 0x10, 0x00, 0x9C, 0x11, 0x00, 0x9C, 0x12, 0x00); // STZ $0010-$0012
			Emit(0xA9, 0x80, 0x8D, 0x00, 0x21); // LDA #$80 STA $2100
			Emit(0x9C, 0x21, 0x21);             // STZ $2121
			Emit(0xA9, 0x1F, 0x8D, 0x22, 0x21); // LDA #$1F STA $2122
			Emit(0xA9, 0x00, 0x8D, 0x22, 0x21); // LDA #$00 STA $2122
			Emit(0xA9, 0x81, 0x8D, 0x00, 0x42); // LDA #$81 STA $4200 (NMI + auto joy)
			Emit(0xA9, 0x0F, 0x8D, 0x00, 0x21); // LDA #$0F STA $2100
			int loop = pc;
			Emit(0xCB);                         // WAI
			Emit(0x80, unchecked((byte)(loop - (pc + 2)))); // BRA loop

			int nmi = 0x0100;
			pc = nmi;
			Emit(0x08, 0xE2, 0x20);             // PHP SEP #$20
			Emit(0xAD, 0x10, 0x00, 0x1A, 0x8D, 0x10, 0x00); // INC $0010 frame counter
			int waitJoy = pc;
			Emit(0xAD, 0x12, 0x42, 0x29, 0x01); // LDA $4212 AND #$01
			Emit(0xD0, unchecked((byte)(waitJoy - (pc + 2))));
			Emit(0xAD, 0x18, 0x42, 0x8D, 0x11, 0x00); // LDA $4218 STA $0011
			Emit(0xAD, 0x19, 0x42, 0x8D, 0x13, 0x00); // LDA $4219 STA $0013
			Emit(0x89, 0x80);                   // BIT #$80  (A button)
			Emit(0xF0, 0x04);                   // BEQ noA
			Emit(0xA9, 0xE0, 0x80, 0x02);       // LDA #$E0 BRA set
			Emit(0xA9, 0x1F);                   // noA: LDA #$1F
			Emit(0x8D, 0x12, 0x00);             // STA $0012
			Emit(0x9C, 0x21, 0x21);             // STZ $2121
			Emit(0xAD, 0x12, 0x00, 0x8D, 0x22, 0x21); // low color
			Emit(0xAD, 0x11, 0x00, 0x0D, 0x13, 0x00, 0x89, 0x80, 0xF0, 0x04); // A may land in $4218 or $4219
			Emit(0xA9, 0x03, 0x80, 0x02, 0xA9, 0x00);
			Emit(0x8D, 0x22, 0x21);             // high color
			Emit(0x28, 0x40);                   // PLP RTI

			byte[] titleBytes = Encoding.ASCII.GetBytes(title.PadRight(21).Substring(0, 21));
			Array.Copy(titleBytes, 0, rom, 0x7FC0, 21);
			rom[0x7FD5] = 0x20; // LoROM
			rom[0x7FD6] = 0x00;
			rom[0x7FD7] = 0x05; // 32 KiB
			rom[0x7FD8] = 0x00;
			rom[0x7FD9] = 0x01; // USA
			rom[0x7FDA] = 0x00;
			rom[0x7FDB] = 0x00;

			ushort nmiAddr = (ushort)(0x8000 + nmi);
			rom[0x7FEA] = (byte)(nmiAddr & 0xFF);
			rom[0x7FEB] = (byte)(nmiAddr >> 8);
			rom[0x7FFA] = (byte)(nmiAddr & 0xFF);
			rom[0x7FFB] = (byte)(nmiAddr >> 8);
			rom[0x7FFC] = 0x00;
			rom[0x7FFD] = 0x80;

			rom[0x7FDC] = 0xFF;
			rom[0x7FDD] = 0xFF;
			rom[0x7FDE] = 0x00;
			rom[0x7FDF] = 0x00;
			int sum = 0;
			for(int i = 0; i < rom.Length; i++) {
				sum += rom[i];
			}
			ushort checksum = (ushort)(sum & 0xFFFF);
			ushort complement = (ushort)(checksum ^ 0xFFFF);
			rom[0x7FDC] = (byte)(complement & 0xFF);
			rom[0x7FDD] = (byte)(complement >> 8);
			rom[0x7FDE] = (byte)(checksum & 0xFF);
			rom[0x7FDF] = (byte)(checksum >> 8);
			return rom;
		}
	}
}
