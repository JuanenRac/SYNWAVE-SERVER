// =============================================================================
// SYNWAVE - tests/update.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The updates of the programs: the checks of a package, the two ways in over
// HTTP and the update agent on a throwaway folder. The keys are made for each
// run and no network is used.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { createSynwaveServer, updateHooks } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { VERSION } from "../src/status.ts";
import { latestPackage } from "../src/update/github.ts";
import { Installer, type AgentOptions } from "../src/update/installer.ts";
import { UpdateManager, type UpdateConfig } from "../src/update/manager.ts";
import { compareVersions, packageName, PackageError, readArchive, sha256, signedText, verifyPackage, type Component } from "../src/update/package.ts";
import { build, TOKENS } from "./helpers.ts";

const pair = generateKeyPairSync("ed25519");
const KEY = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");

function tar(files: [string, string, string?][]): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content, type = "0"] of files) {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(content.length.toString(8).padStart(11, "0"), 124);
    header.write(type, 156);
    const data = Buffer.alloc(Math.ceil(content.length / 512) * 512);
    data.write(content);
    blocks.push(header, data);
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

function packed(component: Component, version: string) {
  const archive = component === "server"
    ? tar([["dist/server.mjs", `// ${version}`], ["package.json", JSON.stringify({ version })], ["package-lock.json", "{}"]])
    : tar([["dist/index.html", version]]);
  const signature = sign(null, signedText(component, version, sha256(archive)), pair.privateKey).toString("hex");
  return { name: `synwave-${component}-${version}.tgz`, archive, signature };
}

const reason = (expected: string) => (error: unknown) => error instanceof PackageError && error.reason === expected;

test("a package is accepted only with its name, its signature and its content", () => {
  const good = packed("server", "9.0.0");
  assert.equal(verifyPackage(good.name, good.archive, good.signature, KEY).version, "9.0.0");
  assert.throws(() => verifyPackage("synwave-server-9.0.1.tgz", good.archive, good.signature, KEY), reason("bad_signature"));
  assert.throws(() => verifyPackage(good.name, good.archive, "0".repeat(128), KEY), reason("bad_signature"));
  assert.throws(() => verifyPackage(good.name, good.archive, good.signature, ""), reason("no_key"));
  assert.throws(() => verifyPackage("../synwave-server-9.0.0.tgz", good.archive, good.signature, KEY), reason("bad_name"));
  const other = generateKeyPairSync("ed25519").privateKey;
  const forged = sign(null, signedText("server", "9.0.0", sha256(good.archive)), other).toString("hex");
  assert.throws(() => verifyPackage(good.name, good.archive, forged, KEY), reason("bad_signature"));
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0.1"), -1);
});

test("an archive that leaves its folder, holds a link or is cut is refused", () => {
  assert.throws(() => readArchive(tar([["../etc/passwd", "x"]])), reason("unsafe_path"));
  assert.throws(() => readArchive(tar([["/etc/passwd", "x"]])), reason("unsafe_path"));
  assert.throws(() => readArchive(tar([["dist/link", "", "2"]])), reason("unsafe_path"));
  assert.throws(() => readArchive(tar([["a", "1"], ["a", "2"]])), reason("bad_archive"));
  assert.throws(() => readArchive(Buffer.from("not a package")), reason("bad_archive"));
});

test("the GitHub way follows only the release of its repository and checks the published hash", async () => {
  const good = packed("studio", "9.0.0");
  const base = "https://github.com/JuanenRac/SYNWAVE-STUDIO/releases/download/v9.0.0/";
  const transport = (hash: string, host = base) => (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/releases/latest")) {
      const assets = ["", ".sha256", ".sig"].map((end) => ({ name: good.name + end, browser_download_url: host + good.name + end }));
      return new Response(JSON.stringify({ tag_name: "v9.0.0", assets }));
    }
    return new Response(url.endsWith(".sha256") ? `${hash}  ${good.name}\n` : url.endsWith(".sig") ? `${good.signature}\n` : new Uint8Array(good.archive));
  }) as typeof fetch;
  const found = await latestPackage(transport(sha256(good.archive)), "studio", 1024 * 1024);
  assert.equal(found.name, good.name);
  assert.equal(found.signature, good.signature);
  await assert.rejects(latestPackage(transport("0".repeat(64)), "studio", 1024 * 1024), reason("bad_hash"));
  await assert.rejects(latestPackage(transport(sha256(good.archive), "https://example.invalid/"), "studio", 1024 * 1024), reason("incomplete_release"));
  await assert.rejects(latestPackage(transport(sha256(good.archive)), "studio", 10), reason("too_large"));
  await assert.rejects(latestPackage((async () => new Response("", { status: 404 })) as typeof fetch, "studio", 10), reason("no_release"));
});

test("both ways are off by default", () => {
  const { update } = loadConfig({});
  assert.deepEqual([update.upload, update.github, update.simulate, update.publicKey], [false, false, false, ""]);
});

async function served(env: Record<string, string>, run: (call: (path: string, init?: RequestInit, role?: keyof typeof TOKENS) => Promise<{ status: number; data: any; error: any }>, audit: () => string[]) => Promise<void>) {
  const bench = build(env);
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/update`;
  try {
    await run(async (path, init = {}, role = "administrator") => {
      const response = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${TOKENS[role]}`, ...(init.headers as Record<string, string> | undefined) } });
      const body = (await response.json()) as { data?: unknown; error?: unknown };
      return { status: response.status, data: body.data as any, error: body.error as any };
    }, () => bench.system.audit.map((entry) => `${entry.action} ${entry.outcome}`));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

type Call = (path: string, init?: RequestInit, role?: keyof typeof TOKENS) => Promise<{ status: number; data: any; error: any }>;
/** Both steps of an order that needs two: the second repeats the first with the identifier it answered. */
async function twice(call: Call, path: string, body: Record<string, unknown>, role: keyof typeof TOKENS = "administrator") {
  const first = await call(path, json(body), role);
  return first.data?.confirmation === undefined ? first : call(path, json({ ...body, confirmation: first.data.confirmation.id }), role);
}
const upload = (item: { name: string; archive: Buffer; signature: string }): RequestInit => ({
  method: "POST", body: new Uint8Array(item.archive),
  headers: { "Content-Type": "application/octet-stream", "X-Synwave-File": item.name, "X-Synwave-Signature": item.signature },
});

test("only service and administrator reach the updates, and a way that is off refuses", async () => {
  await served({}, async (call, audit) => {
    for (const role of ["viewer", "operator", "engineer"] as const) {
      assert.equal((await call("", {}, role)).status, 403, role);
      assert.equal((await call("/upload", upload(packed("server", "9.0.0")), role)).status, 403, role);
    }
    assert.equal((await call("", {}, "service")).status, 200);
    assert.equal((await call("", { headers: { Authorization: "Bearer nobody" } })).status, 401);
    const view = (await call("")).data;
    assert.deepEqual([view.upload, view.github, view.plan], [false, false, null]);
    assert.equal((await call("/upload", upload(packed("server", "9.0.0")))).error.details.reason, "disabled");
    assert.equal((await call("/github", json({ component: "server" }))).error.details.reason, "disabled");
    assert.equal((await call("/rollback", json({ component: "server", confirm: true }))).error.details.reason, "disabled");
    assert.ok(audit().includes("update.upload PERMISSION_DENIED"));
    assert.ok(audit().includes("update.upload disabled"));
  });
});

test("upload, install and go back on the simulator", async () => {
  await served({ SYNWAVE_UPDATE_UPLOAD: "1", SYNWAVE_UPDATE_SIMULATE: "1", SYNWAVE_UPDATE_PUBLIC_KEY: KEY, SYNWAVE_UPDATE_MAX_MB: "1" }, async (call, audit) => {
    const good = packed("server", "9.0.0");
    assert.equal((await call("/upload", upload({ ...good, signature: "f".repeat(128) }))).error.details.reason, "bad_signature");
    assert.equal((await call("/upload", upload({ ...good, archive: Buffer.alloc(1024 * 1024 + 1) }))).status, 413);
    const plan = (await call("/upload", upload(good))).data.plan;
    assert.deepEqual([plan.component, plan.version, plan.installed, plan.change, plan.source], ["server", "9.0.0", VERSION, "upgrade", "upload"]);
    assert.equal(plan.signature, undefined);
    assert.equal((await call("/install", json({ plan_id: plan.plan_id }))).error.details.reason, "confirmation_missing");
    assert.equal((await call("/install", json({ plan_id: "other", confirm: true }))).error.details.reason, "plan_changed");
    const done = (await twice(call, "/install", { plan_id: plan.plan_id, confirm: true })).data;
    assert.equal(done.report.state, "done");
    assert.equal(done.components[0].installed, "9.0.0");
    const older = (await call("/upload", upload(packed("server", "8.0.0")))).data.plan;
    assert.equal((await call("/install", json({ plan_id: older.plan_id, confirm: true }))).error.details.reason, "downgrade_unconfirmed");
    const back = (await twice(call, "/rollback", { component: "server", confirm: true }, "service")).data;
    assert.equal(back.components[0].installed, VERSION);
    assert.ok(audit().includes("update.install ACCEPTED"));
  });
});

const QUIET = { quiet: () => true, notice: () => undefined };

function confirmed(manager: UpdateManager, planId: string): void {
  const asked = manager.install(planId, true, { actor: "a" }) as { confirmation: { id: string } };
  manager.install(planId, true, { actor: "a", confirmation: asked.confirmation.id });
}

function folders() {
  const root = mkdtempSync(join(tmpdir(), "synwave-update-"));
  const options: AgentOptions = {
    enabled: true, allowDowngrade: false, publicKey: KEY, maxBytes: 1024 * 1024,
    spool: join(root, "spool"), state: join(root, "state"), prefix: join(root, "opt"),
  };
  mkdirSync(join(options.prefix, "server", "dist"), { recursive: true });
  writeFileSync(join(options.prefix, "server", "package.json"), JSON.stringify({ version: "1.0.0" }));
  writeFileSync(join(options.prefix, "server", "dist", "server.mjs"), "// 1.0.0");
  const config: UpdateConfig = { upload: true, github: false, simulate: false, dir: options.spool, stateDir: options.state, publicKey: KEY, maxBytes: options.maxBytes, checkHours: 0 };
  const calls: string[] = [];
  const agent = (well: (version: string) => boolean, change: Partial<AgentOptions> = {}) => new Installer({ ...options, ...change }, {
    installDependencies: async () => void calls.push("npm"),
    restart: async () => void calls.push("restart"),
    healthy: async (_component, version) => well(version),
  });
  const running = () => readFileSync(join(options.prefix, "server", "dist", "server.mjs"), "utf8");
  const ask = (version: string) => {
    const manager = new UpdateManager(config, undefined, undefined, QUIET);
    const item = packed("server", version);
    const view = manager.upload(item.name, item.archive, item.signature) as { plan: { plan_id: string } };
    confirmed(manager, view.plan.plan_id);
    return manager;
  };
  return { root, options, config, calls, agent, running, ask };
}

test("the agent installs beside the old version and goes back on request", async () => {
  const bench = folders();
  try {
    const manager = bench.ask("9.0.0");
    assert.throws(() => manager.upload("a", Buffer.alloc(0), ""), /refused/);
    assert.equal((await bench.agent(() => true).run())?.state, "done");
    assert.equal(bench.running(), "// 9.0.0");
    assert.equal(existsSync(join(bench.options.spool, "request.json")), false);
    assert.deepEqual(bench.calls, ["npm", "restart"]);
    const back = new UpdateManager(bench.config, undefined, undefined, QUIET);
    const asked = back.rollback("server", { actor: "a" }) as { confirmation: { id: string } };
    back.rollback("server", { actor: "a", confirmation: asked.confirmation.id });
    assert.equal((await bench.agent(() => true).run())?.state, "done");
    assert.equal(bench.running(), "// 1.0.0");
    assert.equal(await bench.agent(() => true).run(), null);
  } finally {
    rmSync(bench.root, { recursive: true, force: true });
  }
});

test("the agent puts the old version back when the new one is not well, and finishes a cut run", async () => {
  const bench = folders();
  try {
    bench.ask("9.0.0");
    const report = await bench.agent((version) => version !== "9.0.0").run();
    assert.deepEqual([report?.state, report?.error], ["rolled_back", "not_healthy"]);
    assert.equal(bench.running(), "// 1.0.0");
    writeFileSync(join(bench.options.state, "journal.json"), JSON.stringify({ action: "install", component: "server", folder: "server-initial", version: "1.0.0" }));
    assert.equal(await bench.agent(() => true).recover(), true);
    assert.equal(bench.running(), "// 1.0.0");
  } finally {
    rmSync(bench.root, { recursive: true, force: true });
  }
});

test("the agent decides with its own switch and its own key, whatever the server asked", async () => {
  const bench = folders();
  try {
    bench.ask("9.0.0");
    assert.equal((await bench.agent(() => true, { enabled: false }).run())?.error, "agent_disabled");
    bench.ask("9.0.0");
    assert.equal((await bench.agent(() => true, { publicKey: "1".repeat(64) }).run())?.error, "bad_signature");
    bench.ask("9.0.0");
    writeFileSync(join(bench.options.spool, "staged", "synwave-server-9.0.0.tgz"), "swapped after the check");
    assert.equal((await bench.agent(() => true).run())?.error, "bad_signature");
    assert.equal(bench.running(), "// 1.0.0");
    bench.ask("9.0.0");
    await bench.agent(() => true).run();
    const manager = new UpdateManager(bench.config, undefined, undefined, QUIET);
    const old = packed("server", "0.0.1");
    const view = manager.upload(old.name, old.archive, old.signature) as { plan: { plan_id: string } };
    confirmed(manager, view.plan.plan_id);
    // The server already runs VERSION in this test, so the agent is the one that knows 9.0.0 is in place.
    assert.equal((await bench.agent(() => true).run())?.error, "downgrade_refused");
    assert.equal(bench.running(), "// 9.0.0");
  } finally {
    rmSync(bench.root, { recursive: true, force: true });
  }
});

const ON = { SYNWAVE_UPDATE_UPLOAD: "1", SYNWAVE_UPDATE_SIMULATE: "1", SYNWAVE_UPDATE_PUBLIC_KEY: KEY };

test("an installation needs two steps of the same person for the same order", async () => {
  await served(ON, async (call, audit) => {
    const plan = (await call("/upload", upload(packed("server", "9.0.0")))).data.plan;
    const first = (await call("/install", json({ plan_id: plan.plan_id, confirm: true }))).data;
    assert.equal(first.stays_muted, true);
    assert.equal(first.report, null);
    const id = first.confirmation.id;
    const other = await call("/install", json({ plan_id: plan.plan_id, confirm: true, confirmation: id }), "service");
    assert.equal(other.error.details.reason, "confirmation_expired");
    assert.equal((await call("/install", json({ plan_id: plan.plan_id, confirm: true, confirmation: "nothing" }))).error.details.reason, "confirmation_expired");
    const done = await call("/install", json({ plan_id: plan.plan_id, confirm: true, confirmation: id }));
    assert.equal(done.data.report.state, "done");
    assert.ok(audit().includes("update.install CONFIRMATION_ASKED"));
  });
});

test("nothing is installed while the transmitter is not known to be muted and disarmed", async () => {
  const bench = build(ON);
  bench.fault("armed");
  const manager = new UpdateManager(bench.system.config.update, undefined, undefined, updateHooks(bench.system));
  const item = packed("server", "9.0.0");
  const view = manager.upload(item.name, item.archive, item.signature) as { quiet: boolean; plan: { plan_id: string } };
  assert.equal(view.quiet, false);
  assert.throws(() => manager.install(view.plan.plan_id, false, { actor: "a" }), (error: any) => error.details.reason === "not_quiet");
  assert.throws(() => new UpdateManager(bench.system.config.update).install("x", false, { actor: "a" }), (error: any) => error.details.reason === "plan_changed");
});

function timed(quiet: () => boolean, env: Record<string, string> = ON, transport?: typeof fetch) {
  let now = Date.parse("2000-01-01T00:00:00Z");
  const notices: string[] = [];
  const manager = new UpdateManager(loadConfig(env).update, transport, () => now, { quiet, notice: (type, payload) => notices.push(`${type} ${payload.reason ?? payload.version}`) });
  const view = () => manager.view() as any;
  const plan = () => {
    const item = packed("server", "9.0.0");
    return (manager.upload(item.name, item.archive, item.signature) as any).plan.plan_id as string;
  };
  const scheduleIn = (ms: number) => {
    const id = plan();
    const at = new Date(now + ms).toISOString();
    const asked = manager.install(id, false, { actor: "a" }, at) as any;
    manager.install(id, false, { actor: "a", confirmation: asked.confirmation.id }, at);
  };
  return { manager, view, plan, scheduleIn, notices, pass: (ms: number) => { now += ms; }, now: () => now };
}

test("a scheduled installation waits for its time and for a quiet transmitter, and can be cancelled", async () => {
  let quiet = true;
  const bench = timed(() => quiet);
  bench.scheduleIn(3_600_000);
  assert.equal(bench.view().scheduled.version, "9.0.0");
  assert.throws(() => bench.plan(), (error: any) => error.details.reason === "scheduled");
  await bench.manager.tick();
  assert.equal(bench.view().report, null);
  quiet = false;
  bench.pass(3_600_000);
  await bench.manager.tick();
  assert.equal(bench.view().report, null);
  quiet = true;
  bench.pass(60_000);
  await bench.manager.tick();
  assert.equal(bench.view().report.state, "done");
  assert.equal(bench.view().scheduled, null);
  assert.deepEqual(bench.notices, ["UPDATE_SCHEDULED_RUN 9.0.0"]);

  const other = timed(() => true);
  other.scheduleIn(1000);
  other.manager.cancel();
  assert.equal(other.view().scheduled, null);
  assert.throws(() => other.manager.cancel(), (error: any) => error.details.reason === "nothing_scheduled");
});

test("a scheduled time missed by more than an hour is dropped, and a time that is past or too far is refused", async () => {
  const bench = timed(() => true);
  bench.scheduleIn(1000);
  bench.pass(2 * 3_600_000);
  await bench.manager.tick();
  assert.equal(bench.view().report, null);
  assert.deepEqual(bench.notices, ["UPDATE_SCHEDULED_DROPPED missed"]);
  const id = bench.plan();
  for (const at of [new Date(bench.now() - 1000).toISOString(), new Date(bench.now() + 40 * 24 * 3_600_000).toISOString(), "tomorrow"]) {
    assert.throws(() => bench.manager.install(id, false, { actor: "a" }, at), (error: any) => error.details.reason === "bad_request");
  }
});

test("the periodic search leaves a newer release waiting for an order and installs nothing", async () => {
  const good = packed("server", "9.0.0");
  const base = "https://github.com/JuanenRac/SYNWAVE-SERVER/releases/download/v9.0.0/";
  let asked = 0;
  const transport = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/releases/latest")) {
      asked += 1;
      return new Response(JSON.stringify({ tag_name: "v9.0.0", assets: ["", ".sha256", ".sig"].map((end) => ({ name: good.name + end, browser_download_url: base + good.name + end })) }));
    }
    return new Response(url.endsWith(".sha256") ? sha256(good.archive) : url.endsWith(".sig") ? good.signature : new Uint8Array(good.archive));
  }) as typeof fetch;
  const env = { ...ON, SYNWAVE_UPDATE_UPLOAD: "0", SYNWAVE_UPDATE_GITHUB: "1", SYNWAVE_UPDATE_CHECK_HOURS: "7" };
  const bench = timed(() => true, env, transport);
  await bench.manager.tick();
  assert.deepEqual([bench.view().plan.version, bench.view().report], ["9.0.0", null]);
  assert.deepEqual(bench.notices, ["UPDATE_AVAILABLE 9.0.0"]);
  await bench.manager.tick();
  assert.equal(asked, 1);
  bench.pass(7 * 3_600_000);
  await bench.manager.tick();
  assert.equal(asked, 2);
  const off = timed(() => true, { ...env, SYNWAVE_UPDATE_CHECK_HOURS: "0" }, transport);
  await off.manager.tick();
  assert.equal(asked, 2);
});

function zip(files: [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), Buffer.from(content));
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + content.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function part(component: Component, version: string, files: [string, string][]) {
  const archive = component === "analyzer" ? zip(files) : tar(files);
  const signature = sign(null, signedText(component, version, sha256(archive)), pair.privateKey).toString("hex");
  return { name: packageName(component, version), archive, signature };
}

const PARTS: [Component, string][] = [
  ["analyzer", "synwave_analyzer/__main__.py"], ["mux", "synwave_stations.py"], ["encoder", "synwave-encoderd"],
  ["tools", "synwave_tools/receiver.py"], ["os", "tools/os_apply.py"], ["agent", "update-agent.mjs"],
];

test("every part of the machine has a package name, its content and its stated version", () => {
  for (const [component, required] of PARTS) {
    const good = part(component, "9.0.0", [[required, "x"], ["VERSION", "9.0.0\n"]]);
    assert.equal(verifyPackage(good.name, good.archive, good.signature, KEY).component, component);
    const empty = part(component, "9.0.0", [["VERSION", "9.0.0\n"]]);
    assert.throws(() => verifyPackage(empty.name, empty.archive, empty.signature, KEY), reason("wrong_content"));
    if (component !== "analyzer") {
      const other = part(component, "9.0.0", [[required, "x"], ["VERSION", "8.0.0\n"]]);
      assert.throws(() => verifyPackage(other.name, other.archive, other.signature, KEY), reason("wrong_content"));
    }
  }
  const outside = part("analyzer", "9.0.0", [["../evil", "x"], ["synwave_analyzer/__main__.py", "x"]]);
  assert.throws(() => verifyPackage(outside.name, outside.archive, outside.signature, KEY), reason("unsafe_path"));
});

test("a part is updated only where the machine has it, its service restarted, and can be taken back", async () => {
  const bench = folders();
  try {
    const item = part("mux", "9.0.0", [["synwave_stations.py", "# 9"], ["synwave-muxd", "new"], ["VERSION", "9.0.0\n"]]);
    const config = { ...bench.config, prefix: bench.options.prefix };
    const manager = new UpdateManager(config, undefined, undefined, QUIET);
    assert.throws(() => manager.upload(item.name, item.archive, item.signature), (error: { details?: { reason?: string } }) => error.details?.reason === "not_installed");
    const dab = join(bench.options.prefix, "dab");
    mkdirSync(dab, { recursive: true });
    writeFileSync(join(dab, "VERSION"), "1.0.0\n");
    writeFileSync(join(dab, "synwave_stations.py"), "# 1");
    const view = manager.upload(item.name, item.archive, item.signature) as { plan: { plan_id: string; installed: string } };
    assert.equal(view.plan.installed, "1.0.0");
    confirmed(manager, view.plan.plan_id);
    assert.equal((await bench.agent(() => true).run())?.state, "done");
    assert.equal(readFileSync(join(dab, "synwave_stations.py"), "utf8"), "# 9");
    assert.deepEqual(bench.calls, ["restart"]);
    const back = new UpdateManager(config, undefined, undefined, QUIET);
    const asked = back.rollback("mux", { actor: "a" }) as { confirmation: { id: string } };
    back.rollback("mux", { actor: "a", confirmation: asked.confirmation.id });
    assert.equal((await bench.agent(() => true).run())?.state, "done");
    assert.equal(readFileSync(join(dab, "synwave_stations.py"), "utf8"), "# 1");
  } finally {
    rmSync(bench.root, { recursive: true, force: true });
  }
});

test("the packages of the system: off by default, administrator only, the list that was seen and two steps", async () => {
  const root = mkdtempSync(join(tmpdir(), "synwave-system-"));
  process.env.SYNWAVE_CONTROL_DIR = join(root, "control");
  process.env.SYNWAVE_CONTROL_STATE_DIR = root;
  try {
    const config: UpdateConfig = { upload: false, github: false, simulate: false, dir: join(root, "spool"), stateDir: root, publicKey: KEY, maxBytes: 1024, checkHours: 0 };
    const refused = (expected: string) => (error: { details?: { reason?: string } }) => error.details?.reason === expected;
    assert.throws(() => new UpdateManager(config, undefined, undefined, QUIET).systemCheck(), refused("disabled"));
    const manager = new UpdateManager({ ...config, system: true }, undefined, undefined, QUIET);
    manager.systemCheck();
    assert.deepEqual(JSON.parse(readFileSync(join(root, "control", "system.json"), "utf8")), { action: "list" });
    assert.throws(() => manager.systemCheck(), refused("busy"));
    rmSync(join(root, "control", "system.json"));
    const report = {
      state: "done", action: "list", finished_at: "2026-01-01T00:00:00Z", packages: [{ name: "openssl", from: "1", to: "2" }],
      digest: "abc", reboot_required: false, blocked: null, error: null, log: [],
    };
    writeFileSync(join(root, "system.json"), JSON.stringify({ ...report, blocked: "new_distribution" }));
    assert.throws(() => manager.systemApply("abc", { actor: "a" }), refused("new_distribution"));
    writeFileSync(join(root, "system.json"), JSON.stringify(report));
    assert.throws(() => manager.systemApply("other", { actor: "a" }), refused("plan_changed"));
    const asked = manager.systemApply("abc", { actor: "a" }) as { confirmation: { id: string } };
    assert.equal(existsSync(join(root, "control", "system.json")), false);
    manager.systemApply("abc", { actor: "a", confirmation: asked.confirmation.id });
    assert.deepEqual(JSON.parse(readFileSync(join(root, "control", "system.json"), "utf8")), { action: "upgrade", digest: "abc" });
  } finally {
    delete process.env.SYNWAVE_CONTROL_DIR;
    delete process.env.SYNWAVE_CONTROL_STATE_DIR;
    rmSync(root, { recursive: true, force: true });
  }
});
