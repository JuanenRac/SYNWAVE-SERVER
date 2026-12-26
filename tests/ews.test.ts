// =============================================================================
// SYNWAVE - tests/ews.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The emergency warning: off as shipped, launched by a person with a
// confirmation, on air in the RDS, and never touching the transmitter.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const order = (bench: Bench, action: "ews.start" | "ews.stop", parameters: Record<string, unknown> = { confirm: true }) =>
  bench.post("/api/v1/ews", "operator", bench.command("operator", action, "ews", parameters));
const view = (bench: Bench) => bench.get("/api/v1/ews").body.data as Record<string, unknown>;
const encoder = (bench: Bench) => (bench.get("/api/v1/rds").body.data as { encoder_settings: string }).encoder_settings;

test("as shipped the warning is off and cannot be launched", () => {
  const bench = build();
  assert.equal(view(bench).enabled, false);
  assert.equal(view(bench).active, false);
  const answer = order(bench, "ews.start");
  assert.equal(answer.status, 409);
  assert.equal((answer.body.error as { details: { reason: string } }).details.reason, "feature_off");
});

test("a warning needs a confirmation", () => {
  const bench = build({ SYNWAVE_EWS: "1" });
  assert.equal(order(bench, "ews.start", {}).status, 409);
  assert.equal(view(bench).active, false);
});

test("in force it puts the alarm type and the text in the RDS, and ending it takes them away", () => {
  const bench = build({ SYNWAVE_EWS: "1", SYNWAVE_EWS_TEXT: "FLOOD WARNING" });
  const before = encoder(bench);
  const state = (bench.get("/api/v1/transmitter").body.data as { state: string }).state;
  assert.equal(order(bench, "ews.start").status, 200);
  assert.equal(view(bench).active, true);
  assert.equal(view(bench).actor, "operator-1");
  assert.match(encoder(bench), /^rds_pty = 31$/m);
  assert.match(encoder(bench), /^rds_radiotext = FLOOD WARNING$/m);
  assert.equal(order(bench, "ews.start").status, 409);
  assert.equal((bench.get("/api/v1/transmitter").body.data as { state: string }).state, state);
  assert.equal(order(bench, "ews.stop").status, 200);
  assert.equal(view(bench).active, false);
  assert.equal(encoder(bench), before);
});

test("the order file of SYNWAVE-BROADCAST says on with the message, and off otherwise", () => {
  const file = join(mkdtempSync(join(tmpdir(), "ews-")), "warning.txt");
  const bench = build({ SYNWAVE_EWS: "1", SYNWAVE_EWS_FILE: file, SYNWAVE_EWS_TEXT: "ALERTA: inundación" });
  assert.equal(readFileSync(file, "ascii"), "off\n");
  order(bench, "ews.start");
  assert.equal(readFileSync(file, "ascii"), "on\nALERTA: inundacion\n");
  assert.equal(view(bench).broadcast, "ok");
  order(bench, "ews.stop");
  assert.equal(readFileSync(file, "ascii"), "off\n");
});

const START = { SYNWAVE_EWS: "1", SYNWAVE_EWS_MINUTES: "10" };
const restarted = () => mkdtempSync(join(tmpdir(), "ews-restart-"));

test("as shipped a restart ends the warning and keeps nothing", () => {
  const folder = restarted();
  const first = build({ ...START, SYNWAVE_DATA_DIR: folder });
  order(first, "ews.start");
  assert.equal(existsSync(join(folder, "ews-warning.json")), false);
  const second = build({ ...START, SYNWAVE_DATA_DIR: folder });
  assert.equal(view(second).active, false);
});

test("with resume on a restart keeps the warning, with its end time, in the RDS and in the order file", () => {
  const folder = restarted();
  const file = join(folder, "warning.txt");
  const env = { ...START, SYNWAVE_EWS_RESUME: "1", SYNWAVE_DATA_DIR: folder, SYNWAVE_EWS_FILE: file, SYNWAVE_EWS_TEXT: "FLOOD" };
  const first = build(env);
  order(first, "ews.start");
  const until = view(first).until;
  const second = build(env);
  second.advance(1000);
  assert.deepEqual([view(second).active, view(second).until, view(second).actor], [true, until, "operator-1"]);
  assert.match(encoder(second), /^rds_pty = 31$/m);
  assert.equal(readFileSync(file, "ascii"), "on\nFLOOD\n");
  order(second, "ews.stop");
  assert.equal(existsSync(join(folder, "ews-warning.json")), false);
  assert.equal(view(build(env)).active, false);
});

test("a warning is not brought back when it is over, unreadable, switched off or the clock went back", () => {
  const now = Date.parse("2000-01-01T00:00:00Z");
  const kept = (content: string, env: Record<string, string> = {}) => {
    const folder = restarted();
    writeFileSync(join(folder, "ews-warning.json"), content);
    return view(build({ ...START, SYNWAVE_EWS_RESUME: "1", SYNWAVE_DATA_DIR: folder, ...env }));
  };
  const warning = (since: number, until: number) => JSON.stringify({ version: 1, actor: "operator-1", since, until });
  assert.equal(kept(warning(now - 60_000, now + 60_000)).active, true);
  assert.equal(kept(warning(now - 600_000, now - 1)).active, false);
  assert.equal(kept(warning(now + 60_000, now + 120_000)).active, false);
  // Longer than the longest time now allowed: cut to it.
  assert.equal(kept(warning(now - 60_000, now + 3_600_000), { SYNWAVE_EWS_MINUTES: "1" }).active, false);
  assert.equal(kept("not json").active, false);
  assert.equal(kept("{}").active, false);
  assert.equal(kept(warning(now - 60_000, now + 60_000), { SYNWAVE_EWS: "0" }).active, false);
});

test("the name of the area goes with the text, within the 64 characters of RDS", () => {
  const bench = build({ ...START, SYNWAVE_EWS_TEXT: "FLOOD WARNING", SYNWAVE_EWS_AREA: "Yecla" });
  assert.equal(view(bench).text, "FLOOD WARNING - Yecla");
  order(bench, "ews.start");
  assert.match(encoder(bench), /^rds_radiotext = FLOOD WARNING - Yecla$/m);
  const long = build({ ...START, SYNWAVE_EWS_TEXT: "A".repeat(60), SYNWAVE_EWS_AREA: "Yecla" });
  assert.equal((view(long).text as string).length, 64);
  assert.throws(() => build({ SYNWAVE_EWS_AREA: "x".repeat(33) }), /SYNWAVE_EWS_AREA/);
});
