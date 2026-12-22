// =============================================================================
// SYNWAVE - tests/mute-confirmation.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A request to mute is not a mute: only a later reading confirms it, and silence about it raises an alarm.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { build, data, error, resource } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const mute = (bench: Bench) => bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
const status = (bench: Bench) => data(bench.get("/api/v1/transmitter")).mute_request?.status as string | undefined;
const alarm = (bench: Bench) => bench.system.activeAlarm("RF_MUTE_UNCONFIRMED");
const clear = (bench: Bench, id: string) =>
  bench.post("/api/v1/maintenance/clear-fault", "service", bench.command("service", "fault.clear", id, { alarm_id: id }));

test("the answer is 202 REQUESTED and only a later reading confirms it", () => {
  const bench = build();
  assert.equal(status(bench), undefined);
  const answer = mute(bench);
  assert.equal(answer.status, 202);
  assert.equal(resource(answer).mute_request.status, "REQUESTED");
  assert.equal(status(bench), "REQUESTED");
  bench.advance(1000);
  assert.equal(status(bench), "CONFIRMED");
  assert.equal(alarm(bench), undefined);
  assert.ok(bench.system.events.some((event) => event.event_type === "MUTE_CONFIRMED"));
});

test("without a mute reading before the deadline there is a critical latched alarm", () => {
  const bench = build({ SYNWAVE_MUTE_CONFIRM_MS: "2000" });
  bench.fault("mute_lost");
  mute(bench);
  bench.advance(1000);
  assert.equal(status(bench), "REQUESTED");
  assert.equal(alarm(bench), undefined);
  // Asking again does not push the deadline away.
  mute(bench);
  bench.advance(1000);
  assert.equal(status(bench), "UNCONFIRMED");
  assert.equal(alarm(bench)?.severity, "CRITICAL");
  assert.equal(alarm(bench)?.latched, true);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "FAULT_MUTED");
  const id = alarm(bench)!.alarm_id;
  assert.equal(error(clear(bench, id)).code, "INTERLOCK_OPEN");
  bench.fault("mute_lost", false);
  assert.equal(status(bench), "CONFIRMED");
  assert.ok(alarm(bench), "a late confirmation does not close the alarm");
  assert.equal(clear(bench, id).status, 200);
  assert.equal(alarm(bench), undefined);
});

test("asking again after the deadline does not reopen the wait nor let the alarm be closed", () => {
  const bench = build({ SYNWAVE_MUTE_CONFIRM_MS: "2000" });
  bench.fault("mute_lost");
  const first = resource(mute(bench)).mute_request;
  bench.advance(2000);
  assert.equal(status(bench), "UNCONFIRMED");
  const again = resource(mute(bench)).mute_request;
  assert.equal(again.status, "UNCONFIRMED");
  assert.equal(again.deadline, first.deadline);
  assert.equal(error(clear(bench, alarm(bench)!.alarm_id)).code, "INTERLOCK_OPEN");
  assert.ok(alarm(bench));
  // Once confirmed and closed by an authorised person, a new request starts again.
  bench.fault("mute_lost", false);
  assert.equal(clear(bench, alarm(bench)!.alarm_id).status, 200);
  assert.equal(resource(mute(bench)).mute_request.status, "REQUESTED");
});

test("with the telemetry lost a request is never confirmed", () => {
  const bench = build();
  bench.fault("link_lost");
  assert.equal(mute(bench).status, 202);
  bench.advance(1000);
  assert.equal(status(bench), "REQUESTED");
  bench.advance(5000);
  assert.equal(status(bench), "UNCONFIRMED");
  assert.ok(alarm(bench));
});

test("a confirmation is withdrawn when the reading is lost or says otherwise", () => {
  for (const fault of ["mute_lost", "link_lost"] as const) {
    const bench = build();
    mute(bench);
    bench.advance(1000);
    assert.equal(status(bench), "CONFIRMED");
    bench.fault(fault);
    bench.advance(5000);
    assert.equal(status(bench), "UNCONFIRMED", fault);
    assert.ok(alarm(bench), fault);
  }
});

test("the time to confirm is never shorter than the sample period", () => {
  assert.equal(loadConfig({}).muteConfirmMs, 3000);
  assert.equal(loadConfig({ SYNWAVE_SAMPLE_PERIOD_MS: "10000", SYNWAVE_FRESHNESS_MS: "30000" }).muteConfirmMs, 20000);
  assert.throws(() => loadConfig({ SYNWAVE_MUTE_CONFIRM_MS: "500" }));
});
