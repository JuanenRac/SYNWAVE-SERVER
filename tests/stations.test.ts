// =============================================================================
// SYNWAVE - tests/stations.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the streaming stations against a stand-in for the station
// service on the loopback address: who may look, listen and change, what is
// passed on and what is audited.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import type { Role } from "../src/contract.ts";
import { LogBook } from "../src/logbook.ts";
import { stationsConfigFrom } from "../src/stations.ts";
import { StationSwitchStore } from "../src/stationSwitches.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-stations-"));
after(() => removeFolder(folder));
const KEY = ["stand", "in", "for", "the", "stations"].join("-");
const PICTURE = Buffer.from("89504e470d0a1a0a00", "hex");

async function bench(context: { after: (run: () => void) => void }, enabled = true, more: Record<string, string> = {}) {
  const seen: { method: string; url: string; body: string; authorised: boolean }[] = [];
  const service = createServer((request, response) => {
    const pieces: Buffer[] = [];
    request.on("data", (piece: Buffer) => pieces.push(piece));
    request.on("end", () => {
      const url = request.url ?? "";
      seen.push({ method: request.method ?? "", url, body: Buffer.concat(pieces).toString("latin1"), authorised: request.headers.authorization === `Bearer ${KEY}` });
      if (url === "/listen/1") return response.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from([1, 2, 3, 4]));
      if (url === "/stations/1/logo" && request.method === "GET") return response.writeHead(200, { "content-type": "image/png" }).end(PICTURE);
      if (url === "/stations" && pieces.join("").includes("file:")) {
        return response.writeHead(400).end(JSON.stringify({ error: "INVALID", field: "url", message: "url: an http or https address" }));
      }
      if (url.startsWith("/stations/9")) return response.writeHead(404).end("{}");
      response.writeHead(200).end(JSON.stringify(url === "/status" ? { on_air_rf: false, stations: [] } : { id: 1 }));
    });
  });
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  const tokenFile = join(folder, "key");
  writeFileSync(tokenFile, `${KEY}\n`);
  const built = build(enabled ? { SYNWAVE_STATIONS_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}`, SYNWAVE_STATIONS_TOKEN_FILE: tokenFile, ...more } : more);
  const server = createSynwaveServer(built.api, undefined, { log: new LogBook() });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  context.after(() => {
    server.closeAllConnections();
    server.close();
    service.closeAllConnections();
    service.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/stations`;
  const call = (path: string, role: Role | null, body?: unknown) =>
    fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(role === null ? {} : { authorization: `Bearer ${TOKENS[role]}` }), "content-type": body instanceof Buffer ? "image/png" : "application/json" },
      ...(body === undefined ? {} : { body: body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body) }),
    });
  return { call, seen, built };
}

test("only a loopback address with a key file is taken", () => {
  assert.equal(stationsConfigFrom({}).url, "");
  assert.throws(() => stationsConfigFrom({ SYNWAVE_STATIONS_URL: "http://192.168.1.2:8480", SYNWAVE_STATIONS_TOKEN_FILE: "k" }));
  assert.throws(() => stationsConfigFrom({ SYNWAVE_STATIONS_URL: "http://127.0.0.1:8480" }));
});

test("whoever reads looks and listens, whoever configures changes, and each order is audited", async (context) => {
  const { call, seen, built } = await bench(context);
  assert.equal((await call("", null)).status, 401);
  const view = (await (await call("", "viewer")).json()) as any;
  assert.deepEqual([view.data.enabled, view.data.report.on_air_rf], [true, false]);
  assert.deepEqual([...new Uint8Array(await (await call("/1/listen", "viewer")).arrayBuffer())], [1, 2, 3, 4]);
  const logo = await call("/1/logo", "viewer");
  assert.deepEqual([logo.status, logo.headers.get("content-type")], [200, "image/png"]);
  assert.equal((await call("", "viewer", { name: "One" })).status, 403);
  assert.equal((await call("", "engineer", { name: "One" })).status, 200);
  assert.equal((await call("/1", "engineer", { text: "Hello" })).status, 200);
  assert.equal((await call("/1/logo", "engineer", PICTURE)).status, 200);
  assert.equal((await call("/1/logo/delete", "engineer", {})).status, 200);
  assert.equal((await call("/monitor", "engineer", { station: 1 })).status, 200);
  assert.equal((await call("/1/delete", "engineer", {})).status, 200);
  assert.equal((await call("", "administrator", { name: "Two" })).status, 200);
  assert.equal((await call("/1", "administrator", { text: "Hi" })).status, 200);
  assert.equal((await call("/1/logo", "administrator", PICTURE)).status, 200);
  assert.equal((await call("/1/delete", "administrator", {})).status, 200);
  assert.equal((await call("", "operator", { name: "Three" })).status, 403);
  assert.equal((await call("/9/delete", "engineer", {})).status, 404);
  const bad = (await (await call("", "engineer", { url: "file:///x" })).json()) as any;
  assert.deepEqual([bad.error.code, bad.error.details.field], ["INVALID_SCHEMA", "url"]);
  assert.ok(seen.every((entry) => entry.authorised));
  assert.deepEqual(seen.filter((entry) => entry.method !== "GET").slice(0, 3).map((entry) => `${entry.method} ${entry.url}`),
    ["POST /stations", "PUT /stations/1", "PUT /stations/1/logo"]);
  const actions = built.system.audit.filter((entry) => entry.action.startsWith("station."));
  assert.ok(actions.some((entry) => entry.action === "station.add" && entry.outcome === "PERMISSION_DENIED"));
  assert.ok(actions.some((entry) => entry.action === "station.remove" && entry.outcome === "ACCEPTED" && entry.target === "station-1"));
});

test("the HE-AAC choice of a station is passed on as it is written and never added", async (context) => {
  const { call, seen } = await bench(context);
  assert.equal((await call("", "engineer", { name: "One" })).status, 200);
  assert.equal((await call("", "engineer", { name: "Two", sbr: true })).status, 200);
  assert.equal((await call("/1", "engineer", { sbr: false })).status, 200);
  for (const tls_verify of ["off", 0, null]) {
    const refused = (await (await call("/1", "engineer", { tls_verify })).json()) as any;
    assert.deepEqual([refused.error.code, refused.error.details.field], ["INVALID_SCHEMA", "tls_verify"]);
  }
  for (const sbr of ["on", 1, null]) {
    const refused = (await (await call("/1", "engineer", { sbr })).json()) as any;
    assert.deepEqual([refused.error.code, refused.error.details.field], ["INVALID_SCHEMA", "sbr"]);
  }
  assert.deepEqual(seen.map((entry) => JSON.parse(entry.body)), [{ name: "One" }, { name: "Two", sbr: true }, { sbr: false }]);
});

test("without the service set up the list says so and orders are refused", async (context) => {
  const { call } = await bench(context, false);
  const view = (await (await call("", "viewer")).json()) as any;
  assert.deepEqual([view.data.enabled, view.data.report], [false, null]);
  assert.equal((await call("", "engineer", { name: "One" })).status, 409);
});

test("a function switched off is refused whoever asks, turning things off never is, and the switches are kept", async (context) => {
  const data = mkdtempSync(join(folder, "data-"));
  const { call, seen, built } = await bench(context, true, { SYNWAVE_DATA_DIR: data });
  const view = async () => ((await (await call("", "viewer")).json()) as any).data.switches;
  assert.ok(Object.values(await view()).every((on) => on === true));
  assert.equal((await call("/switches", "viewer", { edit: false })).status, 403);
  for (const bad of [{}, { edit: "no" }, { other: false }]) assert.equal((await call("/switches", "engineer", bad)).status, 400);
  const all = Object.fromEntries(Object.keys(await view()).map((name) => [name, false]));
  assert.equal((await call("/switches", "engineer", all)).status, 200);
  const before = seen.length;
  const refusals: [string, object | undefined][] = [
    ["/levels", undefined], ["/1/listen", undefined], ["", { name: "One" }], ["/1", { text: "Hi" }], ["/1/delete", {}], ["/1/logo/delete", {}],
    ["/ensemble", { label: "Mux" }], ["/order", { ids: [1] }], ["/setups", { action: "new" }], ["/output", { running: true }],
    ["/preview", { url: "http://radio.example/a" }], ["/monitor", { station: 1 }],
  ];
  for (const [path, body] of refusals) {
    const answer = await call(path, "engineer", body);
    assert.deepEqual([answer.status, ((await answer.json()) as any).error.details.reason], [409, "feature_off"], path);
  }
  assert.equal(seen.length, before);
  for (const [path, body] of [["/output", { running: false }], ["/preview", {}], ["/monitor", { station: null }]] as const) {
    assert.equal((await call(path, "engineer", body)).status, 200, path);
  }
  assert.ok(built.system.audit.some((entry) => entry.action === "station.switches" && entry.outcome === "ACCEPTED"));
  assert.ok(built.system.audit.some((entry) => entry.action === "station.add" && entry.outcome === "feature_off"));
  assert.equal(new StationSwitchStore(data, () => 0).view().edit, false);
});

test("a channel mode is one of the known ones, and passed on as written", async (context) => {
  const { call, seen } = await bench(context);
  assert.equal((await call("", "engineer", { name: "One", channel_mode: "mono" })).status, 200);
  const refused = (await (await call("/1", "engineer", { channel_mode: "surround" })).json()) as any;
  assert.deepEqual([refused.error.code, refused.error.details.field], ["INVALID_SCHEMA", "channel_mode"]);
  assert.deepEqual(seen.map((entry) => JSON.parse(entry.body)), [{ name: "One", channel_mode: "mono" }]);
});

test("the encoder and the psychoacoustic model of a station are known ones, and passed on as written", async (context) => {
  const { call, seen } = await bench(context);
  assert.equal((await call("", "engineer", { name: "One", encoder: "odr", psy_model: "" })).status, 200);
  assert.equal((await call("/1", "engineer", { encoder: "", psy_model: "tuned" })).status, 200);
  for (const [field, value] of [["encoder", "custom"], ["encoder", 1], ["psy_model", "other"]] as const) {
    const refused = (await (await call("/1", "engineer", { [field]: value })).json()) as any;
    assert.deepEqual([refused.error.code, refused.error.details.field], ["INVALID_SCHEMA", field]);
  }
  assert.deepEqual(seen.map((entry) => JSON.parse(entry.body)), [{ name: "One", encoder: "odr", psy_model: "" }, { encoder: "", psy_model: "tuned" }]);
});

test("orders are limited per address; reading is not", async (context) => {
  const { call } = await bench(context, true, { SYNWAVE_STATION_ORDERS_PER_MINUTE: "2" });
  assert.equal((await call("", "engineer", { name: "One" })).status, 200);
  assert.equal((await call("/1", "engineer", { text: "Hello" })).status, 200);
  const third = await call("/1/delete", "engineer", {});
  assert.equal(third.status, 429);
  assert.equal(((await third.json()) as any).error.code, "RATE_LIMITED");
  assert.equal((await call("", "viewer")).status, 200);
});

test("the multiplex as a whole is changed by who configures, and levels are read by who reads", async (context) => {
  const { call, seen, built } = await bench(context);
  assert.equal((await call("/levels", null)).status, 401);
  assert.equal((await call("/levels", "viewer")).status, 200);
  const orders: [string, object, string][] = [
    ["/ensemble", { label: "Mux" }, "PUT /ensemble"], ["/output", { running: false }, "POST /output"], ["/order", { ids: [2, 1] }, "POST /order"],
    ["/setups", { action: "save", name: "A" }, "POST /setups"], ["/preview", { url: "http://radio.example/a" }, "POST /preview"],
  ];
  for (const [path, body, passed] of orders) {
    assert.equal((await call(path, "viewer", body)).status, 403, path);
    assert.equal((await call(path, "operator", body)).status, 403, path);
    assert.equal((await call(path, "engineer", body)).status, 200, path);
    assert.equal(`${seen.at(-1)?.method} ${seen.at(-1)?.url}`, passed);
  }
  const actions = built.system.audit.map((entry) => entry.action);
  for (const action of ["station.ensemble", "station.output", "station.order", "station.setup_save", "station.preview"]) {
    assert.ok(actions.includes(action), action);
  }
});

test("the general leveller and the ETI and EDI files go to the service, and stopping a file is never refused", async (context) => {
  const { call, seen, built } = await bench(context);
  for (const [path, body, passed] of [["/leveller", { leveller: "loudnorm" }, "/leveller"], ["/files", { eti: true }, "/files"]] as const) {
    assert.equal((await call(path, "operator", body)).status, 403, path);
    assert.equal((await call(path, "engineer", body)).status, 200, path);
    assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url, JSON.parse(seen.at(-1)!.body)], ["PUT", passed, body]);
  }
  for (const action of ["station.leveller", "station.files"]) {
    assert.ok(built.system.audit.some((entry) => entry.action === action && entry.outcome === "ACCEPTED"), action);
  }
  const unknown = (await (await call("/1", "engineer", { leveller: "other" })).json()) as any;
  assert.deepEqual([unknown.error.code, unknown.error.details.field], ["INVALID_SCHEMA", "leveller"]);
  assert.equal((await call("/1", "engineer", { leveller: "" })).status, 200);
  assert.equal((await call("/switches", "engineer", { edit: false, output: false })).status, 200);
  assert.equal((await call("/leveller", "engineer", { leveller: "synwave" })).status, 409);
  assert.equal((await call("/files", "engineer", { edi: true })).status, 409);
  assert.equal((await call("/files", "engineer", { eti: false, edi: false })).status, 200);
});

test("the network settings of the multiplex go to the service, with their switch and in the audit", async (context) => {
  const { call, seen, built } = await bench(context);
  const settings = { zmq_enabled: true, destinations: [{ id: 1, kind: "udp", address: "192.0.2.10", port: 12000, enabled: true }] };
  assert.equal((await call("/network", "viewer", settings)).status, 403);
  assert.equal((await call("/network", "engineer", settings)).status, 200);
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url, JSON.parse(seen.at(-1)!.body)], ["PUT", "/network", settings]);
  assert.ok(built.system.audit.some((entry) => entry.action === "station.network" && entry.outcome === "ACCEPTED"));
  assert.equal((await call("/switches", "engineer", { network: false })).status, 200);
  const refused = (await (await call("/network", "engineer", { zmq_enabled: true })).json()) as any;
  assert.equal(refused.error.details.reason, "feature_off");
  assert.equal((await call("/network", "engineer", { zmq_enabled: false, watch_multiplex: false, destinations: [] })).status, 200);
  for (const on of [{}, { destinations: [{ id: 1 }] }, { zmq_enabled: false, inputs: [] }]) assert.equal((await call("/network", "engineer", on)).status, 409);
});
