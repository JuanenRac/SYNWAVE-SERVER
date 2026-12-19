// =============================================================================
// SYNWAVE - tests/app.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D)
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createSynwaveServer, VERSION } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

test("the defaults stay on this computer and use no broker", () => {
  assert.deepEqual(loadConfig({}), { host: "127.0.0.1", port: 8470, mqttUrl: "" });
  assert.throws(() => loadConfig({ SYNWAVE_PORT: "nine" }));
});

test("health and the status channel say that transmit is inhibited", async () => {
  const server = createSynwaveServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { transmit: string };
    assert.equal(health.transmit, "inhibited");
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const first = await new Promise<string>((resolve, reject) => {
      socket.once("message", (data) => resolve(data.toString()));
      socket.once("error", reject);
    });
    socket.terminate();
    assert.equal((JSON.parse(first) as { transmit: string }).transmit, "inhibited");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the version is the one of package.json", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(VERSION, manifest.version);
});
