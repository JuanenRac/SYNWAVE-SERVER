// =============================================================================
// SYNWAVE - tests/broadcast.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The status file of synwave-fm: only known fields pass, and what cannot be read says so.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readBroadcast } from "../src/broadcast.ts";

const file = (content: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "fm-")), "fm_status.json");
  writeFileSync(path, content);
  return path;
};

test("without a file it is off", () => {
  assert.deepEqual([readBroadcast("", Date.now()).enabled, readBroadcast("", Date.now()).link], [false, "off"]);
});

test("the figures of the status pass, and nothing else does", () => {
  const path = file(JSON.stringify({ service: "synwave-fm", origin: "SIMULATED", mpx: { deviation_peak_hz: 68000, secret: "x", rds: { ps: "SYNWAVE", other: 1 } }, ews: null, uecp: null, rds_set: null, extra: 1 }));
  const found = readBroadcast(path, Date.now());
  assert.equal(found.link, "ok");
  assert.equal(found.origin, "SIMULATED");
  assert.equal(found.mpx?.deviation_peak_hz, 68000);
  assert.equal(found.mpx?.power_dbr, null);
  assert.equal((found.mpx?.rds as { ps: string }).ps, "SYNWAVE");
  assert.ok(!JSON.stringify(found).includes("secret") && !JSON.stringify(found).includes("extra"));
  assert.equal(readBroadcast(path, Date.now() + 60_000).link, "stale");
});

test("a file that is not a status is unreadable", () => {
  assert.equal(readBroadcast(file("not json"), Date.now()).link, "unreadable");
  assert.equal(readBroadcast(file("{}"), Date.now()).link, "unreadable");
});
