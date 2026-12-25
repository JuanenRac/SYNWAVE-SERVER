// =============================================================================
// SYNWAVE - tests/rf-alarms.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits of what the RF analyzer measures, their switches and alarms, against a pretend analyzer on this computer.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { READS_PER_MINUTE } from "../src/analyzerRoutes.ts";
import { createSynwaveServer } from "../src/app.ts";
import { FAULT_SPECS } from "../src/catalog.ts";
import { LogBook } from "../src/logbook.ts";
import { CHECKS, RfAlarms } from "../src/rfAlarms.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folders: string[] = [];
after(() => folders.forEach(removeFolder));
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "synwave-rf-"));
  folders.push(path);
  return path;
};
const listen = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));
const clock = { wall: () => new Date(0), mono: () => 0 };

const good = { status: "ok", mer_db: 40, sync: { frequency_offset_hz: 3 }, impulse_response: { outside_guard_db: -50 }, tii: { transmitters: [{ main_id: 12, sub_id: 3 }] },
  mask: { status: "ok", masks: { other_cases: { passed: true, worst_margin_db: 6, worst_offset_hz: 970000 } } } };
const fmGood = { status: "ok", peak_deviation_hz: 40_000, pilot_deviation_hz: 6750, carrier_offset_hz: 10, mask: { passed: true, worst_margin_db: 20 } };
const measurement = (sequence: number, dab: object, fm: object = fmGood) => {
  const head = { state: "ok", stale: false, sequence, simulated: true };
  return [{ ...head, dab }, { ...head, fm }] as const;
};

test("each check is a fault of the catalog, a warning that latches nothing", () => {
  for (const check of Object.values(CHECKS)) {
    const fault = FAULT_SPECS.get(check.code);
    assert.ok(fault, check.code);
    assert.equal(fault.severity, "WARNING");
    assert.equal(fault.latched, false);
  }
});

test("each limit is passed after two measurements, and a switch silences it", () => {
  const rf = new RfAlarms(clock, "", "other_cases");
  rf.write({ checks: { pilot: { enabled: true }, frequency: { enabled: true }, tii: { enabled: true, expected: ["12:3"] } } });
  const bad = { status: "ok", mer_db: 9, sync: { frequency_offset_hz: -900 }, impulse_response: { outside_guard_db: -3 }, tii: { transmitters: [{ main_id: 41, sub_id: 9 }] },
    mask: { status: "ok", masks: { other_cases: { passed: false, worst_margin_db: -4, worst_offset_hz: 970000 } } } };
  const fmBad = { status: "ok", peak_deviation_hz: 90_000, pilot_deviation_hz: 100, mask: { passed: false, worst_margin_db: -9 } };
  const states = () => Object.fromEntries(rf.view().map((check) => [check.id, check.state]));
  rf.judge(...measurement(1, bad, fmBad));
  assert.deepEqual(new Set(Object.values(states())), new Set(["unknown"]), "one measurement says nothing");
  rf.judge(...measurement(2, bad, fmBad));
  assert.deepEqual(new Set(Object.values(states())), new Set(["exceeded"]));
  assert.match(rf.condition("mer"), /MER 9 dB, at least 15 dB \(simulated signal\)/);
  rf.judge(...measurement(3, { status: "no_dab_signal" }, { status: "no_carrier" }));
  assert.equal(states().mer, "exceeded", "a missing value changes nothing");
  rf.judge(...measurement(4, good));
  rf.judge(...measurement(5, good));
  assert.deepEqual(new Set(Object.values(states())), new Set(["ok"]));
  rf.write({ checks: { mer: { enabled: false } } });
  assert.equal(states().mer, "off");
  assert.equal(rf.exceeded("mer"), false);
});

test("as shipped every check is on, and identification without an expected list never raises", () => {
  const rf = new RfAlarms(clock, "", "other_cases");
  assert.deepEqual(rf.view().filter((check) => !check.settings.enabled), []);
  const others = { ...good, tii: { transmitters: [{ main_id: 41, sub_id: 9 }] } };
  for (const sequence of [1, 2, 3]) rf.judge(...measurement(sequence, others));
  const tii = () => rf.view().find((check) => check.id === "tii");
  assert.deepEqual([tii()?.state, rf.exceeded("tii")], ["unknown", false]);
  rf.write({ checks: { tii: { expected: ["12:3"] } } });
  for (const sequence of [4, 5]) rf.judge(...measurement(sequence, others));
  assert.deepEqual([tii()?.state, rf.exceeded("tii")], ["exceeded", true]);
  // Emptying the list ends the warning.
  rf.write({ checks: { tii: { expected: [] } } });
  assert.deepEqual([tii()?.state, rf.exceeded("tii")], ["unknown", false]);
});

test("what is not a limit, or is out of range, is refused; what is chosen is kept", () => {
  const dir = folder();
  const rf = new RfAlarms(clock, dir, "other_cases");
  for (const changes of [{}, { checks: { nope: {} } }, { checks: { mer: { min_db: 99 } } }, { checks: { mer: { mask: "other_cases" } } },
    { checks: { tii: { expected: ["70:1"] } } }, { checks: { pilot: { min_hz: 8000 } } }, { features: { transmit: true } }]) {
    assert.throws(() => rf.write(changes), JSON.stringify(changes));
  }
  rf.write({ checks: { mer: { min_db: 22 } }, features: { dab_tii: false } });
  const again = new RfAlarms(clock, dir, "critical_area");
  assert.equal(again.settings("mer").min_db, 22);
  assert.equal(again.settings("mer").enabled, true);
  assert.equal(again.settings("dab_mask").mask, "critical_area", "what was not chosen follows the configuration");
  assert.deepEqual(again.features, { dab_tii: false });
});

test("the routes: who reads, who changes, the alarm that follows and the options passed on", async (context: TestContext) => {
  const orders: { path: string; body: any }[] = [];
  let sequence = 1;
  let features: Record<string, boolean> = { dab_tii: true };
  const analyzer = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const path = request.url ?? "";
      if (request.method === "POST") {
        orders.push({ path, body: JSON.parse(text) });
        return void response.end(JSON.stringify({ options: { features, simulation: { fault: "weak_signal" } } }));
      }
      const head = { state: "ok", error: null, sequence, age_s: 0, stale: false, simulated: true, level_unit: "dBFS", calibrated: false };
      response.end(JSON.stringify(path.endsWith("/dab") ? { ...head, dab: { ...good, mer_db: 8 } } : path.endsWith("/fm") ? { ...head, fm: { status: "not_an_fm_frequency" } }
        : { ...head, options: { features } }));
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
  const call = async (role: keyof typeof TOKENS, path: string, body?: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${port}/api/analyzer${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKENS[role]}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: answer.status, data: ((await answer.json()) as Record<string, any>).data };
  };
  const active = () => [...built.system.alarms.values()].filter((alarm) => alarm.active).map((alarm) => alarm.code);

  for (sequence of [1, 2]) await built.system.analyzer.poll();
  built.advance(1000);
  assert.ok(active().includes("RF_MER_LOW"));
  const seen = await call("viewer", "/alarms");
  assert.equal(seen.data.checks.find((check: { id: string }) => check.id === "mer").state, "exceeded");
  assert.equal((await call("auditor", "/alarms")).status, 403);
  assert.equal((await call("viewer", "/alarms", { checks: { mer: { enabled: false } } })).status, 403);
  assert.equal((await call("engineer", "/alarms", { features: {} })).status, 400);
  assert.equal((await call("engineer", "/alarms", { checks: { mer: { enabled: false } } })).status, 200);
  built.advance(1000);
  assert.ok(!active().includes("RF_MER_LOW"), "switched off, the alarm closes");

  const chosen = await call("engineer", "/options", { features: { dab_tii: false }, simulation_fault: "weak_signal" });
  assert.equal(chosen.status, 200);
  assert.deepEqual(orders.at(-1), { path: "/api/v1/analyzer/options", body: { features: { dab_tii: false }, simulation_fault: "weak_signal" } });
  assert.equal((await call("engineer", "/options", { transmit: true })).status, 400);
  // The analyzer started again with its own settings: what was chosen is sent again.
  features = { dab_tii: true };
  sequence = 3;
  // The poll the order started may still be running: ask until a whole one has run.
  for (let tries = 0; tries < 50 && orders.at(-1)?.body.simulation_fault !== undefined; tries++) {
    await new Promise((done) => setTimeout(done, 20));
    await built.system.analyzer.poll();
  }
  assert.deepEqual(orders.at(-1), { path: "/api/v1/analyzer/options", body: { features: { dab_tii: false } } });
  assert.ok(JSON.stringify(built.get("/api/v1/audit/events", "administrator").body).includes("analyzer.alarms"));
});

test("the limits are read and changed only so many times a minute, each counted apart", async (context: TestContext) => {
  const built = build();
  const server = createSynwaveServer(built.api, undefined, { log: new LogBook() });
  const port = await listen(server);
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const call = async (method: "GET" | "POST") => {
    const answer = await fetch(`http://127.0.0.1:${port}/api/analyzer/alarms`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${TOKENS.engineer}` },
      ...(method === "GET" ? {} : { body: JSON.stringify({ checks: { mer: { enabled: true } } }) }),
    });
    await answer.arrayBuffer();
    return answer.status;
  };
  for (let at = 0; at < READS_PER_MINUTE; at++) assert.equal(await call("GET"), 200);
  assert.equal(await call("GET"), 429);
  assert.equal(await call("POST"), 200, "reading uses up no order");
  for (let at = 1; at < 60; at++) assert.equal(await call("POST"), 200);
  assert.equal(await call("POST"), 429);
});
