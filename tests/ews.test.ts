// =============================================================================
// SYNWAVE - tests/ews.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The emergency warning: off as shipped, launched by a person with a
// confirmation, on air in the RDS, and never touching the transmitter.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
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
