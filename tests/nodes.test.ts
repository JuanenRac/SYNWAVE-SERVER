// =============================================================================
// SYNWAVE - tests/nodes.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Discovery, enrolment, health and removal of the simulated nodes, and that none
// of it moves the transmitter.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { makeBackup, restoreBackup } from "../src/backup.ts";
import { LogBook } from "../src/logbook.ts";
import { build, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-nodes-"));
  folders.push(made);
  return made;
};
after(() => folders.forEach((path) => rmSync(path, { recursive: true, force: true })));

const status = (bench: ReturnType<typeof build>, id: string) => bench.system.nodes.view().nodes.find((node) => node.node_id === id)?.status;
const nodeEvents = (bench: ReturnType<typeof build>) =>
  bench.system.events.filter((event) => event.event_type.startsWith("NODE_")).map((event) => [event.event_type, event.severity, event.payload?.status]);
const enrolAll = (bench: ReturnType<typeof build>) => {
  for (const node of bench.system.nodes.view().nodes) bench.system.nodes.enrol(node.node_id, node.fingerprint, "admin-1");
};

test("the nodes that answer are discovered and none is enrolled on its own", () => {
  const bench = build();
  const view = bench.system.nodes.view();
  assert.equal(view.simulated, true);
  assert.deepEqual(view.nodes.map((node) => [node.node_id, node.status, node.enrolled]), [
    ["fans-1", "discovered", false], ["pa-1", "discovered", false], ["pa-2", "discovered", false], ["supply-1", "discovered", false],
  ]);
  assert.deepEqual(nodeEvents(bench), []);
});

test("enrolment names the unit seen and is refused for any other", () => {
  const bench = build();
  const nodes = bench.system.nodes;
  assert.throws(() => nodes.enrol("pa-1", "5157000000ff", "admin-1"), { code: "INVALID_STATE", details: { reason: "fingerprint_mismatch" } });
  assert.throws(() => nodes.enrol("pa-1", undefined, "admin-1"), { details: { reason: "fingerprint_mismatch" } });
  assert.throws(() => nodes.enrol("pa-9", "5157000000a1", "admin-1"), { code: "NOT_FOUND" });
  nodes.enrol("pa-1", "5157000000a1", "admin-1");
  assert.equal(status(bench, "pa-1"), "online");
  assert.throws(() => nodes.enrol("pa-1", "5157000000a1", "admin-1"), { details: { reason: "already_enrolled" } });
  assert.throws(() => nodes.remove("pa-2", "admin-1"), { code: "NOT_FOUND" });
});

test("health follows what is heard: silent, fault, another unit, two at one place", () => {
  const bench = build({ SYNWAVE_FRESHNESS_MS: "3000" });
  enrolAll(bench);
  const units = bench.system.nodeSource.units;
  const pa1 = units[0]!;

  bench.system.nodeSource.units = units.slice(1);
  bench.advance(3000);
  assert.equal(status(bench, "pa-1"), "online", "not yet older than the limit");
  bench.advance(1);
  assert.equal(status(bench, "pa-1"), "silent");
  assert.equal(bench.system.nodes.view().nodes.find((node) => node.node_id === "pa-1")?.last_seen_age_ms, 3001);

  bench.system.nodeSource.units = [{ ...pa1, fault: true }, ...units.slice(1)];
  bench.advance(1000);
  assert.equal(status(bench, "pa-1"), "fault");

  bench.system.nodeSource.units = [{ ...pa1, fingerprint: "515700000099" }, ...units.slice(1)];
  bench.advance(4000);
  assert.equal(status(bench, "pa-1"), "replaced");
  assert.deepEqual(bench.system.nodes.view().nodes.find((node) => node.node_id === "pa-1")?.answering, ["515700000099"]);

  bench.system.nodeSource.units = [pa1, { ...pa1, fingerprint: "515700000099" }, ...units.slice(1)];
  bench.advance(1000);
  assert.equal(status(bench, "pa-1"), "conflict");

  bench.system.nodeSource.units = units;
  bench.advance(4000);
  assert.equal(status(bench, "pa-1"), "online");
  assert.deepEqual(nodeEvents(bench).filter(([type]) => type === "NODE_STATUS"), [
    ["NODE_STATUS", "WARNING", "silent"], ["NODE_STATUS", "WARNING", "fault"], ["NODE_STATUS", "WARNING", "replaced"],
    ["NODE_STATUS", "WARNING", "conflict"], ["NODE_STATUS", "INFO", "online"],
  ]);
});

test("two units at one place cannot be enrolled, and a lost link silences every node", () => {
  const bench = build();
  bench.system.nodeSource.units.push({ ...bench.system.nodeSource.units[0]!, fingerprint: "515700000099" });
  bench.advance(1000);
  assert.equal(status(bench, "pa-1"), "conflict");
  assert.throws(() => bench.system.nodes.enrol("pa-1", "5157000000a1", "admin-1"), { details: { reason: "address_conflict" } });

  bench.system.nodes.enrol("pa-2", "5157000000a2", "admin-1");
  bench.fault("link_lost");
  bench.advance(5000);
  assert.equal(status(bench, "pa-2"), "silent");
  assert.equal(status(bench, "supply-1"), undefined, "a node that is not enrolled and not heard is no longer listed");
});

test("enrolling and removing nodes never moves or enables the transmitter", () => {
  const bench = build();
  const before = bench.system.transmitterView();
  enrolAll(bench);
  bench.advance(1000);
  const after = bench.system.transmitterView();
  assert.equal(after.state, before.state);
  assert.equal(after.transmit, "inhibited");
  assert.ok(after.blockers.includes("PA_READY"));
  assert.deepEqual(after.blockers, before.blockers);
  bench.system.nodes.remove("pa-1", "admin-1");
  assert.equal(bench.system.transmitterView().state, before.state);
  assert.equal(status(bench, "pa-1"), "discovered");
});

test("the enrolled nodes outlive a restart, travel in a backup and a file that is not understood is set aside", async () => {
  const data = folder();
  const bench = build({ SYNWAVE_DATA_DIR: data });
  bench.system.nodes.enrol("pa-1", "5157000000a1", "admin-1");
  const again = build({ SYNWAVE_DATA_DIR: data });
  assert.equal(status(again, "pa-1"), "online");

  const backup = await makeBackup(again.system, again.api.accounts, "a long passphrase");
  again.system.nodes.remove("pa-1", "admin-1");
  await restoreBackup(again.system, again.api.accounts, "a long passphrase", backup, true);
  assert.equal(status(again, "pa-1"), "online");

  writeFileSync(join(data, "nodes.json"), "{\"version\":1,\"nodes\":[{}]}");
  const broken = build({ SYNWAVE_DATA_DIR: data });
  assert.equal(status(broken, "pa-1"), "discovered");
  assert.ok(broken.system.activeAlarm("STATE_NOT_RESTORED"));
  assert.ok(readdirSync(data).some((name) => name.startsWith("nodes.json.bad-")));
});

test("over HTTP every role reads, only an administrator enrols or removes, with a confirmation, and each order is audited", async () => {
  const bench = build();
  const server = createSynwaveServer(bench.api, undefined, { log: new LogBook() });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/nodes`;
  const call = async (path: string, role: keyof typeof TOKENS | "nobody", body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(role === "nobody" ? {} : { authorization: `Bearer ${TOKENS[role]}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    return { status: response.status, cache: response.headers.get("cache-control"), body: (await response.json()) as any };
  };
  try {
    assert.equal((await call("", "nobody")).status, 401);
    const list = await call("", "viewer");
    assert.equal(list.status, 200);
    assert.equal(list.cache, "no-store");
    assert.equal(list.body.data.nodes.length, 4);
    const order = { fingerprint: "5157000000a1", confirm: true };
    for (const role of ["viewer", "operator", "engineer", "service"] as const) {
      assert.equal((await call("/pa-1/enrol", role, order)).status, 403);
      assert.equal((await call("/pa-1/delete", role, { confirm: true })).status, 403);
    }
    const unconfirmed = await call("/pa-1/enrol", "administrator", { fingerprint: order.fingerprint });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.body.error.details.reason, "confirmation_missing");
    assert.equal((await call("/pa-1/enrol", "administrator", "{")).status, 400);
    const done = await call("/pa-1/enrol", "administrator", order);
    assert.equal(done.status, 200);
    assert.equal(done.body.data.nodes[0].enrolled_by, "administrator-1");
    assert.equal((await call("/pa-1/delete", "administrator", { confirm: true })).status, 200);
    assert.equal((await call("/pa-1/delete", "administrator", { confirm: true })).status, 404);
    const audit = bench.system.audit.filter((entry) => entry.action.startsWith("node."));
    assert.ok(audit.some((entry) => entry.action === "node.enrol" && entry.outcome === "ACCEPTED" && entry.target === "pa-1"));
    assert.ok(audit.some((entry) => entry.role === "viewer" && entry.outcome === "PERMISSION_DENIED"));
    assert.ok(audit.some((entry) => entry.action === "node.remove" && entry.outcome === "NOT_FOUND"));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
