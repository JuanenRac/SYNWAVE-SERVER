// =============================================================================
// SYNWAVE - tests/panel-pin.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Signing in on the screen of the equipment with a PIN: the server checks it and limits what the session may do.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { permissionsOf, parseSecurity } from "../src/security.ts";
import { base32, code, STEP_MS } from "../src/totp.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folders: string[] = [];
after(() => folders.forEach((path) => removeFolder(path)));

/** Made up for each run: no password or PIN is written anywhere. */
const PASSWORD = randomUUID();
const PIN = String(randomInt(100_000, 1_000_000));
const WRONG = PIN === "111111" ? "222222" : "111111";

async function serve(env: Record<string, string> = {}) {
  const data = mkdtempSync(join(tmpdir(), "synwave-pin-"));
  folders.push(data);
  const bench = build({ SYNWAVE_DATA_DIR: data, ...env });
  if (env.PANEL_TOKEN === "1") bench.api.security.users.find((item) => item.actor === "operator-1")!.panel = true;
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const user = async (name: string, role: string, pin: string | null = PIN) => {
    await call("/api/admin/users", TOKENS.administrator, { name, role, password: PASSWORD });
    const session = (await call("/api/auth/login", "none", { user: name, password: PASSWORD })).body.data.token as string;
    return { session, pin: pin === null ? null : await call("/api/auth/pin", session, { password: PASSWORD, pin }) };
  };
  const signIn = (name: string, pin: string, token: string = TOKENS.viewer) => call("/api/auth/pin-login", token, { user: name, pin });
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { ...bench, call, user, signIn, close, advance: bench.advance };
}

test("the PIN is off unless switched on", async () => {
  const server = await serve();
  try {
    const made = await server.user("ana", "operator");
    assert.equal(made.pin?.status, 409);
    assert.equal((await server.signIn("ana", PIN)).status, 409);
  } finally {
    server.close();
  }
});

test("a PIN session does less than the user and ends by itself", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    assert.equal((await server.user("boss", "administrator")).pin?.status, 200);
    // a session of a person is not the token of the screen
    const password = (await server.call("/api/auth/login", "none", { user: "boss", password: PASSWORD })).body.data.token;
    assert.equal((await server.signIn("boss", PIN, password)).status, 403);
    assert.equal((await server.signIn("boss", PIN, "none")).status, 401);
    const answer = await server.signIn("boss", PIN);
    assert.equal(answer.status, 200);
    const token = answer.body.data.token as string;
    const me = (await server.call("/api/v1/me", token)).body.data;
    assert.equal(me.actor, "boss");
    assert.deepEqual(me.permissions, ["read", "acknowledge", "inhibit", "clear_fault", "programme"]);
    // administration does not know this session
    assert.equal((await server.call("/api/admin/users", token)).status, 401);
    assert.equal((await server.call("/api/auth/pin", token, { password: PASSWORD, pin: PIN })).status, 401);
    server.advance(300_000);
    assert.equal((await server.call("/api/v1/me", token)).status, 401);
    const again = (await server.signIn("boss", PIN)).body.data.token as string;
    assert.equal((await server.call("/api/auth/logout", again, {})).status, 200);
    assert.equal((await server.call("/api/v1/me", again)).status, 401);
  } finally {
    server.close();
  }
});

test("a PIN session never arms, and writes only what the role may", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    await server.user("ana", "operator");
    const token = (await server.signIn("ana", PIN)).body.data.token as string;
    const me = (await server.call("/api/v1/me", token)).body.data;
    assert.ok(!me.permissions.includes("arm") && !me.permissions.includes("transmit") && me.permissions.includes("programme"));
    const arm = {
      command_id: randomUUID(), actor: "ana", target: "transmitter", action: "transmitter.arm",
      timestamp_utc: "2000-01-01T00:00:00Z", parameters: { confirm: true },
    };
    assert.equal((await server.call("/api/v1/transmitter/arm-request", token, arm)).status, 403);
  } finally {
    server.close();
  }
});

test("a PIN session has no configure: it writes equipment settings and nothing else that needs it", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    await server.user("eng", "engineer");
    const token = (await server.signIn("eng", PIN)).body.data.token as string;
    const me = (await server.call("/api/v1/me", token)).body.data;
    assert.ok(!me.permissions.includes("configure"));
    assert.equal(me.equipment_settings, true);
    const order = (target: string, action: string, parameters: object) => ({
      command_id: randomUUID(), actor: "eng", target, action, timestamp_utc: "2000-01-01T00:00:00Z", parameters,
    });
    for (const [path, action] of [
      ["/api/v1/dab/multiplex", "multiplex.apply"], ["/api/v1/dab/multiplex/revert", "multiplex.revert"],
      ["/api/v1/programs", "programs.replace"], ["/api/v1/streams", "streams.replace"], ["/api/v1/rds/settings", "rds.settings"],
      ["/api/v1/programme/timetable", "programme.timetable"], ["/api/v1/config-transactions", "config.create"],
    ] as const) {
      const answer = await server.call(path, token, order("x", action, { confirm: true }));
      assert.equal(answer.status, 403, path);
    }
    assert.ok(server.system.audit.some((entry) => entry.action === "multiplex.apply" && entry.outcome === "PERMISSION_DENIED"));
    const generation = (await server.call("/api/v1/settings", token)).body.data.generation as number;
    const write = await server.call("/api/v1/settings", token,
      order("settings", "settings.write", { base_generation: generation, changes: { "fm.1.limiter": true }, confirm: true }));
    assert.equal(write.status, 200, JSON.stringify(write.body.error));
    assert.equal((await server.call("/api/v1/settings", token)).body.data.values["fm.1.limiter"], true);
    const back = await server.call("/api/v1/settings/rollback", token,
      order("settings", "settings.rollback", { base_generation: generation + 1, confirm: true }));
    assert.equal(back.status, 200, JSON.stringify(back.body.error));
    // an operator had no configure and gets none here
    await server.user("ana", "operator");
    const operator = (await server.signIn("ana", PIN)).body.data.token as string;
    assert.equal((await server.call("/api/v1/me", operator)).body.data.equipment_settings, undefined);
    const refused = await server.call("/api/v1/settings", operator,
      { ...order("settings", "settings.write", { base_generation: generation + 2, changes: { "fm.1.limiter": true } }), actor: "ana" });
    assert.equal(refused.status, 403);
  } finally {
    server.close();
  }
});

test("wrong PINs wait, and too many in a row take the PIN away", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    await server.user("ana", "operator");
    for (let i = 0; i < 5; i += 1) assert.equal((await server.signIn("ana", WRONG)).status, 401);
    assert.equal((await server.signIn("ana", PIN)).status, 429);
    server.advance(60_000);
    for (let i = 0; i < 5; i += 1) assert.equal((await server.signIn("ana", WRONG)).status, 401);
    server.advance(60_000);
    assert.equal((await server.signIn("ana", PIN)).status, 401);
    assert.equal((await server.signIn("nobody", PIN)).status, 401);
    assert.ok(server.system.audit.some((entry) => entry.action === "auth.pin_login" && entry.outcome === "bad_credentials"));
  } finally {
    server.close();
  }
});

test("a new password from an administrator takes the PIN away", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    await server.user("ana", "operator");
    assert.equal((await server.call("/api/admin/users/ana", TOKENS.administrator, { password: randomUUID() })).status, 200);
    assert.equal((await server.signIn("ana", PIN)).status, 401);
  } finally {
    server.close();
  }
});

test("a PIN of the wrong shape is refused", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    assert.equal((await server.user("ana", "operator", "1234")).pin?.status, 400);
  } finally {
    server.close();
  }
});

test("the screen learns how PINs work here and whether the unit was ever set up", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1", SYNWAVE_PANEL_SESSION_S: "1800" });
  try {
    const fresh = await server.call("/api/auth/panel", TOKENS.viewer);
    assert.deepEqual(fresh.body.data, { pin: true, arm: false, idle_s: 1800, commissioned: false });
    await server.user("ana", "operator");
    assert.equal((await server.call("/api/auth/panel", TOKENS.viewer)).body.data.commissioned, true);
    assert.equal((await server.call("/api/auth/panel", "none")).status, 401);
  } finally {
    server.close();
  }
});

test("the session ends after a time with nobody there, not while somebody is", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1", SYNWAVE_PANEL_SESSION_S: "60" });
  try {
    await server.user("ana", "operator");
    const token = (await server.signIn("ana", PIN)).body.data.token as string;
    server.advance(40_000);
    // the screen reading by itself is not a person
    assert.equal((await server.call("/api/v1/me", token)).status, 200);
    assert.equal((await server.call("/api/auth/pin-touch", token, {})).status, 200);
    server.advance(40_000);
    assert.equal((await server.call("/api/v1/me", token)).status, 200);
    server.advance(20_000);
    assert.equal((await server.call("/api/v1/me", token)).status, 401);
    assert.equal((await server.call("/api/auth/pin-touch", token, {})).status, 401);
    assert.equal((await server.call("/api/auth/pin-touch", TOKENS.viewer, {})).status, 403);
  } finally {
    server.close();
  }
});

test("arming from the screen is a switch of its own", async () => {
  const off = await serve({ SYNWAVE_PANEL_PIN: "1" });
  const on = await serve({ SYNWAVE_PANEL_PIN: "1", SYNWAVE_PANEL_ARM: "1" });
  try {
    for (const [server, expected] of [[off, false], [on, true]] as const) {
      await server.user("ana", "operator");
      const token = (await server.signIn("ana", PIN)).body.data.token as string;
      const permissions = (await server.call("/api/v1/me", token)).body.data.permissions as string[];
      assert.equal(permissions.includes("arm") && permissions.includes("transmit"), expected);
      assert.equal((await server.call("/api/auth/panel", token)).body.data.arm, expected);
    }
  } finally {
    off.close();
    on.close();
  }
});

test("with PINs on, the token marked as the screen only reads and mutes", async () => {
  const on = await serve({ SYNWAVE_PANEL_PIN: "1", PANEL_TOKEN: "1" });
  const off = await serve({ PANEL_TOKEN: "1" });
  try {
    assert.deepEqual((await on.call("/api/v1/me", TOKENS.operator)).body.data.permissions, ["read", "inhibit"]);
    assert.ok((await off.call("/api/v1/me", TOKENS.operator)).body.data.permissions.includes("programme"));
    const security = parseSecurity({ tokens: [{ actor: "screen", role: "engineer", token_sha256: "0".repeat(64), panel: true }] });
    assert.deepEqual(permissionsOf(security, { actor: "screen", role: "engineer", panel: true }).configure, []);
    assert.throws(() => parseSecurity({ tokens: [{ actor: "a", role: "viewer", token_sha256: "0".repeat(64), panel: "yes" }] }), /panel/);
  } finally {
    on.close();
    off.close();
  }
});

test("a user with two-factor sets a PIN with the code and signs in on the screen with the PIN", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  try {
    const { session } = await server.user("ana", "operator", null);
    const started = (await server.call("/api/auth/two-factor/start", session, { password: PASSWORD })).body.data;
    const names = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = [...(started.secret as string)].map((letter) => names.indexOf(letter).toString(2).padStart(5, "0")).join("");
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
    assert.equal(base32(secret), started.secret);
    const now = () => code(secret, Math.floor(server.clock.wall().getTime() / STEP_MS));
    assert.equal((await server.call("/api/auth/two-factor/confirm", session, { code: now() })).status, 200);
    server.advance(STEP_MS);
    const again = (await server.call("/api/auth/login", "none", { user: "ana", password: PASSWORD, code: now() })).body.data.token;
    assert.equal((await server.call("/api/auth/pin", again, { password: PASSWORD, pin: PIN })).status, 200);
    assert.equal((await server.signIn("ana", PIN)).status, 200);
  } finally {
    server.close();
  }
});

test("with PINs off, the screen on this computer programmes and configures with nobody signed in", async () => {
  const off = await serve({ PANEL_TOKEN: "1" });
  try {
    const held = (await off.call("/api/v1/me", TOKENS.operator)).body.data.permissions as string[];
    for (const action of ["programme", "configure", "clear_fault"]) assert.ok(held.includes(action), action);
    for (const action of ["administer", "level_ceiling", "factory"]) assert.ok(!held.includes(action), action);
    // a token that is not marked keeps what its role says
    assert.ok(!(await off.call("/api/v1/me", TOKENS.viewer)).body.data.permissions.includes("configure"));
    // neither does the marked one from another computer
    assert.equal(off.api.authenticate("192.0.2.9", `Bearer ${TOKENS.operator}`).local, undefined);
    assert.equal(off.api.authenticate("127.0.0.1", `Bearer ${TOKENS.operator}`).local, true);
  } finally {
    off.close();
  }
});
