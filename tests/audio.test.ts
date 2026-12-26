// =============================================================================
// SYNWAVE - tests/audio.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { AudioListenStore, decodedOf, stationLevels, stationSource, stationsOf, toneChunk } from "../src/audioPoints.ts";
import { AudioLink, PIECE_BYTES, shrink } from "../src/hmi/audioLink.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-audio-"));
  folders.push(made);
  return made;
};
after(() => folders.forEach((path) => removeFolder(path)));

async function serve() {
  const built = build({ SYNWAVE_DATA_DIR: folder() });
  const server = createSynwaveServer(built.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, token: string, signal?: AbortSignal) =>
    fetch(base + path, { headers: { authorization: `Bearer ${token}` }, ...(signal === undefined ? {} : { signal }) });
  const post = (path: string, token: string, body: unknown) => fetch(base + path, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { ...built, base, get, post, close };
}

test("the points of the processor units are listed, measured and marked as simulated", async () => {
  const server = await serve();
  try {
    const view = ((await (await server.get("/api/audio", TOKENS.viewer)).json()) as any).data;
    assert.equal(view.listen, false);
    const unit = view.sources.find((one: any) => one.id === "fm:1");
    assert.deepEqual(unit.points, [{ point: "processor_in", simulated: true }, { point: "processor_out", simulated: true }]);
    const meters = ((await (await server.get("/api/audio/meters?source=fm:1", TOKENS.viewer)).json()) as any).data;
    assert.equal(meters.points.length, 2);
    assert.equal(meters.points[0].peak_dbfs.length, 2);
    assert.equal((await server.get("/api/audio/meters?source=station:1", TOKENS.viewer)).status, 404);
    assert.equal((await server.get("/api/audio/meters?source=fm:9", TOKENS.viewer)).status, 404);
    assert.equal((await server.get("/api/audio", "none")).status, 401);
  } finally {
    server.close();
  }
});

test("listening is off as shipped, switched by who configures, one point at a time", async () => {
  const server = await serve();
  try {
    assert.equal((await server.get("/api/audio/listen?source=fm:1&point=processor_out", TOKENS.viewer)).status, 409);
    assert.equal((await server.post("/api/audio/settings", TOKENS.viewer, { listen: true })).status, 403);
    assert.equal((await server.post("/api/audio/settings", TOKENS.administrator, { listen: "yes" })).status, 400);
    assert.equal((await server.post("/api/audio/settings", TOKENS.administrator, { listen: true })).status, 200);
    assert.equal((await server.get("/api/audio/listen?source=fm:1&point=encoder_in", TOKENS.viewer)).status, 404);
    const first = await server.get("/api/audio/listen?source=fm:1&point=processor_out", TOKENS.viewer);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-audio-simulated"), "true");
    const reader = first.body!.getReader();
    assert.ok((await reader.read()).value!.length > 0);
    const second = await server.get("/api/audio/listen?source=dab:2&point=processor_in", TOKENS.viewer);
    assert.equal(second.status, 200);
    // the one before has ended
    await assert.rejects(async () => {
      for (;;) if ((await reader.read()).done) throw new Error("ended");
    });
    await server.post("/api/audio/settings", TOKENS.administrator, { listen: false });
  } finally {
    server.close();
  }
});

test("a station is real where the service hands over that very audio", () => {
  const report = { stations: [{ id: 1, name: "One", enabled: true, leveller_in_use: "" }, { id: 2, name: "Two", leveller_in_use: "synwave" },
    { id: 3, name: "Out", external_encoder: "zmq:127.0.0.1:9201" }, { id: 4, enabled: false }] };
  const found = stationsOf(report);
  assert.deepEqual(found.map((one) => one.id), [1, 2]);
  assert.deepEqual(stationSource(found[0]!).points.map((one) => one.simulated), [false, false, true]);
  assert.deepEqual(stationSource(found[1]!).points.map((one) => one.simulated), [true, false, true]);
  const measured = stationLevels({ stations: [{ id: 1, levels: { peak_l: -3, peak_r: -4, rms_l: -18, rms_r: -19 } }] }, 1);
  assert.deepEqual(measured.peak, [-3, -4]);
  assert.deepEqual(decodedOf(measured).peak, [-3.6, -4.6]);
  assert.deepEqual(stationLevels({}, 1), { peak: null, rms: null });
});

test("the made up sound stays inside 16 bit and the switch is kept", () => {
  const chunk = toneChunk("processor_out", 0, 0, 4800);
  assert.equal(chunk.length, 4800 * 4);
  const where = folder();
  const store = new AudioListenStore(where, () => 1);
  store.set({ listen: true });
  assert.equal(new AudioListenStore(where, () => 1).listen, true);
});

test("the screen gets the sound smaller, and the reason when it may not", async () => {
  const stereo = Buffer.alloc(30);
  for (let at = 0; at < 30; at += 2) stereo.writeInt16LE(600, at);
  const made = shrink(stereo);
  assert.equal(made.sound.length, 4);
  assert.equal(made.sound.readInt16LE(0), 600);
  assert.equal(made.rest.length, 6);
  const server = await serve();
  const data: any[] = [];
  const ended: any[] = [];
  const link = new AudioLink({ server: server.base, own: () => `Bearer ${TOKENS.viewer}`, data: (_id, payload) => data.push(JSON.parse(payload)), ended: (_id, payload) => ended.push(JSON.parse(payload)) });
  try {
    link.listen(1, { source: "fm:1", point: "processor_out" });
    for (let turns = 0; turns < 100 && ended.length === 0; turns++) await sleep(20);
    assert.deepEqual(ended, [{ reason: "feature_off" }]);
    await server.post("/api/audio/settings", TOKENS.administrator, { listen: true });
    link.listen(2, { source: "fm:1", point: "processor_out" });
    for (let turns = 0; turns < 200 && data.length === 0; turns++) await sleep(20);
    assert.equal(Buffer.from(data[0].d, "base64").length, PIECE_BYTES);
    link.listen(3, { source: "" });
  } finally {
    link.close();
    server.close();
  }
});
