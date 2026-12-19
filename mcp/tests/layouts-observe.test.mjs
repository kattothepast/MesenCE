import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { HostClient, MemoryTransport } from "../dist/host.js";
import { handleToolCall } from "../dist/tools.js";

test("layout observe reads snesWorkRam fields without echoing addresses", async () => {
  const ram = Buffer.alloc(32, 0);
  ram[0] = 24;
  const transport = new MemoryTransport(async (req) => {
    if (req.method === "get_info") {
      return { console: "snes", domains: ["snesWorkRam"], frame_count: 1 };
    }
    if (req.method === "read_range") {
      assert.equal(req.params.domain, "snesWorkRam");
      const { address, length } = req.params;
      return { data: ram.subarray(address, address + length).toString("base64") };
    }
    return {};
  });
  const client = new HostClient({ timeoutMs: 2000 });
  client.attach(transport);
  client.setSystemId("snes");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mesen-layout-"));
  fs.writeFileSync(
    path.join(dir, "sample.json"),
    JSON.stringify({
      name: "sample_snes",
      description: "Fixture",
      system: "SNES",
      groups: {
        demo: {
          description: "one field",
          fields: [{ name: "hp", domain: "snesWorkRam", address: 0, width: "u8" }],
        },
      },
    }),
  );

  const listed = await handleToolCall("mesen_layout", { action: "list" }, client, { layoutsDir: dir });
  assert.equal(listed.structuredContent.layouts[0].name, "sample_snes");

  const obs = await handleToolCall(
    "mesen_layout",
    { action: "observe", layout: "sample_snes", group: "demo", raw: true },
    client,
    { layoutsDir: dir },
  );
  assert.equal(obs.structuredContent.fields.hp, 24);
  assert.ok(!JSON.stringify(obs.structuredContent.fields).includes("address"));
  client.detach();
  fs.rmSync(dir, { recursive: true, force: true });
});
