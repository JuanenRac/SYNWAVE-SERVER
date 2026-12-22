// =============================================================================
// SYNWAVE - tests/app.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createSynwaveServer, VERSION } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { build, TOKENS } from "./helpers.ts";

async function listening(server: Server, run: (port: number) => Promise<void>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** Collects the messages of a socket; `next` waits for the following one. */
function reader(socket: WebSocket) {
  const messages: Record<string, unknown>[] = [];
  const waiting: ((message: Record<string, unknown>) => void)[] = [];
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString()) as Record<string, unknown>;
    const take = waiting.shift();
    if (take === undefined) messages.push(message);
    else take(message);
  });
  return () => {
    const message = messages.shift();
    return message === undefined ? new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve)) : Promise.resolve(message);
  };
}

const closed = (socket: WebSocket) => new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));

test("a port that is not a number is refused", () => {
  assert.throws(() => loadConfig({ SYNWAVE_PORT: "nine" }));
});

test("health and the status channel say that transmit is inhibited, and nothing else answers without users", async () => {
  await listening(createSynwaveServer(), async (port) => {
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { transmit: string };
    assert.equal(health.transmit, "inhibited");
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/v1/system`)).status, 401);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const next = reader(socket);
    assert.equal((await next()).transmit, "inhibited");
    const end = closed(socket);
    socket.send(JSON.stringify({ type: "auth", token: "wrong" }));
    assert.equal(await end, 1008);
  });
});

test("the API and the event channel work over the network", async () => {
  const bench = build();
  await listening(createSynwaveServer(bench.api), async (port) => {
    const url = `http://127.0.0.1:${port}/api/v1`;
    const authorization = `Bearer ${TOKENS.operator}`;
    const post = (body: string) =>
      fetch(`${url}/rf/inhibit`, { method: "POST", headers: { authorization, "content-type": "application/json" }, body });
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const next = reader(socket);
    await next();
    socket.send(JSON.stringify({ type: "auth", token: TOKENS.viewer }));
    assert.equal((await next()).type, "snapshot");
    const answer = await post(JSON.stringify(bench.command("operator", "rf.inhibit", "rf")));
    assert.equal(answer.status, 202);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    const message = (await next()) as { type: string; event: { event_type: string } };
    assert.equal(message.event.event_type, "STOP_REQUESTED");
    bench.advance(1000);
    const confirmed = (await next()) as { type: string; event: { event_type: string } };
    assert.equal(confirmed.event.event_type, "MUTE_CONFIRMED");
    assert.equal((await next()).type, "telemetry");
    socket.terminate();
    assert.equal((await post("{")).status, 400);
    assert.equal((await post(JSON.stringify({ padding: "x".repeat(20_000) }))).status, 413);
  });
});

test("a web page that is not listed cannot open the channel", async () => {
  const bench = build({ SYNWAVE_ALLOWED_ORIGINS: "https://studio.example" });
  await listening(createSynwaveServer(bench.api), async (port) => {
    const refused = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: "https://other.example" });
    await assert.rejects(new Promise((resolve, reject) => {
      refused.once("open", resolve);
      refused.once("error", reject);
    }));
    const allowed = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: "https://studio.example" });
    assert.equal((await reader(allowed)()).transmit, "inhibited");
    allowed.terminate();
  });
});

test("the version is the one of package.json", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(VERSION, manifest.version);
});
