// =============================================================================
// SYNWAVE - tests/failures.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Limits of the fields, hostile bodies, the error of each kind of refusal and
// simple concurrency. Everything runs on the simulator with a fixed clock.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { API_ERRORS } from "../src/errors.ts";
import { SETTINGS_MAX } from "../src/system.ts";
import { build, data, error, TOKENS } from "./helpers.ts";

async function listening(server: Server, run: (port: number) => Promise<void>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const CREATE = "/api/v1/config-transactions";

test("every refusal carries the status of its code, a correlation id and is never retryable by mistake", () => {
  const bench = build();
  const cases = [
    bench.get("/api/v1/nothing-here"),
    bench.get("/api/v1/config-transactions/missing"),
    bench.get("/api/v1/operations/missing"),
    bench.get("/api/v1/audit/events", "viewer"),
    bench.api.handle({ method: "GET", url: "/api/v1/system", address: "a" }),
    bench.post("/api/v1/rf/inhibit", "operator", { nonsense: true }),
  ];
  const expected = ["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "PERMISSION_DENIED", "UNAUTHENTICATED", "INVALID_SCHEMA"] as const;
  cases.forEach((answer, index) => {
    const code = expected[index] as keyof typeof API_ERRORS;
    assert.equal(answer.status, API_ERRORS[code].http, code);
    assert.equal(answer.body.status, "error");
    assert.equal(error(answer).code, code);
    assert.equal(error(answer).retryable, API_ERRORS[code].retryable);
    assert.equal(error(answer).correlation_id, answer.body.request_id);
  });
});

test("an unknown route or a wrong method is refused after the token is checked, so it tells nothing to a stranger", () => {
  const bench = build();
  const stranger = bench.api.handle({ method: "GET", url: "/api/v1/not-a-route", address: "x" });
  assert.equal(error(stranger).code, "UNAUTHENTICATED");
  const wrongMethod = bench.api.handle({ method: "DELETE", url: "/api/v1/system", authorization: `Bearer ${TOKENS.viewer}`, address: "x" });
  assert.equal(error(wrongMethod).code, "NOT_FOUND");
  const put = bench.api.handle({ method: "PUT", url: CREATE, authorization: `Bearer ${TOKENS.engineer}`, address: "x", body: {} });
  assert.equal(error(put).code, "NOT_FOUND");
});

test("authorization headers that are not a bearer token are refused and counted as failures", () => {
  const bench = build({ SYNWAVE_AUTH_FAILURES_PER_MINUTE: "3" });
  const wrong = ["", "Bearer", "Bearer ", `Basic ${TOKENS.viewer}`, TOKENS.viewer, `Bearer ${TOKENS.viewer}x`];
  for (const authorization of wrong) {
    const answer = bench.api.handle({ method: "GET", url: "/api/v1/system", authorization, address: "w" });
    assert.ok(["UNAUTHENTICATED", "RATE_LIMITED"].includes(error(answer).code as string), authorization);
  }
  const held = bench.api.handle({ method: "GET", url: "/api/v1/system", authorization: `Bearer ${TOKENS.viewer}`, address: "w" });
  assert.equal(held.status, 429);
  assert.equal(error(held).retryable, true);
  // Another address is not affected.
  assert.equal(bench.api.handle({ method: "GET", url: "/api/v1/system", authorization: `Bearer ${TOKENS.viewer}`, address: "other" }).status, 200);
});

test("a body that is not an object is refused as a schema error for every kind of command", () => {
  const bench = build();
  for (const body of [undefined, null, 0, "text", true, [], [bench.command("operator", "rf.inhibit", "rf")]]) {
    const answer = bench.post("/api/v1/rf/inhibit", "operator", body);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(error(answer).code, "INVALID_SCHEMA");
  }
  assert.equal(bench.system.transmitter, "STOPPED");
});

test("each missing or mistyped field of a command is named and nothing happens", () => {
  const bench = build();
  const good = bench.command("operator", "rf.inhibit", "rf");
  for (const field of Object.keys(good)) {
    const body: Record<string, unknown> = { ...good };
    delete body[field];
    const answer = bench.post("/api/v1/rf/inhibit", "operator", body);
    assert.equal(error(answer).code, "INVALID_SCHEMA", `missing ${field}`);
    assert.ok(Array.isArray(error(answer).details?.errors), `missing ${field}`);
  }
  for (const [field, value] of [["command_id", 7], ["actor", null], ["target", ""], ["action", {}], ["timestamp_utc", "yesterday"], ["parameters", []]] as const) {
    assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, [field]: value })).code, "INVALID_SCHEMA", field);
  }
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, extra: 1 })).code, "INVALID_SCHEMA");
  assert.equal(bench.system.audit.filter((entry) => entry.action === "rf.inhibit").length, 0);
});

test("the identifier of a command has 1 to 64 safe characters", () => {
  const bench = build();
  const send = (id: string) => bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf", undefined, id));
  assert.equal(error(send("a".repeat(65))).code, "INVALID_SCHEMA");
  for (const id of ["has space", "semi;colon", "slash/id", "new\nline", "ñandú", "\u0000"]) {
    assert.equal(error(send(id)).code, "INVALID_SCHEMA", JSON.stringify(id));
  }
  assert.equal(send("a".repeat(64)).status, 200);
  assert.equal(send("x").status, 200);
});

test("the limits of a transaction: identifier, base generation and the number and size of the settings", () => {
  const bench = build();
  const make = (parameters: Record<string, unknown>) => bench.post(CREATE, "engineer", bench.command("engineer", "config.create", "config", parameters));
  const settings = { alpha: 1 };
  assert.equal(error(make({ txn_id: "", base_generation: 0, settings })).code, "INVALID_SCHEMA");
  assert.equal(error(make({ txn_id: "t".repeat(65), base_generation: 0, settings })).code, "INVALID_SCHEMA");
  assert.equal(error(make({ txn_id: "bad id", base_generation: 0, settings })).code, "INVALID_SCHEMA");
  assert.equal(error(make({ txn_id: 5, base_generation: 0, settings })).code, "INVALID_SCHEMA");
  for (const base of [-1, 1.5, "0", null, Number.NaN]) {
    assert.equal(error(make({ txn_id: "b1", base_generation: base, settings })).code, "INVALID_SCHEMA", String(base));
  }
  assert.equal(make({ txn_id: "t".repeat(64), base_generation: 0, settings }).status, 201);
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_value, index) => [`k${index}`, index]));
  assert.equal(make({ txn_id: "many-ok", base_generation: 0, settings: many(SETTINGS_MAX) }).status, 201);
  assert.equal(error(make({ txn_id: "many-bad", base_generation: 0, settings: many(SETTINGS_MAX + 1) })).code, "INVALID_SCHEMA");
  assert.equal(error(make({ txn_id: "empty", base_generation: 0, settings: {} })).code, "INVALID_SCHEMA");
  assert.equal(make({ txn_id: "text-ok", base_generation: 0, settings: { text: "x".repeat(256) } }).status, 201);
  assert.equal(error(make({ txn_id: "text-bad", base_generation: 0, settings: { text: "x".repeat(257) } })).code, "INVALID_SCHEMA");
});

test("the names and the values of the settings are limited to flat numbers, texts and booleans", () => {
  const bench = build();
  let counter = 0;
  const attempt = (settings: unknown) =>
    bench.post(CREATE, "engineer", bench.command("engineer", "config.create", "config", { txn_id: `s${counter++}`, base_generation: 0, settings }));
  const refused: unknown[] = [
    [], "text", 7, null, { Upper: 1 }, { "1start": 1 }, { "has space": 1 }, { ["a".repeat(65)]: 1 }, { "": 1 }, { __proto__x: 1 },
    { nested: { a: 1 } }, { list: [1, 2] }, { nothing: null }, { huge: Number.POSITIVE_INFINITY }, { nan: Number.NaN },
  ];
  for (const settings of refused) assert.equal(error(attempt(settings)).code, "INVALID_SCHEMA", JSON.stringify(settings));
  assert.equal(attempt({ a: 1, b: "two", c: true, d: -0.5, "e.f_g9": 1e300 }).status, 201);
  assert.equal(attempt({ ["a".repeat(64)]: 1 }).status, 201);
});

test("hostile keys do not reach the prototype of the settings or of the answers", () => {
  const bench = build();
  const hostile = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}') as unknown;
  const body = JSON.parse(JSON.stringify(bench.command("engineer", "config.create", "config", { txn_id: "p1", base_generation: 0, settings: { alpha: 1 } }))) as Record<string, unknown>;
  for (const place of ["parameters", "root"]) {
    const sent = place === "root" ? JSON.parse(`{"__proto__":{"polluted":true},${JSON.stringify(body).slice(1)}`) : { ...body, parameters: hostile };
    const answer = bench.post(CREATE, "engineer", sent);
    assert.equal(answer.status, 400, place);
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  // The identifier of a transaction may look like a prototype name: it is only a key of a map.
  const odd = bench.post(CREATE, "engineer", bench.command("engineer", "config.create", "config", { txn_id: "__proto__", base_generation: 0, settings: { alpha: 1 } }));
  assert.equal(odd.status, 201);
  assert.equal(bench.get(`${CREATE}/__proto__`).status, 200);
  assert.equal(bench.get(`${CREATE}/constructor`).status, 404);
  assert.equal(bench.get(`${CREATE}/toString`).status, 404);
});

test("the path of a request is exact: extra parts, empty parts and encoded slashes find nothing", () => {
  const bench = build();
  for (const url of ["/api/v1/config-transactions//stage", "/api/v1/alarms/a/b/acknowledge", "/api/v1/system/", "/api/v2/system", "/API/v1/system", "/api/v1/config-transactions/a%2Fb"]) {
    assert.equal(bench.get(url, "engineer").status, 404, url);
  }
  assert.equal(bench.get("/api/v1/system?x=1&x=2").status, 200);
  assert.equal(bench.get("/api/v1/system#fragment").status, 200);
});

test("the query of the events is read strictly: junk gives a snapshot, never a crash", () => {
  const bench = build();
  for (const query of ["sequence=abc", "sequence=1.5", "sequence=-1", "sequence=", "sequence=99999999999999999999", "boot_id=nope&sequence=0", "boot_id=&sequence=", `sequence=${"9".repeat(500)}`]) {
    const answer = bench.get(`/api/v1/events?${query}`);
    assert.equal(answer.status, 200, query);
    assert.equal(data(answer).snapshot_required, true, query);
  }
  // A client that has seen nothing of this boot is given every event that is kept.
  const fromStart = data(bench.get(`/api/v1/events?boot_id=${bench.system.bootId}&sequence=-1`));
  assert.equal(fromStart.snapshot_required, false);
  assert.equal(fromStart.events.length, bench.system.events.length);
});

test("an actor that is not the caller, a wrong action and a wrong target are refused without an effect", () => {
  const bench = build();
  const good = bench.command("operator", "rf.inhibit", "rf");
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, actor: "operator-2" })).code, "PERMISSION_DENIED");
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, actor: "viewer-1" })).code, "PERMISSION_DENIED");
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, action: "sim.fault" })).code, "INVALID_SCHEMA");
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", { ...good, target: "simulator" })).code, "INVALID_SCHEMA");
  assert.equal(error(bench.post("/api/v1/alarms/ghost/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "other"))).code, "INVALID_SCHEMA");
  assert.equal(error(bench.post("/api/v1/alarms/ghost/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "ghost"))).code, "NOT_FOUND");
  assert.equal(error(bench.post("/api/v1/maintenance/clear-fault", "service", bench.command("service", "fault.clear", "ghost", { alarm_id: "other" }))).code, "INVALID_SCHEMA");
  assert.equal(error(bench.post("/api/v1/maintenance/clear-fault", "service", bench.command("service", "fault.clear", "x", { alarm_id: 5 }))).code, "INVALID_SCHEMA");
});

test("the simulator faults refuse unknown names, a missing flag and a flag that is not a boolean", () => {
  const bench = build();
  const send = (parameters?: Record<string, unknown>) => bench.post("/api/v1/sim/faults", "engineer", bench.command("engineer", "sim.fault", "simulator", parameters));
  for (const parameters of [undefined, {}, { fault: "sensor_fault" }, { active: true }, { fault: "explosion", active: true }, { fault: "sensor_fault", active: "yes" }, { fault: ["sensor_fault"], active: true }]) {
    assert.equal(error(send(parameters)).code, "INVALID_SCHEMA", JSON.stringify(parameters));
  }
  assert.equal(bench.system.simulator.faults.size, 0);
});

test("a command stays refused when it is too old or too far in the future, but is accepted at the edge", () => {
  const bench = build();
  const max = bench.system.config.commandMaxAgeMs;
  const at = (offset: number) => ({
    ...bench.command("engineer", "sim.fault", "simulator", { fault: "sensor_fault", active: false }),
    timestamp_utc: new Date(bench.clock.wall().getTime() + offset).toISOString(),
  });
  assert.equal(error(bench.post("/api/v1/sim/faults", "engineer", at(max + 1))).code, "STALE_COMMAND");
  assert.equal(error(bench.post("/api/v1/sim/faults", "engineer", at(-max - 1))).code, "STALE_COMMAND");
  assert.equal(bench.post("/api/v1/sim/faults", "engineer", at(max)).status, 200);
  assert.equal(bench.post("/api/v1/sim/faults", "engineer", at(-max)).status, 200);
});

test("the same identifier with other content is a conflict, even after a refusal, and the first answer is kept", () => {
  const bench = build();
  const id = "same-id";
  const refused = bench.post("/api/v1/alarms/ghost/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "ghost", undefined, id));
  assert.equal(error(refused).code, "NOT_FOUND");
  const again = bench.post("/api/v1/alarms/ghost/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "ghost", undefined, id));
  assert.deepEqual(again.body, refused.body);
  const other = bench.post("/api/v1/alarms/other/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "other", undefined, id));
  assert.equal(other.status, 409);
  assert.equal(error(other).code, "ID_CONFLICT");
  assert.equal(data(other).command.outcome, "CONFLICT");
  // The reason is part of the content: a different reason is a different command.
  const withReason = { ...bench.command("operator", "alarm.acknowledge", "ghost", undefined, id), reason: "because" };
  assert.equal(error(bench.post("/api/v1/alarms/ghost/acknowledge", "operator", withReason)).code, "ID_CONFLICT");
});

test("a command that fails is looked up by its operation and keeps its outcome", () => {
  const bench = build();
  const refused = bench.post("/api/v1/alarms/ghost/acknowledge", "operator", bench.command("operator", "alarm.acknowledge", "ghost"));
  const operation = data(refused).command.operation_id as string;
  assert.equal(data(refused).command.outcome, "REJECTED");
  assert.equal(data(refused).command.detail, "NOT_FOUND");
  const found = bench.get(`/api/v1/operations/${operation}`);
  assert.equal(data(found).http_status, 404);
  assert.deepEqual(data(found).response, refused.body);
  assert.equal(bench.get("/api/v1/operations/not-an-operation").status, 404);
});

test("many different commands in a row are all answered and audited, and the log of audit stays bounded", () => {
  const bench = build();
  for (let index = 0; index < 1200; index += 1) {
    assert.equal(bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf", undefined, `c${index}`)).status, 200);
  }
  assert.ok(bench.system.audit.length <= 1000);
  assert.ok(bench.system.events.length <= 1000);
  assert.equal(bench.system.audit.at(-1)?.action, "rf.inhibit");
  const sequences = bench.system.events.map((event) => event.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b));
  assert.equal(new Set(sequences).size, sequences.length);
});

test("two transactions cannot both commit on the same generation, and a second one on a stale base is refused", () => {
  const bench = build();
  bench.prepared("first");
  bench.prepared("second");
  assert.equal(bench.step("first", "commit").status, 200);
  const late = bench.step("second", "commit");
  assert.ok(late.status >= 400, "the second commit must not succeed");
  assert.equal(bench.system.generation, 1);
  assert.deepEqual(bench.system.settings, { alpha: 1, beta: "two" });
  assert.equal(error(bench.create("third", { alpha: 2 }, 0)).code, "STALE_REVISION");
});

test("an unknown transaction and a step out of order are refused with their own codes", () => {
  const bench = build();
  for (const name of ["stage", "validate", "prepare", "commit", "abort"]) {
    assert.equal(error(bench.step("ghost", name)).code, "NOT_FOUND", name);
  }
  bench.create("order");
  for (const name of ["validate", "prepare", "commit"]) {
    const answer = bench.step("order", name);
    assert.equal(error(answer).code, "INVALID_STATE", name);
  }
  assert.equal(bench.step("order", "abort").status, 200);
  assert.equal(error(bench.step("order", "stage")).code, "INVALID_STATE");
  // The same content under the same identifier is the same transaction; other content is a conflict.
  assert.equal(bench.create("order").status, 201);
  assert.equal(error(bench.create("order", { alpha: 99 })).code, "ID_CONFLICT");
});

test("over the network a body that is broken or hostile gets the error envelope, not a crash", async () => {
  const bench = build();
  await listening(createSynwaveServer(bench.api), async (port) => {
    const url = `http://127.0.0.1:${port}/api/v1/rf/inhibit`;
    const headers = { authorization: `Bearer ${TOKENS.operator}`, "content-type": "application/json" };
    const send = (body: string, extra: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { ...headers, ...extra }, body });
    for (const body of ["{", "[", "nope", "{\"a\":", "\u0000", "{\"a\":1}}"]) {
      const answer = await send(body);
      assert.equal(answer.status, 400, body);
      assert.equal(((await answer.json()) as { error: { code: string } }).error.code, "INVALID_SCHEMA");
    }
    const deep = "[".repeat(5000) + "]".repeat(5000);
    assert.equal((await send(deep)).status, 400);
    const big = await send(JSON.stringify({ padding: "x".repeat(16 * 1024) }));
    assert.equal(big.status, 413);
    assert.equal(((await big.json()) as { error: { code: string } }).error.code, "PAYLOAD_TOO_LARGE");
    const plain = await send(JSON.stringify(bench.command("operator", "rf.inhibit", "rf")), { "content-type": "text/plain" });
    assert.equal(plain.status, 400);
    assert.equal(bench.system.transmitter, "STOPPED");
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
  });
});

test("over the network the same command sent many times at once happens once", async () => {
  const bench = build();
  await listening(createSynwaveServer(bench.api), async (port) => {
    const body = JSON.stringify(bench.command("operator", "rf.inhibit", "rf", undefined, "parallel-1"));
    const call = () => fetch(`http://127.0.0.1:${port}/api/v1/rf/inhibit`, {
      method: "POST", headers: { authorization: `Bearer ${TOKENS.operator}`, "content-type": "application/json" }, body,
    });
    const answers = await Promise.all(Array.from({ length: 12 }, call));
    const bodies = await Promise.all(answers.map(async (answer) => ({ status: answer.status, json: (await answer.json()) as Record<string, any> })));
    assert.ok(bodies.every((answer) => answer.status === 200));
    assert.equal(new Set(bodies.map((answer) => answer.json.data.command.operation_id)).size, 1);
    assert.equal(bench.system.audit.filter((entry) => entry.action === "rf.inhibit").length, 1);
  });
});

test("over the network different commands in parallel each get their own answer and the audit counts them all", async () => {
  const bench = build();
  await listening(createSynwaveServer(bench.api), async (port) => {
    const call = (index: number) => fetch(`http://127.0.0.1:${port}/api/v1/rf/inhibit`, {
      method: "POST", headers: { authorization: `Bearer ${TOKENS.operator}`, "content-type": "application/json" },
      body: JSON.stringify(bench.command("operator", "rf.inhibit", "rf", undefined, `p${index}`)),
    });
    const answers = await Promise.all(Array.from({ length: 25 }, (_value, index) => call(index)));
    assert.ok(answers.every((answer) => answer.status === 200));
    const ids = await Promise.all(answers.map(async (answer) => ((await answer.json()) as { request_id: string }).request_id));
    assert.equal(new Set(ids).size, 25);
    assert.equal(bench.system.audit.filter((entry) => entry.action === "rf.inhibit").length, 25);
  });
});
