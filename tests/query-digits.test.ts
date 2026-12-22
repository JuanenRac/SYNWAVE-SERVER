// =============================================================================
// SYNWAVE - tests/query-digits.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The sequence of the events query is read as plain ASCII decimal digits, 1 to
// 15 of them, and nothing else. Everything runs on the simulator.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, data } from "./helpers.ts";

test("the sequence of the events query accepts only plain decimal digits", () => {
  const bench = build();
  const boot = bench.system.bootId;
  const ask = (value: string) => data(bench.get(`/api/v1/events?boot_id=${boot}&sequence=${encodeURIComponent(value)}`));
  // Every spelling that Number() would read as 0 must not be read as 0.
  const spellings = ["0x0", "0X0", "0b0", "0o0", "0e0", "0E5", "+0", "-0", " 0", "0 ", "\t0", "0\n", "\n0", "0\r", "00.0", "0.", ".0", "０", "٠", "۰", "०", "0_0"];
  for (const value of spellings) {
    assert.equal(ask(value).snapshot_required, true, JSON.stringify(value));
  }
  assert.equal(ask("1e3").snapshot_required, true);
  assert.equal(ask("0x10").snapshot_required, true);
  assert.equal(ask("9".repeat(400)).snapshot_required, true);
  assert.equal(ask("9".repeat(16)).snapshot_required, true);
});

test("plain digits keep working, with leading zeros and up to 15 of them", () => {
  const bench = build();
  const boot = bench.system.bootId;
  const ask = (value: string) => data(bench.get(`/api/v1/events?boot_id=${boot}&sequence=${value}`));
  assert.equal(ask("0").snapshot_required, false);
  assert.equal(ask("00").snapshot_required, false);
  assert.equal(ask("000000000000000").snapshot_required, false);
  // 15 digits is the largest accepted: read as a number, it is ahead of the server and no event follows it.
  assert.deepEqual(ask("9".repeat(15)).events, []);
});
