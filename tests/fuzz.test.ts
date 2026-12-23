// =============================================================================
// SYNWAVE - tests/fuzz.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Random input with a fixed seed: every answer is a refusal or a result of the API, never an internal fault, and
// nothing of it arms or starts the transmitter.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { ROLES, type Role } from "../src/contract.ts";
import { build, TOKENS } from "./helpers.ts";

const data = mkdtempSync(join(tmpdir(), "synwave-fuzz-"));
after(() => rmSync(data, { recursive: true, force: true }));

/** mulberry32: the same seed gives the same run. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)] as T;
  return { next, below, pick };
}
type Random = ReturnType<typeof random>;

const WORDS = ["", "a", "config", "rf", "programme", "simulator", "t1", "__proto__", "constructor", "toString", "%", "%00", "..", "/", "//[", "?",
  "#", "\u0000", "é", "0", "-1", "1e999", "2000-01-01T00:00:00Z", "true", "null", "x".repeat(300)];
const KEYS = ["command_id", "actor", "target", "action", "timestamp_utc", "parameters", "reason", "revision", "txn_id", "base_generation",
  "settings", "timetable", "base_revision", "changes", "minutes", "fault", "active", "alarm_id", "user", "password", "code", "name", "role",
  "disabled", "reset_two_factor", "current", "passphrase", "backup", "confirm", "weekly", "events", "__proto__", "constructor", "at", "component",
  "plan_id", "downgrade", "confirmation", "format", "version", "salt", "iv", "tag", "data"];

function value(r: Random, depth = 0): unknown {
  switch (r.below(depth > 3 ? 5 : 7)) {
    case 0: return r.pick(WORDS);
    case 1: return r.pick([0, 1, -1, 1.5, 1e308, 2 ** 53, 4096]);
    case 2: return r.pick([true, false, null]);
    case 3: return randomText(r);
    case 4: return r.pick(KEYS);
    case 5: return Array.from({ length: r.below(4) }, () => value(r, depth + 1));
    default: return object(r, depth + 1);
  }
}
const randomText = (r: Random) => Array.from({ length: r.below(12) }, () => String.fromCharCode(r.below(3) === 0 ? r.below(0xd7ff) : 32 + r.below(95))).join("");
const object = (r: Random, depth = 0) => Object.fromEntries(Array.from({ length: r.below(6) }, () => [r.pick(KEYS), value(r, depth)]));

const ACTIONS = ["alarm.acknowledge", "config.create", "config.stage", "config.commit", "rf.inhibit", "fault.clear", "sim.fault",
  "programme.timetable", "programme.override", "programme.release",
  "rds.settings", "rds.traffic"];
const PATHS = ["/api/v1/me", "/api/v1/system", "/api/v1/events", "/api/v1/programme/preview", "/api/v1/config-transactions",
  "/api/v1/config-transactions/t1", "/api/v1/config-transactions/t1/stage", "/api/v1/config-transactions/t1/commit",
  "/api/v1/operations/x", "/api/v1/alarms/none/acknowledge", "/api/v1/maintenance/clear-fault", "/api/v1/rf/inhibit", "/api/v1/sim/faults",
  "/api/v1/programme/timetable", "/api/v1/programme/override", "/api/v1/programme/release", "/api/v1/rds", "/api/v1/rds/settings", "/api/v1/rds/traffic"];

test("random requests to the radio API are refused or answered, never an internal fault", () => {
  const r = random(20301);
  const bench = build();
  for (let turn = 0; turn < 6000; turn += 1) {
    const role: Role = r.pick(ROLES);
    let url = r.below(10) === 0 ? r.pick(WORDS) : r.pick(PATHS);
    if (r.below(4) === 0) url += `?${r.pick(["sequence", "boot_id", "days", "from"])}=${encodeURIComponent(String(r.pick(WORDS)))}`;
    // A command that is nearly right, with one thing in it that is not.
    const command: Record<string, unknown> = bench.command(role, r.pick(ACTIONS), r.pick(["rf", "config", "t1", "none", "programme", "simulator", "rds"]),
      r.below(2) === 0 ? object(r) : undefined);
    if (r.below(2) === 0) command[r.pick(KEYS)] = value(r);
    const body = r.below(5) === 0 ? value(r) : command;
    const request = { method: r.pick(["GET", "POST", "PUT"]), url, authorization: r.below(20) === 0 ? randomText(r) : `Bearer ${TOKENS[role]}`, body, address: `a${turn}` };
    const answer = bench.api.handle(request);
    assert.notEqual(answer.status, 500, `turn ${turn}: ${JSON.stringify(request).slice(0, 400)}`);
    assert.equal(typeof answer.body.request_id, "string");
  }
  assert.notEqual(bench.system.transmitter, "TX_ACTIVE");
});

test("random bodies to the account and administration routes are refused, never an internal fault", async () => {
  const r = random(918273);
  const bench = build({ SYNWAVE_DATA_DIR: data, SYNWAVE_AUTH_FAILURES_PER_MINUTE: "1000", SYNWAVE_LOGIN_FAILURES_PER_ADDRESS: "0" });
  await bench.api.accounts.create("ana", "operator", randomUUID());
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const paths = ["/api/auth/login", "/api/auth/logout", "/api/auth/password", "/api/auth/two-factor/start", "/api/auth/two-factor/confirm",
    "/api/auth/two-factor/recovery", "/api/auth/two-factor/off", "/api/admin/users", "/api/admin/users/ana", "/api/admin/users/%", "/api/admin/users/__proto__",
    "/api/admin/users/ana/delete", "/api/admin/backup", "/api/admin/backup/restore", "/api/admin/system/restart", "/api/admin/update/upload",
    "/api/admin/update/github", "/api/admin/update/install", "/api/admin/update/rollback", "/api/v1/rf/inhibit"];
  try {
    for (let turn = 0; turn < 250; turn += 1) {
      const path = r.pick(paths);
      const body = r.below(8) === 0 ? randomText(r) : JSON.stringify(r.below(6) === 0 ? value(r) : object(r));
      const answer = await fetch(base + path, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKENS.administrator}`, "content-type": "application/json" },
        body,
      });
      await answer.arrayBuffer();
      assert.notEqual(answer.status, 500, `turn ${turn}: ${path} ${body.slice(0, 300)}`);
    }
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.notEqual(bench.system.transmitter, "TX_ACTIVE");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
