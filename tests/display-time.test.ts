// SYNWAVE - tests of the clock of the screen: zones with summer time, the SNTP query and when a time is not given.
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>. GPL-3.0-or-later.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askNtp, DisplayTime, offsetMinutes } from "../src/displayTime.ts";

const WINTER = Date.UTC(2026, 0, 15, 12);
const SUMMER = Date.UTC(2026, 6, 15, 12);

test("a zone follows its summer time", () => {
  assert.equal(offsetMinutes("Europe/Madrid", WINTER), 60);
  assert.equal(offsetMinutes("Europe/Madrid", SUMMER), 120);
  assert.equal(offsetMinutes("UTC", SUMMER), 0);
  assert.equal(offsetMinutes("Asia/Kolkata", WINTER), 330);
});

test("without a trustworthy source no time is given", async () => {
  const time = new DisplayTime(null, { now: () => WINTER, ask: () => Promise.reject(new Error("no network")), systemSynced: () => false });
  await time.poll();
  assert.equal(time.view().synced, false);
  assert.equal(time.view().utc_ms, null);
  assert.equal(new DisplayTime(null, { now: () => WINTER, systemSynced: () => true }).view().source, "system");
});

test("the internet time corrects the answer, expires and can be switched off", async () => {
  let now = WINTER;
  const time = new DisplayTime(null, { now: () => now, ask: () => Promise.resolve(5000), systemSynced: () => false });
  await time.poll();
  assert.deepEqual([time.view().source, time.view().utc_ms], ["internet", WINTER + 5000]);
  now += 86_400_000;
  assert.equal(time.view().synced, false);
  now = WINTER;
  const computer = time.change({ internet: false });
  assert.deepEqual([computer.synced, computer.source, computer.utc_ms, computer.computer_utc_ms], [false, "system", WINTER, WINTER]);
});

test("the settings are checked and kept", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-time-"));
  try {
    const time = new DisplayTime(folder);
    assert.equal(time.view().zone_chosen, "");
    time.change({ zone: "America/Bogota", ntp_server: "time.example.org" });
    const again = new DisplayTime(folder).view();
    assert.deepEqual([again.zone, again.ntp_server, again.offset_minutes], ["America/Bogota", "time.example.org", -300]);
    for (const bad of [{}, { zone: "Mars/Base" }, { internet: "yes" }, { ntp_server: "a b" }, { other: 1 }]) assert.throws(() => time.change(bad));
    assert.ok(time.zones().zones.includes("Europe/Madrid"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the SNTP query measures how far the clock is off", async () => {
  const server = createSocket("udp4");
  server.on("message", (request, from) => {
    const answer = Buffer.alloc(48);
    answer[0] = 0x24;
    answer[1] = 2;
    request.copy(answer, 24, 40, 48);
    for (const at of [32, 40]) answer.writeUInt32BE(Math.floor((WINTER + 10_000) / 1000) + 2_208_988_800, at);
    server.send(answer, from.port, from.address);
  });
  await new Promise<void>((done) => server.bind(0, "127.0.0.1", done));
  try {
    assert.equal(await askNtp("127.0.0.1", () => WINTER, server.address().port), 10_000);
  } finally {
    server.close();
  }
});
