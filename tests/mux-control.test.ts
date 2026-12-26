// =============================================================================
// SYNWAVE - tests/mux-control.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The remote control of the multiplexer: off as shipped, only for who may
// configure, only known commands and never a second one inside a word. The
// multiplexer here is a pretend one that answers like docs/RUNNING.md says.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { commandLine } from "../src/muxControl.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { keep, securityDocument, TOKENS } from "./helpers.ts";

const open: (Server | { close: () => void })[] = [];
after(() => open.forEach((item) => item.close()));

const SHOW = { ok: true, ensemble: { id: 20479, label: "SYNWAVE Lab", mode: 1 }, subchannels: [{ id: 1, bitrate_kbps: 64, level: 3 }], services: [{ sid: 16385, label: "Radio One" }] };
const STATUS = { frames: 10, reconfiguring: false, reconfigurations: 2, multiplex_updates: 3, multiplex_refused: "" };

async function multiplexer(token = "") {
  const lines: string[] = [];
  const server = createServer((socket) => {
    let trusted = token === "";
    let text = "";
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.on("data", (piece: string) => {
      text += piece;
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
        const line = text.slice(0, at);
        text = text.slice(at + 1);
        let answer: unknown = { ok: true };
        if (!trusted) {
          trusted = line === `auth ${token}`;
          if (!trusted) answer = { ok: false, error: "not authorised" };
        } else {
          lines.push(line);
          if (line === "show") answer = SHOW;
          else if (line === "status") answer = STATUS;
          else if (line === "reconfigure") answer = { ok: true, updated: true, reconfiguring: true };
          else if (line.startsWith("input 9 ")) answer = { ok: false, error: "there is no sub-channel 9" };
        }
        socket.write(`${JSON.stringify(answer)}\n`);
        if (!trusted) socket.end();
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(server);
  return { lines, address: `127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function serve(env: Record<string, string>) {
  const system = keep(new System(loadConfig(env)));
  const server = createSynwaveServer(new Api(system, parseSecurity(securityDocument())));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/multiplex/control`;
  const call = async (token: string, body?: unknown, query = "") => {
    const response = await fetch(base + query, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token === "" ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  return { system, call };
}

const reason = (answer: { body: any }) => answer.body.error.details.reason;

test("as shipped there is no control, and an order is refused", async () => {
  const mux = await multiplexer();
  const bench = await serve({ SYNWAVE_MUX_CONTROL_ADDRESS: mux.address });
  const view = (await bench.call(TOKENS.engineer)).body.data;
  assert.deepEqual([view.enabled, view.link], [false, "off"]);
  const answer = await bench.call(TOKENS.engineer, { order: "reload", confirm: true });
  assert.deepEqual([answer.status, reason(answer)], [409, "feature_off"]);
  assert.deepEqual(mux.lines, []);
});

test("only who may configure or administer reaches it", async () => {
  const bench = await serve({});
  assert.equal((await bench.call("")).status, 401);
  assert.equal((await bench.call(TOKENS.viewer)).status, 403);
  assert.equal((await bench.call(TOKENS.operator, { order: "reload", confirm: true })).status, 403);
  assert.equal((await bench.call(TOKENS.administrator)).status, 200);
});

test("with a token it shows the multiplex and takes confirmed orders, which are audited", async () => {
  const mux = await multiplexer("secret-token");
  const file = join(mkdtempSync(join(tmpdir(), "mux-")), "token");
  writeFileSync(file, "secret-token\n");
  const bench = await serve({ SYNWAVE_MUX_CONTROL: "1", SYNWAVE_MUX_CONTROL_ADDRESS_2: mux.address, SYNWAVE_MUX_CONTROL_TOKEN_FILE_2: file });
  const view = (await bench.call(TOKENS.engineer, undefined, "?channel=2")).body.data;
  assert.deepEqual([view.link, view.ensemble, view.reconfigurations, view.multiplex_refused], ["ok", { label: "SYNWAVE Lab", mode: 1 }, 2, null]);
  assert.deepEqual(view.services, [{ sid: 16385, label: "Radio One" }]);
  assert.deepEqual(view.channels.map((item: any) => item.configured), [false, true, false, false]);
  assert.equal(reason(await bench.call(TOKENS.engineer, { order: "reconfigure", channel: 2 })), "confirmation_required");
  const done = await bench.call(TOKENS.engineer, { order: "reconfigure", channel: 2, confirm: true });
  assert.deepEqual([done.status, done.body.data.reconfiguring], [200, true]);
  const refused = await bench.call(TOKENS.engineer, { order: "input", subchannel: 9, on: false, channel: 2, confirm: true });
  assert.deepEqual([refused.status, reason(refused), refused.body.error.details.detail], [409, "multiplexer_refused", "there is no sub-channel 9"]);
  assert.equal(reason(await bench.call(TOKENS.engineer, { order: "reload", confirm: true })), "not_set_up");
  assert.deepEqual(mux.lines, ["show", "status", "reconfigure", "input 9 off"]);
  const audited = bench.system.audit.filter((entry) => entry.action.startsWith("multiplex.control.")).map((entry) => `${entry.action} ${entry.outcome}`);
  assert.ok(audited.includes("multiplex.control.reconfigure ACCEPTED") && audited.includes("multiplex.control.input multiplexer_refused"), audited.join());
});

test("a wrong token or a multiplexer that is not there are told apart", async () => {
  const mux = await multiplexer("secret-token");
  const file = join(mkdtempSync(join(tmpdir(), "mux-")), "token");
  writeFileSync(file, "another-token");
  const wrong = await serve({ SYNWAVE_MUX_CONTROL: "1", SYNWAVE_MUX_CONTROL_ADDRESS: mux.address, SYNWAVE_MUX_CONTROL_TOKEN_FILE: file });
  assert.equal((await wrong.call(TOKENS.engineer)).body.data.link, "not_authorised");
  assert.equal(reason(await wrong.call(TOKENS.engineer, { order: "reload", confirm: true })), "not_authorised");
  const nobody = await serve({ SYNWAVE_MUX_CONTROL: "1", SYNWAVE_MUX_CONTROL_ADDRESS: "127.0.0.1:1" });
  assert.equal((await nobody.call(TOKENS.engineer)).body.data.link, "unreachable");
  assert.equal(reason(await nobody.call(TOKENS.engineer, { order: "reload", confirm: true })), "not_answering");
});

test("the lines sent are the commands of the multiplexer and no word can add one", () => {
  assert.equal(commandLine({ order: "label", label: "Radio Uno" }), 'label ensemble "Radio Uno"');
  assert.equal(commandLine({ order: "label", sid: "4001", label: "Uno", short_label: "U" }), 'label 4001 "Uno" "U"');
  assert.equal(commandLine({ order: "programme_type", sid: "4001", code: null }), "pty 4001 off");
  assert.equal(commandLine({ order: "announcement", cluster: 1, on: true, types: ["traffic", "news"], subchannel: 1 }), "announce 1 traffic,news 1");
  assert.equal(commandLine({ order: "announcement", cluster: 1, on: false }), "announce 1 off");
  assert.equal(commandLine({ order: "destination", destination: 2, on: true }), "destination 2 on");
  for (const body of [
    { order: "label", label: "a\nreload" }, { order: "label", label: 'a" "b' }, { order: "label", label: "" }, { order: "label", label: "x".repeat(17) },
    { order: "label", sid: "4001 4", label: "a" }, { order: "announcement", cluster: 1, on: true, types: ["alarm 1\nreload"], subchannel: 1 },
    { order: "announcement", cluster: 0, on: false }, { order: "input", subchannel: 64, on: true }, { order: "input", subchannel: 1, on: "off" },
    { order: "reload", extra: 1 }, { order: "shutdown" }, {},
  ]) assert.throws(() => commandLine(body), JSON.stringify(body));
});

test("an address of another computer stops the start", () => {
  for (const given of ["192.0.2.1:9400", "example.org:9400", "127.0.0.1:0", "127.0.0.1", "127.0.0.1:99999"]) {
    assert.throws(() => loadConfig({ SYNWAVE_MUX_CONTROL_ADDRESS: given }), /SYNWAVE_MUX_CONTROL_ADDRESS/, given);
  }
});
