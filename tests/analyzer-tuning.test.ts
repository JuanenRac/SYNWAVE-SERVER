// =============================================================================
// SYNWAVE - tests/analyzer-tuning.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The order that tunes the receiver of the RF analyzer, over HTTP against a
// pretend analyzer on this computer: who may, what is passed on and what is not.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { LogBook } from "../src/logbook.ts";
import { build, TOKENS } from "./helpers.ts";

const listen = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

async function bench(context: TestContext, status = 200) {
  const orders: { path: string; type: string; body: unknown }[] = [];
  const analyzer = createServer((request, response) => {
    if (request.method !== "POST") return void response.writeHead(500).end("{}");
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      orders.push({ path: request.url ?? "", type: String(request.headers["content-type"]), body: JSON.parse(text) });
      response.writeHead(status).end(JSON.stringify({ tuning: { tunable: true, ...(JSON.parse(text) as object) } }));
    });
  });
  const built = build({ SYNWAVE_ANALYZER_URL: `http://127.0.0.1:${await listen(analyzer)}` });
  const server = createSynwaveServer(built.api, undefined, { log: new LogBook() });
  const port = await listen(server);
  context.after(() => {
    for (const one of [server, analyzer]) {
      one.closeAllConnections();
      one.close();
    }
  });
  const tune = async (role: keyof typeof TOKENS | null, body: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${port}/api/analyzer/tuning`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(role === null ? {} : { authorization: `Bearer ${TOKENS[role]}` }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, any> };
  };
  return { orders, tune, built };
}

test("who configures, administers or maintains tunes the receiver, and each order is audited", async (context) => {
  const { orders, tune, built } = await bench(context);
  const order = { frequency_hz: 98_500_000, sample_rate_hz: 1_024_000, gain_db: 30.5 };
  for (const role of ["engineer", "administrator", "service"] as const) {
    const answer = await tune(role, order);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.data.tuning, { tunable: true, ...order });
  }
  assert.deepEqual(orders[0], { path: "/api/v1/analyzer/tuning", type: "application/json", body: order });
  for (const role of ["viewer", "operator", "auditor"] as const) assert.equal((await tune(role, order)).status, 403, role);
  assert.equal((await tune(null, order)).status, 401);
  assert.equal(orders.length, 3);
  const audit = JSON.stringify(built.get("/api/v1/audit/events", "administrator").body);
  assert.ok(audit.includes("analyzer.tune") && audit.includes("PERMISSION_DENIED"));
});

test("only the three figures are passed on", async (context) => {
  const { orders, tune } = await bench(context);
  for (const body of [{}, [], { ppm: 1 }, { frequency_hz: "98000000" }, { gain_db: 1, transmit: true }, "not json"]) {
    assert.equal((await tune("engineer", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await tune("engineer", `{"gain_db":1${" ".repeat(2000)}}`)).status, 413);
  assert.equal(orders.length, 0);
});

test("what the analyzer refuses is said, never taken as done", async (context) => {
  for (const [status, code, reason] of [
    [400, "INVALID_SCHEMA", "tuning_not_accepted"], [409, "UNSUPPORTED_CAPABILITY", "analyzer_not_tunable"],
    [404, "UNSUPPORTED_CAPABILITY", "analyzer_not_tunable"], [401, "BUSY", "analyzer_refused"],
  ] as const) {
    const { tune } = await bench(context, status);
    const answer = await tune("engineer", { gain_db: 20 });
    assert.equal(answer.body.error.code, code, String(status));
    assert.equal(answer.body.error.details.reason, reason);
  }
});

test("without an analyzer there is nothing to tune", async () => {
  await assert.rejects(build().system.analyzer.tune({ gain_db: 20 }), /No analyzer/);
});
