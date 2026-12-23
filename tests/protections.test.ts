// =============================================================================
// SYNWAVE - tests/protections.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Limits of sign ins and sessions, open status channels and the headers of the answers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { WebSocket } from "ws";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { ApiError } from "../src/errors.ts";
import { base32, code, STEP_MS } from "../src/totp.ts";
import { build, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "synwave-guard-"));
  folders.push(path);
  return path;
};
after(() => folders.forEach((path) => rmSync(path, { recursive: true, force: true })));

/** Made up for each run: no password is written anywhere. */
const PASSWORD = randomUUID();
const ADDRESS = "192.0.2.1";

const refused = (reason: string) => (thrown: unknown) => thrown instanceof ApiError && thrown.details?.reason === reason;

async function withUsers(env: Record<string, string> = {}, names = ["ana"]) {
  const bench = build({ SYNWAVE_DATA_DIR: folder(), ...env });
  const accounts = bench.api.accounts;
  for (const name of names) await accounts.create(name, "operator", PASSWORD);
  const login = async (name: string, password: string = PASSWORD, address = ADDRESS) => (await accounts.login(address, name, password, undefined)).token;
  return { bench, accounts, login };
}

test("the switches are on by default and only take 0 or 1", () => {
  const config = loadConfig({});
  assert.equal(config.securityHeaders, true);
  assert.equal(config.eventsRecheck, true);
  assert.equal(config.sessionsPerAccount, 16);
  assert.equal(config.loginFailuresPerAddress, 30);
  assert.equal(config.wsMaxClients, 64);
  assert.equal(loadConfig({ SYNWAVE_SECURITY_HEADERS: "0" }).securityHeaders, false);
  assert.equal(loadConfig({ SYNWAVE_EVENTS_RECHECK: "0" }).eventsRecheck, false);
  assert.throws(() => loadConfig({ SYNWAVE_SECURITY_HEADERS: "off" }));
  assert.throws(() => loadConfig({ SYNWAVE_SESSIONS_PER_ACCOUNT: "-1" }));
});

test("one address trying name after name is held back, and the others are not", async () => {
  const { login } = await withUsers({ SYNWAVE_LOGIN_FAILURES_PER_ADDRESS: "3" });
  for (const name of ["one", "two", "three"]) await assert.rejects(login(name), refused("bad_credentials"));
  await assert.rejects(login("four"), refused("too_many_attempts"));
  await assert.rejects(login("ana"), refused("too_many_attempts"));
  assert.ok(await login("ana", PASSWORD, "192.0.2.2"));
});

test("good sign ins do not use up the limit of the address, and 0 switches it off", async () => {
  const limited = await withUsers({ SYNWAVE_LOGIN_FAILURES_PER_ADDRESS: "2" });
  for (let turn = 0; turn < 4; turn += 1) assert.ok(await limited.login("ana"));
  const open = await withUsers({ SYNWAVE_LOGIN_FAILURES_PER_ADDRESS: "0" });
  for (let turn = 0; turn < 35; turn += 1) await assert.rejects(open.login(`name${turn}`), refused("bad_credentials"));
  assert.ok(await open.login("ana"));
});

test("a full list of failures does not hold back a name that is already counted", async () => {
  const { accounts, login } = await withUsers();
  await assert.rejects(login("ana", "not the password"), refused("bad_credentials"));
  const failures = (accounts as unknown as { failures: Map<string, { count: number; since: number }> }).failures;
  for (let index = 0; failures.size < 1000; index += 1) failures.set(`filler ${index}`, { count: 1, since: 0 });
  assert.ok(await login("ana"));
});

test("an account that signs in over and over ends its own sessions, not those of others", async () => {
  const { accounts, login } = await withUsers({ SYNWAVE_SESSIONS_PER_ACCOUNT: "2" }, ["ana", "bea"]);
  const other = await login("bea");
  const first = await login("ana");
  const second = await login("ana");
  const third = await login("ana");
  assert.equal(accounts.session(first), null);
  assert.ok(accounts.session(second));
  assert.ok(accounts.session(third));
  assert.ok(accounts.session(other));
});

test("confirming the one-time codes cannot be guessed without limit", async () => {
  const { bench, accounts, login } = await withUsers({ SYNWAVE_AUTH_FAILURES_PER_MINUTE: "3" });
  const token = await login("ana");
  const { secret } = await accounts.startTwoFactor("ana", PASSWORD);
  assert.equal(secret, base32((accounts as unknown as { pending: Map<string, Buffer> }).pending.get("ana") as Buffer));
  const good = code((accounts as unknown as { pending: Map<string, Buffer> }).pending.get("ana") as Buffer, Math.floor(bench.clock.wall().getTime() / STEP_MS));
  for (let turn = 0; turn < 3; turn += 1) assert.throws(() => accounts.confirmTwoFactor("ana", "x", token), refused("bad_code"));
  assert.throws(() => accounts.confirmTwoFactor("ana", good, token), refused("too_many_attempts"));
  bench.advance(60_000);
  const later = code((accounts as unknown as { pending: Map<string, Buffer> }).pending.get("ana") as Buffer, Math.floor(bench.clock.wall().getTime() / STEP_MS));
  assert.equal(accounts.confirmTwoFactor("ana", later, token).length, 10);
});

async function listening(server: Server, run: (port: number) => Promise<void>): Promise<void> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** An authenticated status channel: what arrives after the snapshot, and how it closed. */
async function channel(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const seen: { type: string; event?: { event_type: string } }[] = [];
  let ready: () => void = () => undefined;
  const snapshot = new Promise<void>((done) => { ready = done; });
  const closed = new Promise<number>((done) => socket.once("close", done));
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString()) as { type: string };
    seen.push(message);
    if (message.type === "snapshot") ready();
  });
  await new Promise<void>((done) => socket.once("open", () => done()));
  socket.send(JSON.stringify({ type: "auth", token }));
  await snapshot;
  return { socket, closed, events: () => seen.filter((message) => message.type === "event").map((message) => message.event?.event_type) };
}

for (const how of ["signed out", "removed", "given another password", "expired"]) {
  test(`an open channel gets no event after the account is ${how}`, async () => {
    const { bench, accounts, login } = await withUsers({ SYNWAVE_SESSION_TTL_MS: "60000" });
    const token = await login("ana");
    await listening(createSynwaveServer(bench.api), async (port) => {
      const open = await channel(port, token);
      bench.system.emit("BEFORE", "INFO");
      if (how === "signed out") accounts.logout(token);
      else if (how === "removed") accounts.remove("root", "ana");
      else if (how === "given another password") await accounts.change("root", "ana", { password: `${PASSWORD}2` });
      else {
        // No reading in between: the event alone has to notice it.
        const clock = bench.system.clock as { mono: () => number };
        const now = clock.mono();
        clock.mono = () => now + 60_000;
      }
      bench.system.emit("AFTER", "INFO");
      assert.equal(await open.closed, 1008);
      assert.deepEqual(open.events(), ["BEFORE"]);
    });
  });
}

test("with the recheck switched off events still arrive until the next reading", async () => {
  const { bench, accounts, login } = await withUsers({ SYNWAVE_EVENTS_RECHECK: "0" });
  const token = await login("ana");
  await listening(createSynwaveServer(bench.api), async (port) => {
    const open = await channel(port, token);
    accounts.logout(token);
    bench.system.emit("AFTER", "INFO");
    bench.advance(1000);
    assert.equal(await open.closed, 1008);
    assert.ok(open.events().includes("AFTER"));
  });
});

test("closed channels of a session do not hold back the address", async () => {
  const { bench, accounts, login } = await withUsers({ SYNWAVE_AUTH_FAILURES_PER_MINUTE: "2" });
  const token = await login("ana");
  await listening(createSynwaveServer(bench.api), async (port) => {
    const open = [await channel(port, token), await channel(port, token), await channel(port, token)];
    accounts.logout(token);
    bench.advance(1000);
    await Promise.all(open.map((one) => one.closed));
    const answer = await fetch(`http://127.0.0.1:${port}/api/v1/system`, { headers: { authorization: `Bearer ${TOKENS.viewer}` } });
    assert.equal(answer.status, 200);
  });
});

test("only so many status channels are open at once", async () => {
  await listening(createSynwaveServer(build({ SYNWAVE_WS_MAX_CLIENTS: "1" }).api), async (port) => {
    const first = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((done) => first.once("open", () => done()));
    const second = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await assert.rejects(new Promise((done, fail) => {
      second.once("open", done);
      second.once("error", fail);
    }));
    first.terminate();
  });
});

test("every answer carries the security headers unless they are switched off", async () => {
  for (const [env, expected] of [[{}, "nosniff"], [{ SYNWAVE_SECURITY_HEADERS: "0" }, null]] as const) {
    await listening(createSynwaveServer(build(env).api), async (port) => {
      for (const path of ["/api/health", "/api/info", "/api/v1/system", "/api/admin/users", "/nothing"]) {
        const answer = await fetch(`http://127.0.0.1:${port}${path}`);
        await answer.arrayBuffer();
        assert.equal(answer.headers.get("x-content-type-options"), expected, path);
        assert.equal(answer.headers.get("x-frame-options"), expected === null ? null : "DENY", path);
        if (expected !== null) assert.equal(answer.headers.get("cache-control"), "no-store", path);
      }
    });
  }
});
