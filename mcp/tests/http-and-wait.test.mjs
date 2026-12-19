import assert from "node:assert/strict";
import test from "node:test";
import { startHttpMcpServer } from "../dist/http-server.js";
import { MemoryTransport, HostClient } from "../dist/host.js";
import { buildWaitForParams } from "../dist/wait-for.js";
import { parseBytePattern } from "../dist/pattern.js";
import { loadLayouts, defaultLayoutsDir } from "../dist/layouts.js";
import { MESEN_TOOL_NAMES } from "../dist/tools.js";

function makeClient() {
  const transport = new MemoryTransport(async (req) => {
    if (req.method === "ping") return { pong: true, protocol_version: 2 };
    if (req.method === "get_info") {
      return { console: "snes", domains: ["snesWorkRam"], frame_count: 0 };
    }
    return {};
  });
  const client = new HostClient({ timeoutMs: 2000 });
  client.attach(transport);
  return client;
}

async function postMcp(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // leave null
  }
  return { status: res.status, json, text };
}

test("HTTP health, 405, 404, and tools/list use only mesen_* names", async (t) => {
  const bh = makeClient();
  const srv = await startHttpMcpServer({
    host: "127.0.0.1",
    port: 0,
    bh,
    toolOpts: {},
  });
  t.after(async () => {
    await srv.close();
    bh.detach();
  });

  const health = await fetch(`http://${srv.host}:${srv.port}/health`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);

  const getMcp = await fetch(srv.url, { method: "GET" });
  assert.equal(getMcp.status, 405);

  const initRes = await postMcp(srv.url, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });
  assert.equal(initRes.status, 200, initRes.text);

  const listRes = await postMcp(srv.url, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  assert.equal(listRes.status, 200, listRes.text);
  const names = listRes.json.result.tools.map((x) => x.name);
  assert.deepEqual(names, MESEN_TOOL_NAMES);
  assert.ok(names.includes("mesen_launch"));
  assert.ok(names.includes("mesen_inspect"));
  assert.ok(names.every((n) => n.startsWith("mesen_")));
});

test("HTTP server refuses non-loopback bind hosts", async () => {
  const bh = makeClient();
  await assert.rejects(
    () => startHttpMcpServer({ host: "0.0.0.0", port: 0, bh, toolOpts: {} }),
    /loopback/i,
  );
  bh.detach();
});

test("wait-for params and pattern parser still work", async () => {
  const params = await buildWaitForParams(
    { address: 0x10, op: "eq", value: 7, max_frames: 60 },
    {
      layoutsDir: defaultLayoutsDir(),
      validButtons: ["a", "b", "up"],
      getSystemId: async () => "snes",
    },
  );
  assert.equal(params.address, 0x10);
  const parsed = parseBytePattern("A9 ?? 8D");
  assert.deepEqual(parsed.bytes, [0xa9, 0x00, 0x8d]);
  const loaded = loadLayouts(defaultLayoutsDir());
  assert.deepEqual(loaded.errors, []);
  assert.ok(loaded.layouts.get("alttpr"));
  assert.ok(loaded.layouts.get("template"));
  const field = loaded.layouts.get("alttpr").groups.core.fields[0];
  assert.equal(field.domain, "snesWorkRam");
});
