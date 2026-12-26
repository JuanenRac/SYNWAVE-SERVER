// =============================================================================
// SYNWAVE - tests/phone-link.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Phones paired with the screen, against a real server on a local port. The phone and the screen are written in this
// file; the screen only carries the bytes, as the real one does. Not tried with a screen, a radio or a phone.
import assert from "node:assert/strict";
import { createECDH, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { loadBridgeConfig } from "../src/hmi/config.ts";
import { encodeFrame, FrameReader, TYPE, type Frame } from "../src/hmi/frame.ts";
import { channelKeys, mac, open, record, seal, WINDOW_TRIES } from "../src/hmi/phone.ts";
import { LinkService } from "../src/hmi/service.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-phone-"));
after(() => removeFolder(folder));

/** Made up for each run. */
const BRIDGE = randomUUID();
const TOKEN_FILE = join(folder, "hmi.token");
writeFileSync(TOKEN_FILE, BRIDGE + "\n");

async function bench(env: Record<string, string> = {}) {
  const system = keep(new System(loadConfig({})));
  const document = securityDocument();
  document.tokens.push({ actor: "hmi-bridge", role: "operator", token_sha256: createHash("sha256").update(BRIDGE).digest("hex") });
  const api = new Api(system, parseSecurity(document));
  const server = createSynwaveServer(api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = loadBridgeConfig({ SYNWAVE_HMI_USB: "1", SYNWAVE_HMI_PHONE: "1", SYNWAVE_HMI_SERVER: url, SYNWAVE_HMI_TOKEN_FILE: TOKEN_FILE, ...env });
  let now = 0;
  const service = new LinkService({ config, now: () => now });
  service.reset();
  const reader = new FrameReader();
  const got: Frame[] = [];
  let sequence = 0;
  const send = (type: number, payload: unknown = undefined, commandId = 0) =>
    service.receive(encodeFrame({ version: 1, type, sequence: sequence++, commandId, payload: payload === undefined ? "" : JSON.stringify(payload) })!);
  const pump = () => {
    service.tick();
    for (let next = service.take(); next !== null; next = service.take()) got.push(...reader.feed(next));
  };
  const state = () => {
    pump();
    return JSON.parse(got.filter((frame) => frame.type === TYPE.PHONE_STATE).at(-1)!.payload) as any;
  };
  const ask = (what: unknown) => {
    send(TYPE.PHONE_ASK, what);
    return state();
  };
  /** The bytes the screen would write to the phone of a connection, and whether it was told to close it. */
  const towards = (connection: number) => {
    pump();
    const mine = got.filter((frame) => frame.commandId === connection);
    return {
      bytes: Buffer.concat(mine.filter((frame) => frame.type === TYPE.PHONE_DATA).map((frame) => Buffer.from((JSON.parse(frame.payload) as { d: string }).d, "base64"))),
      closed: mine.some((frame) => frame.type === TYPE.PHONE_CLOSE),
    };
  };
  const close = () => {
    service.close();
    server.closeAllConnections();
    server.close();
  };
  const later = (ms: number) => {
    now += ms;
    pump();
  };
  return { system, service, send, pump, state, ask, towards, close, later, got };
}

type Bench = Awaited<ReturnType<typeof bench>>;
let connections = 0;

/** The phone end of the channel, through a screen that cuts the stream in pieces. */
function phone(at: Bench, mode: "pair" | "resume", id: string, psk: Buffer) {
  const number = ++connections;
  const own = createECDH("prime256v1");
  own.generateKeys();
  const epk = own.getPublicKey().toString("base64url");
  const nonce = randomBytes(16);
  let read = 0;
  let sent = 0;
  let received = 0;
  let keys: [Buffer, Buffer];
  const push = (bytes: Buffer) => {
    for (let from = 0; from < bytes.length; from += 700) at.send(TYPE.PHONE_DATA, { d: bytes.subarray(from, from + 700).toString("base64") }, number);
  };
  const next = async () => {
    for (let turn = 0; turn < 300; turn++) {
      const { bytes, closed } = at.towards(number);
      if (bytes.length >= read + 4 && bytes.length >= read + 4 + bytes.readUInt32BE(read)) {
        const one = bytes.subarray(read + 4, read + 4 + bytes.readUInt32BE(read));
        read += 4 + one.length;
        return one;
      }
      if (closed) return null;
      await sleep(10);
    }
    throw new Error("no record arrived");
  };
  const say = (document: unknown) => push(record(seal(keys[0], sent++, Buffer.from(JSON.stringify(document)))));
  const hear = async () => {
    const one = await next();
    return one === null ? null : (JSON.parse(open(keys[1], received++, one)!.toString("utf8")) as any);
  };
  const greet = async () => {
    at.send(TYPE.PHONE_OPEN, {}, number);
    const hello = mac(psk, "hello", mode, id, epk, nonce.toString("base64url"));
    push(record(Buffer.from(JSON.stringify({ v: 1, mode, id, epk, nonce: nonce.toString("base64url"), mac: hello }))));
    const answer = JSON.parse((await next())!.toString("utf8")) as any;
    if (answer.error !== undefined) return answer.error as string;
    assert.equal(answer.mac, mac(psk, "reply", hello, answer.epk, answer.nonce));
    keys = channelKeys(own.computeSecret(Buffer.from(answer.epk, "base64url")), psk, nonce, Buffer.from(answer.nonce, "base64url"));
    return "";
  };
  let asked = 0;
  const call = async (method: string, path: string, token = "", body?: unknown) => {
    const n = ++asked;
    say({ t: "req", n, method, path, authorization: token === "" ? "" : `Bearer ${token}`, body: body === undefined ? "" : JSON.stringify(body) });
    const answer = await hear();
    assert.equal(answer.n, n);
    return answer as { status: number; error?: string; body?: string };
  };
  return { number, greet, say, hear, call, push };
}

/** Opens the window, pairs a phone and answers its identity and key. */
async function pair(at: Bench, name = "Pixel") {
  const window = at.ask({ ask: "open" }).window as { id: string; secret: string };
  const one = phone(at, "pair", window.id, Buffer.from(window.secret, "base64url"));
  assert.equal(await one.greet(), "");
  one.say({ t: "name", name });
  const paired = await one.hear();
  assert.equal(paired.t, "paired");
  return { ...one, device: paired.device as string, key: Buffer.from(paired.key, "base64url"), window };
}

test("off as shipped: no window, no connection and nothing said", async () => {
  const at = await bench({ SYNWAVE_HMI_PHONE: "0" });
  at.send(TYPE.HELLO);
  at.pump();
  assert.equal(JSON.parse(at.got.find((frame) => frame.type === TYPE.HELLO_ACK)!.payload).phone, undefined);
  const state = at.ask({ ask: "open" });
  assert.equal(state.on, false);
  assert.equal(state.window, null);
  at.send(TYPE.PHONE_OPEN, {}, 9000);
  assert.equal(at.towards(9000).closed, true);
  at.close();
});

test("a phone pairs with the code of the window, comes back with its key and is revoked", async () => {
  const file = join(folder, "phones-a.json");
  const at = await bench({ SYNWAVE_HMI_PHONE_FILE: file });
  at.send(TYPE.HELLO);
  at.pump();
  assert.equal(JSON.parse(at.got.find((frame) => frame.type === TYPE.HELLO_ACK)!.payload).phone, 1);
  const first = await pair(at);
  // the window served one phone and closed
  let state = at.state();
  assert.equal(state.window, null);
  assert.deepEqual(state.phones.map((one: any) => [one.name, one.connected]), [["Pixel", true]]);
  assert.ok(!JSON.stringify(state).includes(first.key.toString("base64url")));
  assert.equal(await phone(at, "pair", first.window.id, Buffer.from(first.window.secret, "base64url")).greet(), "refused");
  at.send(TYPE.PHONE_CLOSE, {}, first.number);
  assert.equal(at.state().phones[0].connected, false);

  // kept across a restart of the program, with the key only in its file
  const again = await bench({ SYNWAVE_HMI_PHONE_FILE: file });
  const back = phone(again, "resume", first.device, first.key);
  assert.equal(await back.greet(), "");
  back.say({ t: "hello" });
  assert.deepEqual(await back.hear(), { t: "ready", control: true });
  assert.equal(await phone(again, "resume", first.device, randomBytes(32)).greet(), "refused");

  state = again.ask({ ask: "revoke", id: first.device });
  assert.deepEqual(state.phones, []);
  assert.equal(again.towards(back.number).closed, true);
  assert.equal(await phone(again, "resume", first.device, first.key).greet(), "refused");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { phones: [] });
  at.close();
  again.close();
});

test("a wrong code is refused, the window closes after a few and when its time ends", async () => {
  const at = await bench();
  const window = at.ask({ ask: "open", seconds: 30 }).window as { id: string; secret: string; left_s: number };
  assert.equal(window.left_s, 30);
  for (let turn = 0; turn < WINDOW_TRIES; turn++) assert.equal(await phone(at, "pair", window.id, randomBytes(16)).greet(), "refused");
  assert.equal(await phone(at, "pair", window.id, Buffer.from(window.secret, "base64url")).greet(), "refused");
  const second = at.ask({ ask: "open", seconds: 30 }).window as { id: string; secret: string };
  at.later(31_000);
  assert.equal(at.state().window, null);
  assert.equal(await phone(at, "pair", second.id, Buffer.from(second.secret, "base64url")).greet(), "refused");
  at.close();
});

test("the server decides what the person of a paired phone may do", async () => {
  const at = await bench();
  const one = await pair(at);
  assert.equal((await one.call("GET", "/api/v1/system")).status, 401);
  const read = await one.call("GET", "/api/v1/system", TOKENS.viewer);
  assert.equal(read.status, 200);
  assert.equal(JSON.parse(read.body!).status, "ok");
  const order = { command_id: randomUUID(), actor: "viewer-1", target: "rf", action: "rf.inhibit", timestamp_utc: new Date().toISOString() };
  assert.equal((await one.call("POST", "/api/v1/rf/inhibit", TOKENS.viewer, order)).status, 403);
  assert.equal((await one.call("GET", "/elsewhere", TOKENS.viewer)).error, "path_not_allowed");
  assert.equal((await one.call("GET", "/api/levels/stream", TOKENS.viewer)).error, "path_not_allowed");
  assert.equal((await one.call("DELETE", "/api/v1/system", TOKENS.viewer)).error, "bad_request");
  at.close();
});

test("with control off a phone reads and switches the RF off, and nothing else", async () => {
  const at = await bench({ SYNWAVE_HMI_PHONE_CONTROL: "0" });
  const one = await pair(at);
  assert.equal((await one.call("GET", "/api/v1/system", TOKENS.operator)).status, 200);
  assert.equal((await one.call("POST", "/api/v1/rf/arm", TOKENS.operator, {})).error, "view_only");
  const order = { command_id: randomUUID(), actor: "operator-1", target: "rf", action: "rf.inhibit", timestamp_utc: new Date().toISOString() };
  assert.equal((await one.call("POST", "/api/v1/rf/inhibit", TOKENS.operator, order)).status < 300, true);
  at.close();
});

test("changed, repeated or oversized bytes end the connection", async () => {
  const at = await bench();
  const one = await pair(at);
  const again = phone(at, "resume", one.device, one.key);
  assert.equal(await again.greet(), "");
  again.push(record(randomBytes(64)));
  assert.equal(at.towards(again.number).closed, true);
  const third = phone(at, "resume", one.device, one.key);
  assert.equal(await third.greet(), "");
  third.push(Buffer.from([0x7f, 0xff, 0xff, 0xff]));
  assert.equal(at.towards(third.number).closed, true);
  // a connection that never finishes its greeting is ended
  at.send(TYPE.PHONE_OPEN, {}, 7001);
  at.later(11_000);
  assert.equal(at.towards(7001).closed, true);
  at.close();
});

test("the fixed values of the contract", () => {
  const v = JSON.parse(readFileSync(new URL("fixtures/phone_link_vectors.json", import.meta.url), "utf8"));
  const raw = (text: string) => Buffer.from(text, "base64url");
  const phoneEnd = createECDH("prime256v1");
  phoneEnd.setPrivateKey(raw(v.phone_private));
  const shared = phoneEnd.computeSecret(raw(v.server_public));
  assert.equal(shared.toString("base64url"), v.shared_secret);
  const hello = mac(raw(v.psk), "hello", v.mode, v.id, v.phone_public, v.phone_nonce);
  assert.equal(hello, v.hello_mac);
  assert.equal(mac(raw(v.psk), "reply", hello, v.server_public, v.server_nonce), v.reply_mac);
  const keys = channelKeys(shared, raw(v.psk), raw(v.phone_nonce), raw(v.server_nonce));
  assert.deepEqual(keys.map((key) => key.toString("base64url")), [v.key_phone_to_computer, v.key_computer_to_phone]);
  for (const one of v.records) {
    const key = keys[one.direction === "phone_to_computer" ? 0 : 1];
    assert.equal(seal(key, one.counter, Buffer.from(one.clear)).toString("base64url"), one.sealed);
    assert.equal(open(key, one.counter, raw(one.sealed))!.toString("utf8"), one.clear);
    assert.equal(open(key, one.counter + 1, raw(one.sealed)), null);
  }
});
