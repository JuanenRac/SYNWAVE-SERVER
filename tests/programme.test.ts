// =============================================================================
// SYNWAVE - tests/programme.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The timetable with a clock that the test moves: the grid, the events, the
// changes of hour, conflicts, the override, persistence and backups.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Accounts } from "../src/accounts.ts";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { makeBackup, restoreBackup } from "../src/backup.ts";
import { loadConfig } from "../src/config.ts";
import { ProgrammeService } from "../src/programme/service.ts";
import { instantOf, knownZone, localText, parseLocal } from "../src/programme/time.ts";
import { parseTimetable, TimetableError, type Problem, type Timetable } from "../src/programme/timetable.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { build, data, error, resource, securityDocument, TOKENS } from "./helpers.ts";

/** A clock that only the test moves. */
function fakeClock(start: string) {
  let now = Date.parse(start);
  return {
    mono: () => now,
    wall: () => new Date(now),
    set: (iso: string) => {
      now = Date.parse(iso);
    },
  };
}

function service(start: string, dataDir = "") {
  const clock = fakeClock(start);
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const programme = new ProgrammeService(clock, dataDir, (type, payload) => events.push({ type, payload: structuredClone(payload) }));
  const at = (iso: string) => {
    clock.set(iso);
    programme.tick();
    return programme.view().programme;
  };
  const load = (table: Partial<Timetable>) =>
    programme.replace(programme.revision, { time_zone: "UTC", defaults: {}, weekly: [], events: [], ...table });
  return { clock, programme, events, at, load };
}

const weekly = (id: string, start: string, end: string, changes: Record<string, unknown>, days = [1, 2, 3, 4, 5, 6, 7]) =>
  ({ id, name: id, days, start, end, changes });
const once = (id: string, start: string, end: string, changes: Record<string, unknown>) => ({ id, name: id, start, end, changes });

const problemsOf = (table: unknown): Problem[] => {
  try {
    parseTimetable(table);
  } catch (thrown) {
    assert.ok(thrown instanceof TimetableError);
    return thrown.problems;
  }
  return [];
};

const base = { time_zone: "UTC", defaults: {}, weekly: [], events: [] };

test("a skipped local time is the instant of the jump, a repeated one the first of the two", () => {
  const zone = "Europe/Madrid";
  const local = (text: string) => parseLocal(text) as number;
  const utc = (text: string) => new Date(instantOf(zone, local(text))).toISOString();
  assert.equal(utc("2030-01-15T12:00"), "2030-01-15T11:00:00.000Z");
  assert.equal(utc("2030-07-15T12:00"), "2030-07-15T10:00:00.000Z");
  // Forward: 02:00 to 03:00 does not exist on 31 March 2030.
  assert.equal(utc("2030-03-31T02:30"), "2030-03-31T01:00:00.000Z");
  assert.equal(utc("2030-03-31T02:00"), "2030-03-31T01:00:00.000Z");
  assert.equal(utc("2030-03-31T03:00"), "2030-03-31T01:00:00.000Z");
  // Back: 02:00 to 03:00 happens twice on 27 October 2030.
  assert.equal(utc("2030-10-27T02:30"), "2030-10-27T00:30:00.000Z");
  assert.equal(utc("2030-10-27T03:00"), "2030-10-27T02:00:00.000Z");
  assert.equal(localText(zone, Date.parse("2030-10-27T01:30:00Z")), "2030-10-27T02:30");
  // A zone with half an hour of change.
  const howe = (text: string) => new Date(instantOf("Australia/Lord_Howe", local(text))).toISOString();
  assert.equal(howe("2030-10-06T02:15"), "2030-10-05T15:30:00.000Z");
});

test("only named zones are taken", () => {
  for (const zone of ["UTC", "Europe/Madrid", "America/Argentina/Ushuaia"]) assert.ok(knownZone(zone), zone);
  for (const zone of ["", "+01:00", "Mars/Base", "Europe/../etc", "Europe/Madrid ", "x".repeat(80)]) assert.ok(!knownZone(zone), zone);
});

test("the fields of the programme are the only ones that can be set, within their lengths", () => {
  const good = {
    service_label: "A".repeat(16), short_label: "B".repeat(8), radiotext: "C".repeat(64), dls: "é".repeat(64), audio_source: "studio-1",
    announcements: ["news", "weather"],
  };
  assert.deepEqual(problemsOf({ ...base, defaults: good }), []);
  for (const [field, value] of [
    ["service_label", ""], ["service_label", "A".repeat(17)], ["short_label", "B".repeat(9)], ["radiotext", "C".repeat(65)],
    ["dls", "é".repeat(65)], ["dls", "a\nb"], ["audio_source", "Studio 1"], ["announcements", ["alarm"]], ["announcements", ["news", "news"]],
    ["tx_enable", true], ["arm", true], ["rf_power", 10],
  ] as const) {
    assert.equal(problemsOf({ ...base, defaults: { [field]: value } })[0]?.field, `defaults.${field}`, `${field} ${String(value)}`);
  }
  assert.equal(problemsOf({ ...base, transmit: true })[0]?.field, "transmit");
  assert.equal(problemsOf({ ...base, weekly: [{ ...weekly("a", "08:00", "09:00", { dls: "x" }), arm: true }] })[0]?.field, "arm");
});

test("entries are checked one by one and say what is wrong", () => {
  const wrong = (entry: unknown, list: "weekly" | "events" = "weekly") => problemsOf({ ...base, [list]: [entry] }).map((problem) => problem.field);
  assert.deepEqual(wrong(weekly("a", "25:00", "09:00", { dls: "x" })), ["start"]);
  assert.deepEqual(wrong(weekly("a", "08:00", "08:00", { dls: "x" })), ["end"]);
  assert.deepEqual(wrong(weekly("a", "08:00", "09:00", { dls: "x" }, [0])), ["days"]);
  assert.deepEqual(wrong(weekly("a", "08:00", "09:00", { dls: "x" }, [1, 1])), ["days"]);
  assert.deepEqual(wrong(weekly("a", "08:00", "09:00", {})), ["changes"]);
  assert.deepEqual(wrong(once("a", "2030-02-30T08:00", "2030-03-02T09:00", { dls: "x" }), "events"), ["start"]);
  assert.deepEqual(wrong(once("a", "2030-03-02T09:00", "2030-03-02T09:00", { dls: "x" }), "events"), ["end"]);
  assert.deepEqual(wrong(once("a", "2030-01-01T00:00", "2030-03-01T00:00", { dls: "x" }), "events"), ["end"]);
  const twice = problemsOf({ ...base, weekly: [weekly("a", "08:00", "09:00", { dls: "x" })], events: [once("a", "2030-01-01T00:00", "2030-01-02T00:00", { dls: "y" })] });
  assert.deepEqual(twice.map((problem) => problem.field), ["id"]);
  assert.equal(problemsOf({ ...base, weekly: new Array(101).fill(weekly("a", "08:00", "09:00", { dls: "x" })) })[0]?.field, "weekly");
});

test("two entries of the same kind that overlap and set the same field are a conflict", () => {
  const found = (table: unknown) => problemsOf({ ...base, ...(table as object) }).map(({ entry, other, fields }) => ({ entry, other, fields }));
  assert.deepEqual(found({ weekly: [weekly("a", "08:00", "10:00", { dls: "x" }), weekly("b", "09:00", "11:00", { dls: "x", radiotext: "y" })] }),
    [{ entry: "a", other: "b", fields: ["dls"] }]);
  // Different fields, or runs that only touch, are fine.
  assert.deepEqual(found({ weekly: [weekly("a", "08:00", "10:00", { dls: "x" }), weekly("b", "09:00", "11:00", { radiotext: "y" })] }), []);
  assert.deepEqual(found({ weekly: [weekly("a", "08:00", "10:00", { dls: "x" }), weekly("b", "10:00", "11:00", { dls: "y" })] }), []);
  // Over midnight, and over the end of the week.
  assert.equal(found({ weekly: [weekly("a", "23:00", "01:00", { dls: "x" }, [1]), weekly("b", "00:30", "02:00", { dls: "y" }, [2])] }).length, 1);
  assert.equal(found({ weekly: [weekly("a", "23:00", "01:00", { dls: "x" }, [7]), weekly("b", "00:30", "02:00", { dls: "y" }, [1])] }).length, 1);
  assert.equal(found({ events: [once("a", "2030-01-01T08:00", "2030-01-01T10:00", { dls: "x" }), once("b", "2030-01-01T09:00", "2030-01-01T11:00", { dls: "y" })] }).length, 1);
  // An event over the grid is what events are for.
  assert.deepEqual(found({ weekly: [weekly("a", "00:00", "24:00", { dls: "x" })], events: [once("b", "2030-01-01T09:00", "2030-01-01T11:00", { dls: "y" })] }), []);
});

test("the grid and the events are followed as the clock moves", () => {
  // 7 January 2030 is a Monday.
  const bench = service("2030-01-07T00:00:00Z");
  bench.load({
    defaults: { service_label: "Station", dls: "Hello", audio_source: "playlist" },
    weekly: [weekly("morning", "08:00", "10:00", { dls: "Morning", audio_source: "studio" }, [1]), weekly("night", "22:00", "06:00", { dls: "Night" }, [1])],
    events: [once("match", "2030-01-07T09:00", "2030-01-07T09:30", { dls: "Match", announcements: ["sport"] })],
  });
  assert.deepEqual(bench.at("2030-01-07T07:59:59Z"), { service_label: "Station", dls: "Hello", audio_source: "playlist" });
  assert.equal(bench.at("2030-01-07T08:00:00Z").dls, "Morning");
  assert.deepEqual(bench.at("2030-01-07T09:00:00Z"), { service_label: "Station", dls: "Match", audio_source: "studio", announcements: ["sport"] });
  assert.equal(bench.programme.view().sources.dls, "match");
  assert.equal(bench.programme.view().sources.audio_source, "morning");
  assert.equal(bench.at("2030-01-07T09:30:00Z").dls, "Morning");
  assert.equal(bench.at("2030-01-07T10:00:00Z").dls, "Hello");
  assert.equal(bench.at("2030-01-07T23:00:00Z").dls, "Night");
  // It crosses midnight and ends on Tuesday.
  assert.equal(bench.at("2030-01-08T05:59:00Z").dls, "Night");
  assert.equal(bench.at("2030-01-08T06:00:00Z").dls, "Hello");
  assert.equal(bench.at("2030-01-08T08:30:00Z").dls, "Hello");
});

test("changes are announced once, also after the clock is set back", () => {
  const bench = service("2030-01-07T07:00:00Z");
  bench.load({ weekly: [weekly("a", "08:00", "09:00", { dls: "x" })] });
  const changed = () => bench.events.filter((event) => event.type === "PROGRAMME_CHANGED").length;
  const before = changed();
  bench.at("2030-01-07T08:00:00Z");
  bench.at("2030-01-07T08:00:01Z");
  assert.equal(changed(), before + 1);
  bench.at("2030-01-07T07:30:00Z");
  assert.equal(changed(), before + 2);
  bench.at("2030-01-07T08:30:00Z");
  assert.equal(changed(), before + 3);
  // Days later, without a tick in between.
  assert.equal(bench.at("2030-01-20T08:30:00Z").dls, "x");
});

test("a run in the skipped hour does not happen and the preview says so; a repeated hour runs once", () => {
  const bench = service("2030-03-30T12:00:00Z");
  bench.load({ time_zone: "Europe/Madrid", weekly: [weekly("gap", "02:00", "02:30", { dls: "gap" }), weekly("over", "02:30", "03:30", { radiotext: "over" })] });
  const preview = bench.programme.preview(Date.parse("2030-03-30T12:00:00Z"), 1);
  assert.deepEqual(preview.skipped.map((run) => [run.entry, run.at_utc]), [["gap", "2030-03-31T01:00:00.000Z"]]);
  // 02:30 to 03:30 local is half an hour that night: from the jump.
  assert.deepEqual(preview.changes.map((change) => [change.local, change.programme.radiotext]),
    [["2030-03-31T03:00", "over"], ["2030-03-31T03:30", undefined]]);
  const back = service("2030-10-26T12:00:00Z");
  back.load({ time_zone: "Europe/Madrid", weekly: [weekly("twice", "02:00", "02:30", { dls: "x" })] });
  assert.deepEqual(back.programme.preview(Date.parse("2030-10-26T12:00:00Z"), 1).changes.map((change) => change.at_utc),
    ["2030-10-27T00:00:00.000Z", "2030-10-27T00:30:00.000Z"]);
  assert.deepEqual(back.at("2030-10-27T01:10:00Z"), {});
});

test("the grid keeps local time across the change of hour", () => {
  const bench = service("2030-03-29T00:00:00Z");
  bench.load({ time_zone: "Europe/Madrid", weekly: [weekly("noon", "12:00", "13:00", { dls: "noon" })] });
  const starts = bench.programme.preview(Date.parse("2030-03-30T00:00:00Z"), 2).changes.filter((change) => change.programme.dls === "noon");
  assert.deepEqual(starts.map((change) => change.at_utc), ["2030-03-30T11:00:00.000Z", "2030-03-31T10:00:00.000Z"]);
});

test("the preview lists only what changes, with the local time, and stops at its limit", () => {
  const bench = service("2030-01-07T00:00:00Z");
  bench.load({ weekly: [weekly("a", "08:00", "09:00", { dls: "x" }), weekly("same", "09:00", "10:00", { dls: "x" })] });
  const preview = bench.programme.preview(Date.parse("2030-01-07T00:00:00Z"), 1);
  assert.deepEqual(preview.changes.map((change) => change.local), ["2030-01-07T08:00", "2030-01-07T10:00"]);
  assert.equal(preview.truncated, false);
  assert.equal(bench.programme.view().next?.local, "2030-01-07T08:00");
  bench.load({ weekly: Array.from({ length: 24 }, (_item, hour) => weekly(`h${hour}`, `${String(hour).padStart(2, "0")}:00`, `${String(hour).padStart(2, "0")}:30`, { dls: "y" })) });
  const long = bench.programme.preview(Date.parse("2030-01-07T00:00:00Z"), 31);
  assert.equal(long.changes.length, 200);
  assert.equal(long.truncated, true);
});

test("a manual override wins over the timetable until it ends or is released", () => {
  const bench = service("2030-01-07T08:00:00Z");
  bench.load({ defaults: { dls: "base", radiotext: "text" }, weekly: [weekly("a", "08:00", "12:00", { dls: "grid" })] });
  bench.programme.force("operator-1", { dls: "now" }, 30);
  assert.equal(bench.programme.view().programme.dls, "now");
  assert.equal(bench.programme.view().sources.dls, "override");
  assert.equal(bench.programme.view().programme.radiotext, "text");
  assert.equal(bench.programme.view().next?.local, "2030-01-07T08:30");
  assert.equal(bench.at("2030-01-07T08:29:59Z").dls, "now");
  assert.equal(bench.at("2030-01-07T08:30:00Z").dls, "grid");
  assert.equal(bench.programme.override, null);
  assert.ok(bench.events.some((event) => event.type === "PROGRAMME_OVERRIDE" && event.payload.reason === "expired"));
  bench.programme.force("operator-1", { dls: "held" }, undefined);
  assert.equal(bench.at("2030-01-20T00:00:00Z").dls, "held");
  bench.programme.release();
  assert.equal(bench.programme.view().programme.dls, "base");
  assert.throws(() => bench.programme.release(), /no override/);
  for (const [changes, minutes] of [[{}, 5], [{ arm: true }, 5], [{ dls: "x" }, 0], [{ dls: "x" }, 10_081], [{ dls: "x" }, "5"]]) {
    assert.throws(() => bench.programme.force("operator-1", changes, minutes), { name: "Error" });
  }
});

test("the timetable and the override outlive a restart, and an unreadable file is set aside", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-programme-"));
  try {
    const first = service("2030-01-07T08:00:00Z", folder);
    first.load({ defaults: { dls: "kept" } });
    first.programme.force("operator-1", { radiotext: "forced" }, 60);
    const second = service("2030-01-07T08:10:00Z", folder);
    assert.equal(second.programme.revision, 1);
    assert.deepEqual(second.programme.view().programme, { dls: "kept", radiotext: "forced" });
    assert.deepEqual(service("2030-01-07T10:00:00Z", folder).programme.view().programme, { dls: "kept" });
    writeFileSync(join(folder, "programme.json"), '{"version":1,"revision":2,"timetable":{"time_zone":"Nowhere/Nothing"}}');
    const system = new System(loadConfig({ SYNWAVE_DATA_DIR: folder }), fakeClock("2030-01-07T08:00:00Z"));
    assert.equal(system.programme.loadFailed, true);
    assert.ok(system.activeAlarm("STATE_NOT_RESTORED"));
    assert.ok(readdirSync(folder).some((name) => name.startsWith("programme.json.bad-")));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const table = { time_zone: "UTC", defaults: { dls: "base" }, weekly: [weekly("a", "00:00", "01:00", { dls: "grid" })], events: [] };

function put(bench: ReturnType<typeof build>, revision: number, timetable: unknown, role: "engineer" | "operator" = "engineer") {
  return bench.post("/api/v1/programme/timetable", role, bench.command(role, "programme.timetable", "programme", { base_revision: revision, timetable }));
}

test("the API reads and writes the timetable with roles, revisions and the list of problems", () => {
  const bench = build();
  assert.equal(put(bench, 0, table, "operator").status, 403);
  const saved = put(bench, 0, table);
  assert.equal(saved.status, 200);
  assert.equal(resource(saved).revision, 1);
  assert.equal(resource(saved).programme.dls, "grid");
  assert.deepEqual(data(bench.get("/api/v1/programme/timetable")).timetable.weekly, table.weekly);
  assert.equal(error(put(bench, 0, table)).code, "STALE_REVISION");
  const bad = put(bench, 1, { ...table, defaults: { arm: true } });
  assert.equal(error(bad).code, "INVALID_SCHEMA");
  assert.equal(error(bad).details.problems[0].field, "defaults.arm");
  assert.equal(data(bench.get("/api/v1/programme")).revision, 1);
  const preview = data(bench.get("/api/v1/programme/preview?days=1&from=2000-01-01T00:00:00Z"));
  assert.equal(preview.changes[0].at_utc, "2000-01-01T01:00:00.000Z");
  for (const query of ["days=0", "days=32", "days=x", "from=tomorrow", "from=2000-13-01T00:00:00Z"]) {
    assert.equal(bench.get(`/api/v1/programme/preview?${query}`).status, 400, query);
  }
  assert.ok(bench.system.events.some((event) => event.event_type === "TIMETABLE_CHANGED"));
  assert.ok(bench.system.audit.some((entry) => entry.action === "programme.timetable" && entry.outcome === "ACCEPTED"));
});

test("the override has its own permission", () => {
  const bench = build();
  const order = (role: "viewer" | "operator" | "service", action: "override" | "release", parameters?: Record<string, unknown>) =>
    bench.post(`/api/v1/programme/${action}`, role, bench.command(role, `programme.${action}`, "programme", parameters));
  assert.equal(order("viewer", "override", { changes: { dls: "x" } }).status, 403);
  assert.equal(order("service", "override", { changes: { dls: "x" } }).status, 403);
  assert.equal(resource(order("operator", "override", { changes: { dls: "x" }, minutes: 5 })).override.actor, "operator-1");
  assert.equal(resource(order("operator", "release")).override, null);
  assert.equal(error(order("operator", "release")).code, "INVALID_STATE");
});

test("no timetable, event or override arms, enables or unmutes the transmitter", () => {
  const bench = build();
  const before = bench.system.transmitterView();
  put(bench, 0, {
    time_zone: "UTC", defaults: { service_label: "S", announcements: ["news"] },
    weekly: [weekly("a", "00:00", "24:00", { audio_source: "live" })], events: [once("e", "2000-01-01T00:00", "2000-01-02T00:00", { dls: "d" })],
  });
  bench.post("/api/v1/programme/override", "operator", bench.command("operator", "programme.override", "programme", { changes: { dls: "o" } }));
  for (let step = 0; step < 30; step += 1) bench.advance(3_600_000);
  const after = bench.system.transmitterView();
  assert.equal(after.state, before.state);
  assert.equal(after.transmit, "inhibited");
  assert.deepEqual(after.blockers, before.blockers);
  assert.equal(after.rf_condition, before.rf_condition);
  assert.equal(bench.system.muteRequest, null);
  assert.deepEqual(bench.system.settings, {});
  assert.equal(bench.system.generation, 0);
  for (const type of bench.system.events.map((event) => event.event_type)) assert.doesNotMatch(type, /^(TX_|READY|PREPARING|VALIDATING|STOP)/);
  // The programme code has nothing of the transmitter to call.
  for (const name of ["service.ts", "timetable.ts", "time.ts"]) {
    const source = readFileSync(new URL(`../src/programme/${name}`, import.meta.url), "utf8").replaceAll(/\/\/.*|\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(source, /system\.ts|simulator\.(apply|faults|restore)|transmitter|inhibit/, name);
  }
});

test("a backup carries the timetable and brings it back as a new revision", async () => {
  const bench = build();
  put(bench, 0, table);
  const accounts = new Accounts(bench.system.config, bench.clock, []);
  const backup = await makeBackup(bench.system, accounts, "a passphrase of the test");
  put(bench, 1, { ...table, defaults: { dls: "other" } });
  await restoreBackup(bench.system, accounts, "a passphrase of the test", backup, true);
  assert.equal(bench.system.programme.timetable.defaults.dls, "base");
  assert.equal(bench.system.programme.revision, 3);
});

test("over HTTP a timetable larger than a command is read, and no other route takes it", async () => {
  const system = new System(loadConfig({}), fakeClock("2030-01-07T08:00:00Z"));
  const server = createSynwaveServer(new Api(system, parseSecurity(securityDocument())));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const two = (value: number) => String(value).padStart(2, "0");
    // A day holds four of them, two hours apart, so that none overlaps another.
    const many = Array.from({ length: 100 }, (_item, index) => {
      const day = `2030-05-${two((index % 28) + 1)}T`;
      const hour = Math.floor(index / 28) * 2;
      return once(`event-${index}`, `${day}${two(hour)}:00`, `${day}${two(hour + 1)}:00`, { radiotext: "r".repeat(64), dls: "d".repeat(128) });
    });
    const send = async (path: string, action: string) => {
      const body = JSON.stringify({
        command_id: `big-${action}`, actor: "engineer-1", target: "programme", action, timestamp_utc: "2030-01-07T08:00:00Z",
        parameters: { base_revision: 0, timetable: { time_zone: "UTC", defaults: {}, weekly: [], events: many } },
      });
      assert.ok(body.length > 16_384);
      return fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.engineer}` }, body });
    };
    assert.equal((await send("/api/v1/programme/timetable", "programme.timetable")).status, 200);
    assert.equal((await send("/api/v1/programme/override", "programme.override")).status, 413);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
