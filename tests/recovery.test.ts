// =============================================================================
// SYNWAVE - tests/recovery.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Recovery codes: shown once, kept as digests, good once, renewable and limited.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Accounts } from "../src/accounts.ts";
import { newRecoveryCodes, recoveryCode } from "../src/recovery.ts";
import { code, STEP_MS } from "../src/totp.ts";
import { build } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "synwave-recovery-"));
  folders.push(path);
  return path;
};
after(() => folders.forEach((path) => rmSync(path, { recursive: true, force: true })));

/** Made up for each run: no password is written anywhere. */
const PASSWORD = randomUUID();
const ADDRESS = "192.0.2.1";

function secretOf(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...text].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) as string[]).map((byte) => parseInt(byte, 2)));
}

async function withTwoFactor(data = folder()) {
  const bench = build({ SYNWAVE_DATA_DIR: data });
  const accounts = bench.api.accounts;
  await accounts.create("ana", "operator", PASSWORD);
  const { token } = await accounts.login(ADDRESS, "ana", PASSWORD, undefined);
  const { secret } = await accounts.startTwoFactor("ana", PASSWORD);
  const now = () => code(secretOf(secret), Math.floor(bench.clock.wall().getTime() / STEP_MS));
  const codes = accounts.confirmTwoFactor("ana", now(), token);
  const login = (given: string) => accounts.login(ADDRESS, "ana", PASSWORD, given);
  return { bench, accounts, codes, login, data };
}

const refused = (reason: string) => (error: any) => error.details?.reason === reason;

test("a recovery code is read with or without hyphens and nothing else is one", () => {
  const codes = newRecoveryCodes();
  assert.equal(new Set(codes).size, 10);
  assert.match(codes[0] as string, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
  assert.equal(recoveryCode((codes[0] as string).toLowerCase().replace(/-/g, " ")), (codes[0] as string).replace(/-/g, ""));
  for (const other of ["123456", "", "AAAA-AAAA-AAAA-AAA1", "A".repeat(65), 7]) assert.equal(recoveryCode(other), null);
});

test("the codes are kept only as digests and each one signs in once", async () => {
  const { accounts, codes, login, data } = await withTwoFactor();
  assert.equal(codes.length, 10);
  const stored = readFileSync(join(data, "users.json"), "utf8");
  for (const one of codes) assert.ok(!stored.includes(one) && !stored.includes(one.replace(/-/g, "")));

  const first = codes[0] as string;
  assert.equal((await login(first.toLowerCase())).recoveryLeft, 9);
  await assert.rejects(login(first), refused("bad_code"));
  // Still used after a restart.
  const again = build({ SYNWAVE_DATA_DIR: data }).api.accounts;
  await assert.rejects(again.login(ADDRESS, "ana", PASSWORD, first), refused("bad_code"));
  assert.equal((await again.login(ADDRESS, "ana", PASSWORD, codes[1])).recoveryLeft, 8);
  assert.ok(accounts instanceof Accounts);
});

test("wrong recovery codes are held back like wrong passwords", async () => {
  const { codes, login } = await withTwoFactor();
  // Ten a minute by default: the next one is not even looked at, however good it is.
  for (const one of newRecoveryCodes()) await assert.rejects(login(one), refused("bad_code"));
  await assert.rejects(login(codes[0] as string), refused("too_many_attempts"));
});

test("new codes need the password and replace the old ones; switching off removes them", async () => {
  const { bench, accounts, codes, login } = await withTwoFactor();
  await assert.rejects(accounts.renewRecovery("ana", "not the password"), refused("wrong_password"));
  const next = await accounts.renewRecovery("ana", PASSWORD);
  assert.equal(accounts.recoveryLeft("ana"), 10);
  await assert.rejects(login(codes[0] as string), refused("bad_code"));
  bench.advance(61_000);
  assert.equal((await login(next[0] as string)).recoveryLeft, 9);

  await accounts.stopTwoFactor("ana", PASSWORD);
  assert.equal(accounts.recoveryLeft("ana"), 0);
  assert.ok(accounts.exportUsers().every((user) => user.recovery === undefined));
  await assert.rejects(accounts.renewRecovery("ana", PASSWORD), refused("two_factor_off"));
});

test("a backup carries the digests and a reset by an administrator removes them", async () => {
  const { accounts, codes } = await withTwoFactor();
  const exported = accounts.exportUsers();
  assert.equal(exported[0]?.recovery?.length, 10);
  const other = build({ SYNWAVE_DATA_DIR: folder() }).api.accounts;
  other.prepareImport(exported)();
  assert.equal((await other.login(ADDRESS, "ana", PASSWORD, codes[2])).recoveryLeft, 9);
  assert.throws(() => other.prepareImport([{ ...exported[0]!, recovery: ["not a digest"] }]), refused("bad_backup"));

  await other.change("root", "ana", { reset_two_factor: true });
  assert.equal(other.recoveryLeft("ana"), 0);
  assert.equal(other.exportUsers()[0]?.recovery, undefined);
});
