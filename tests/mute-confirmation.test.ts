// =============================================================================
// SYNWAVE - tests/mute-confirmation.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A request to mute is not a mute: only three agreeing later readings confirm it; anything else raises an alarm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { muteConfirmation } from "../src/contract.ts";
import { build, data, error, resource } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const mute = (bench: Bench) => bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
const status = (bench: Bench) => data(bench.get("/api/v1/transmitter")).mute_request?.status as string | undefined;
const alarm = (bench: Bench) => bench.system.activeAlarm("RF_MUTE_UNCONFIRMED");
const mismatch = (bench: Bench) => bench.system.activeAlarm("RF_MUTE_FEEDBACK_MISMATCH");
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

test("a detector that still reads RF at the deadline is a critical latched mismatch", () => {
  const bench = build({ SYNWAVE_MUTE_CONFIRM_MS: "2000" });
  bench.fault("mute_lost");
  mute(bench);
  bench.advance(1000);
  assert.equal(status(bench), "REQUESTED");
  assert.equal(mismatch(bench), undefined);
  // Asking again does not push the deadline away.
  mute(bench);
  bench.advance(1000);
  assert.equal(status(bench), "UNCONFIRMED");
  assert.equal(mismatch(bench)?.severity, "CRITICAL");
  assert.equal(mismatch(bench)?.latched, true);
  assert.equal(alarm(bench), undefined);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "FAULT_MUTED");
  const id = mismatch(bench)!.alarm_id;
  assert.equal(error(clear(bench, id)).code, "INTERLOCK_OPEN");
  bench.fault("mute_lost", false);
  assert.equal(status(bench), "CONFIRMED");
  assert.ok(mismatch(bench), "a late confirmation does not close the alarm");
  assert.equal(clear(bench, id).status, 200);
  assert.equal(mismatch(bench), undefined);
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
  assert.equal(error(clear(bench, mismatch(bench)!.alarm_id)).code, "INTERLOCK_OPEN");
  assert.ok(mismatch(bench));
  // Once confirmed and closed by an authorised person, a new request starts again.
  bench.fault("mute_lost", false);
  assert.equal(clear(bench, mismatch(bench)!.alarm_id).status, 200);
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
  for (const [fault, raised] of [["mute_lost", mismatch], ["link_lost", alarm]] as const) {
    const bench = build();
    mute(bench);
    bench.advance(1000);
    assert.equal(status(bench), "CONFIRMED");
    bench.fault(fault);
    bench.advance(5000);
    assert.equal(status(bench), "UNCONFIRMED", fault);
    assert.ok(raised(bench), fault);
  }
});

test("the time to confirm is never shorter than the sample period", () => {
  assert.equal(loadConfig({}).muteConfirmMs, 3000);
  assert.equal(loadConfig({ SYNWAVE_SAMPLE_PERIOD_MS: "10000", SYNWAVE_FRESHNESS_MS: "30000" }).muteConfirmMs, 20000);
  assert.throws(() => loadConfig({ SYNWAVE_MUTE_CONFIRM_MS: "500" }));
});

test("each of the three readings, taken against the mute, keeps it unconfirmed and raises the mismatch", () => {
  for (const [fault, reading, value] of
    [["mute_command_lost", "command_mute", false], ["rf_permit_stuck", "rf_permit", true], ["mute_lost", "rf_silent", false]] as const) {
    const bench = build();
    bench.fault(fault);
    const answer = resource(mute(bench));
    assert.equal(answer.mute_feedback[reading], value, fault);
    bench.advance(2000);
    assert.equal(status(bench), "REQUESTED", fault);
    assert.equal(mismatch(bench), undefined, `${fault}: there is time to settle`);
    bench.advance(1000);
    assert.equal(status(bench), "UNCONFIRMED", fault);
    assert.equal(mismatch(bench)?.severity, "CRITICAL", fault);
    assert.equal(mismatch(bench)?.latched, true, fault);
    assert.equal(data(bench.get("/api/v1/transmitter")).rf_condition, "UNKNOWN", fault);
    assert.equal(error(clear(bench, mismatch(bench)!.alarm_id)).code, "INTERLOCK_OPEN", fault);
    bench.fault(fault, false);
    assert.equal(status(bench), "CONFIRMED", fault);
    assert.ok(mismatch(bench), `${fault}: the mismatch stays latched`);
    assert.equal(clear(bench, mismatch(bench)!.alarm_id).status, 200, fault);
    assert.equal(mismatch(bench), undefined, fault);
  }
});

test("a reading that turns contrary after silence about it raises the mismatch too", () => {
  const bench = build();
  bench.fault("link_lost");
  mute(bench);
  bench.advance(6000);
  assert.equal(status(bench), "UNCONFIRMED");
  assert.ok(alarm(bench));
  assert.equal(mismatch(bench), undefined);
  bench.fault("rf_permit_stuck");
  bench.fault("link_lost", false);
  assert.equal(status(bench), "UNCONFIRMED");
  assert.ok(mismatch(bench));
});

test("the three readings are combined as SYNWAVE-CORE says", () => {
  const model = JSON.parse(readFileSync(new URL("../schemas/conformance/model.json", import.meta.url), "utf8")) as {
    mute_confirmation: { command_mute: boolean | null; rf_permit: boolean | null; rf_silent: boolean | null; confirmed: boolean | null }[];
  };
  assert.equal(model.mute_confirmation.length, 27);
  for (const item of model.mute_confirmation) {
    assert.equal(muteConfirmation(item.command_mute, item.rf_permit, item.rf_silent), item.confirmed, JSON.stringify(item));
  }
});
