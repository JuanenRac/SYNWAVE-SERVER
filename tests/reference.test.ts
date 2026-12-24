// =============================================================================
// SYNWAVE - tests/reference.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The time reference, the time left without it and the local only lock as the
// transmitter shows them. The durations here are invented for the tests.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { holdoverRemaining, parseTiming } from "../src/reference.ts";
import { parseState } from "../src/state.ts";
import { System } from "../src/system.ts";
import { build, data, keep, removeFolder } from "./helpers.ts";

function withTiming(run: (file: string, folder: string) => void) {
  const folder = mkdtempSync(join(tmpdir(), "synwave-reference-"));
  try {
    const file = join(folder, "timing.json");
    writeFileSync(file, JSON.stringify({ holdover_fm_s: 90, holdover_dab_s: 20 }));
    run(file, folder);
  } finally {
    removeFolder(folder);
  }
}

const view = (bench: ReturnType<typeof build>) => data(bench.get("/api/v1/transmitter"));

test("with a reference nothing is counted", () => {
  const bench = build();
  assert.deepEqual(view(bench).reference, { source: "GNSS", lost_at: null, remaining_s: { fm: null, dab: null } });
  assert.deepEqual(view(bench).local_only, { locked: false, readable: true });
});

test("the count starts at the first loss, runs out and ends with the reference", () => {
  withTiming((file) => {
    const bench = build({ SYNWAVE_TIMING_FILE: file });
    bench.fault("reference_lost");
    const lostAt = view(bench).reference.lost_at;
    bench.advance(30_000);
    assert.deepEqual(view(bench).reference, { source: "NONE", lost_at: lostAt, remaining_s: { fm: 60, dab: 0 } });
    bench.fault("reference_lost", false);
    assert.equal(view(bench).reference.lost_at, null);
    assert.ok(bench.system.events.some((event) => event.event_type === "REFERENCE_RECOVERED"));
  });
});

test("without the private figures no time is left, and an unreadable source counts as lost", () => {
  const bench = build();
  bench.fault("link_lost");
  bench.advance(60_000);
  const { reference, local_only: lock } = view(bench);
  assert.equal(reference.source, null);
  assert.deepEqual(reference.remaining_s, { fm: 0, dab: 0 });
  assert.deepEqual(lock, { locked: true, readable: false });
});

test("the local only lock is shown", () => {
  const bench = build();
  bench.fault("local_only");
  assert.deepEqual(view(bench).local_only, { locked: true, readable: true });
});

test("the start of the count outlives a restart", () => {
  withTiming((file, folder) => {
    const env = { SYNWAVE_DATA_DIR: folder, SYNWAVE_TIMING_FILE: file };
    let now = 0;
    const clock = { mono: () => now, wall: () => new Date(Date.parse("2000-01-01T00:00:00Z") + now) };
    const first = keep(new System(loadConfig(env), clock, ["reference_lost"]));
    now = 40_000;
    const again = keep(new System(loadConfig(env), clock, ["reference_lost"]));
    assert.equal(again.referenceLostAt, first.referenceLostAt);
    assert.equal(again.transmitterView().reference.remaining_s.fm, 50);
  });
});

test("a person renews the count, FM only, with a confirmation, and the audit says who", () => {
  withTiming((file) => {
    const bench = build({ SYNWAVE_TIMING_FILE: file });
    const renew = (role: Parameters<typeof bench.post>[1] = "operator", confirm: unknown = true) =>
      bench.post("/api/v1/clock/holdover/renew", role, bench.command(role, "holdover.renew", "clock", { confirm }));
    assert.equal((renew().body.data as { command: { detail: string } }).command.detail, "INVALID_STATE");
    bench.fault("reference_lost");
    const lostAt = view(bench).reference.lost_at;
    bench.advance(30_000);
    assert.equal(renew("engineer").status, 403);
    assert.equal(renew("operator", false).status, 409);
    assert.equal(view(bench).reference.lost_at, lostAt);
    assert.equal(renew().status, 200);
    assert.equal(view(bench).reference.remaining_s.fm, 90);
    assert.notEqual(view(bench).reference.lost_at, lostAt);
    assert.equal(view(bench).state, "STOPPED");
    assert.deepEqual(bench.system.audit.filter((entry) => entry.action === "holdover.renew").map((entry) => entry.outcome),
      ["INVALID_STATE", "PERMISSION_DENIED", "INVALID_STATE", "ACCEPTED"]);
  });
});

test("DAB waits for the reference, and the local only lock and missing figures refuse", () => {
  const refusal = (bench: ReturnType<typeof build>) =>
    bench.post("/api/v1/clock/holdover/renew", "operator", bench.command("operator", "holdover.renew", "clock", { confirm: true }));
  const without = build();
  without.fault("reference_lost");
  assert.equal(refusal(without).body.error && (refusal(without).body.error as { details: { reason: string } }).details.reason, "period_not_configured");
  withTiming((file) => {
    const bench = build({ SYNWAVE_TIMING_FILE: file });
    bench.fault("reference_lost");
    bench.system.simulator.values["dab.1.enabled"] = true;
    assert.equal((refusal(bench).body.error as { details: { reason: string } }).details.reason, "dab_needs_reference");
    bench.system.simulator.values["dab.1.enabled"] = false;
    bench.fault("local_only");
    assert.equal(refusal(bench).status, 423);
    bench.fault("local_only", false);
    bench.fault("link_lost");
    bench.advance(60_000);
    assert.equal(refusal(bench).status, 503);
  });
});

test("a clock that moved back leaves nothing, and what is not understood is refused", () => {
  assert.equal(holdoverRemaining(1000, 0, 90), 0);
  assert.throws(() => parseTiming({ other: 1 }));
  assert.throws(() => parseTiming({ holdover_fm_s: -1 }));
  assert.throws(() => parseTiming({ max_resumes: 1.5 }));
  assert.throws(() => loadConfig({ SYNWAVE_TIMING_FILE: join(tmpdir(), "synwave-no-such-file.json") }));
  const state = { version: 1, generation: 0, settings: {}, alarms: [], audit: [], mute: null };
  assert.ok(parseState(state));
  assert.throws(() => parseState({ ...state, reference_lost_at: "soon" }));
});
