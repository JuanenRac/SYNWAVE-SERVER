// =============================================================================
// SYNWAVE - src/accounts.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Users with a password, managed by an administrator. They live in the data
// folder: the password only as a salted scrypt hash, the secret of the
// one-time codes encrypted with a key kept in its own file and the recovery
// codes only as digests. Sessions are kept in memory, by digest. There is no built-in user: the first one is created
// with an administrator token of the security file.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";
import { ROLES, type Role } from "./contract.ts";
import { ApiError, type ApiErrorCode } from "./errors.ts";
import { newRecoveryCodes, RECOVERY_CODES, recoveryCode, recoveryDigest } from "./recovery.ts";
import { isObject } from "./schema.ts";
import type { Identity } from "./security.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile, writePrivate } from "./store.ts";
import { base32, matching, newSecret } from "./totp.ts";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;
const USERS_MAX = 100;
const SESSIONS_MAX = 1000;
/** Password checks at once: each one costs memory and time on purpose. */
const CHECKS_MAX = 4;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const PIN = /^[0-9]{6,12}$/;
/** Wrong PINs of one user in a minute before it waits, and in a row before the PIN is taken away. */
const PIN_PER_MINUTE = 5;
const PIN_IN_A_ROW = 10;

/** A session as it is listed: its identifier closes it and cannot be used to sign in. */
export interface SessionView {
  id: string;
  user: string;
  address: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}

interface Session {
  id: string;
  name: string;
  address: string;
  createdAt: string;
  expiresIso: string;
  expiresAt: number;
  /** Signed in with a PIN from the screen of the equipment. */
  screen?: boolean;
}

/** The PIN of a user for the screen of the equipment, as a salted scrypt hash, and the wrong tries in a row. */
export interface Pin {
  salt: string;
  hash: string;
  failures: number;
}

const HEX = (value: unknown, digits: number) => typeof value === "string" && value.length === digits && /^[0-9a-f]+$/.test(value);

export const refuse = (code: ApiErrorCode, reason: string): ApiError => new ApiError(code, undefined, { reason });

interface Sealed {
  iv: string;
  tag: string;
  data: string;
}

export interface User {
  name: string;
  role: Role;
  disabled: boolean;
  salt: string;
  hash: string;
  totp: Sealed | null;
  /** Digests of the recovery codes not used yet; a file from before them has none. */
  recovery?: string[];
  pin?: Pin;
}

/** A user as a backup carries it: the secret of the codes is readable only inside the encrypted backup. */
export interface ExportedUser extends Omit<User, "totp"> {
  totp_secret: string | null;
}

export function derive(secret: string, salt: Buffer): Promise<Buffer> {
  return new Promise((done, fail) => scrypt(secret, salt, 32, SCRYPT, (error, key) => (error ? fail(error) : done(key))));
}

function newPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) throw refuse("INVALID_SCHEMA", "weak_password");
  return value;
}

function roleOf(value: unknown): Role {
  if (!ROLES.includes(value as Role)) throw refuse("INVALID_SCHEMA", "bad_role");
  return value as Role;
}

export function parseUser(value: unknown): ExportedUser {
  if (!isObject(value) || typeof value.name !== "string" || !NAME.test(value.name) || !ROLES.includes(value.role as Role) ||
    typeof value.disabled !== "boolean" || typeof value.salt !== "string" || !/^[0-9a-f]{32}$/.test(value.salt) ||
    typeof value.hash !== "string" || !/^[0-9a-f]{64}$/.test(value.hash) ||
    !(value.totp_secret === null || (typeof value.totp_secret === "string" && /^[0-9a-f]{40}$/.test(value.totp_secret))) ||
    !(value.recovery === undefined || (Array.isArray(value.recovery) && value.recovery.length <= RECOVERY_CODES &&
      value.recovery.every((item) => typeof item === "string" && /^[0-9a-f]{64}$/.test(item)))) ||
    !(value.pin === undefined || (isObject(value.pin) && HEX(value.pin.salt, 32) && HEX(value.pin.hash, 64) &&
      Number.isSafeInteger(value.pin.failures) && (value.pin.failures as number) >= 0))) {
    throw refuse("INVALID_SCHEMA", "bad_backup");
  }
  return value as unknown as ExportedUser;
}

export class Accounts {
  private readonly users = new Map<string, User>();
  private readonly sessions = new Map<string, Session>();
  private readonly pending = new Map<string, Buffer>();
  private readonly lastStep = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; since: number }>();
  private readonly file: JsonFile | null;
  private readonly config: Config;
  private readonly clock: Clock;
  /** Names the security file already uses: no user may take one. */
  private readonly reserved: Set<string>;
  private checking = 0;

  constructor(config: Config, clock: Clock, reserved: Iterable<string> = []) {
    this.config = config;
    this.clock = clock;
    this.reserved = new Set(reserved);
    this.file = config.dataDir === "" ? null : new JsonFile(config.dataDir, "users.json");
    // A file that is not understood stops the start: nobody is let in on a guess.
    const document = this.file?.read() ?? null;
    if (document !== null) {
      if (!isObject(document) || document.version !== 1 || !Array.isArray(document.users)) throw new Error("users.json is not understood");
      for (const user of document.users as User[]) {
        if (!NAME.test(user?.name ?? "") || !ROLES.includes(user.role)) throw new Error("users.json is not understood");
        this.users.set(user.name, user);
      }
    }
  }

  get available(): boolean {
    return this.file !== null;
  }

  private save(): void {
    this.file?.write({ version: 1, users: [...this.users.values()] });
  }

  private key(): Buffer {
    const path = this.config.secretKeyFile || join(this.config.dataDir, "secret.key");
    try {
      const key = Buffer.from(readFileSync(path, "utf8").trim(), "hex");
      if (key.length !== 32) throw new Error("the key file needs 64 hexadecimal digits");
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const key = randomBytes(32);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writePrivate(path, key.toString("hex"));
    return key;
  }

  private seal(secret: Buffer, name: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(), iv).setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(secret), cipher.final()]);
    return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("hex") };
  }

  private unseal(sealed: Sealed, name: string): Buffer {
    const decipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(sealed.iv, "hex"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(name)).setAuthTag(Buffer.from(sealed.tag, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(sealed.data, "hex")), decipher.final()]);
  }

  private async checked<T>(run: () => Promise<T>): Promise<T> {
    if (this.checking >= CHECKS_MAX) throw refuse("RESOURCE_EXHAUSTED", "busy");
    this.checking += 1;
    try {
      return await run();
    } finally {
      this.checking -= 1;
    }
  }

  private async matches(user: User | undefined, password: unknown): Promise<boolean> {
    const given = typeof password === "string" && password.length <= PASSWORD_MAX ? password : "";
    // An unknown name costs the same as a wrong password.
    const digest = await this.checked(() => derive(given, Buffer.from(user?.salt ?? "00".repeat(16), "hex")));
    return user !== undefined && timingSafeEqual(digest, Buffer.from(user.hash, "hex"));
  }

  private async hashed(password: string): Promise<{ salt: string; hash: string }> {
    const salt = randomBytes(16);
    return { salt: salt.toString("hex"), hash: (await this.checked(() => derive(password, salt))).toString("hex") };
  }

  private useCode(user: User, secret: Buffer, given: unknown): boolean {
    const step = matching(secret, String(given ?? ""), this.clock.wall().getTime(), this.lastStep.get(user.name) ?? -1);
    if (step === null) return false;
    this.lastStep.set(user.name, step);
    return true;
  }

  /** Takes a recovery code: true once for each code of the user. */
  private useRecovery(user: User, given: unknown): boolean {
    const code = recoveryCode(given);
    const at = code === null ? -1 : (user.recovery ?? []).indexOf(recoveryDigest(user.name, code));
    if (at < 0) return false;
    user.recovery?.splice(at, 1);
    this.save();
    return true;
  }

  /** New codes in place of the old ones; they are returned here and nowhere else. */
  private issueRecovery(user: User): string[] {
    const codes = newRecoveryCodes();
    user.recovery = codes.map((code) => recoveryDigest(user.name, code));
    return codes;
  }

  private attempts(who: string): { count: number; since: number } {
    const now = this.clock.mono();
    // A full list refuses new names only: who is counted already keeps their own count.
    if (this.failures.size >= 1000 && !this.failures.has(who)) {
      for (const [key, entry] of this.failures) if (now - entry.since >= 60_000) this.failures.delete(key);
      if (this.failures.size >= 1000) throw refuse("RATE_LIMITED", "too_many_attempts");
    }
    let entry = this.failures.get(who);
    if (entry === undefined || now - entry.since >= 60_000) this.failures.set(who, (entry = { count: 0, since: now }));
    return entry;
  }

  /**
   * A new session. The failures are counted by name and address apart from those of the tokens, so that guessing at a
   * password never holds back somebody who is already in.
   */
  async login(address: string, name: unknown, password: unknown, given: unknown): Promise<{ token: string; identity: Identity; expiresAt: string; recoveryLeft?: number }> {
    if (typeof name !== "string" || !NAME.test(name)) throw refuse("UNAUTHENTICATED", "bad_credentials");
    // The address is looked at first, so that one trying name after name does not fill the list.
    const limit = this.config.loginFailuresPerAddress;
    const source = limit > 0 ? this.attempts(`from ${address}`) : null;
    if (source !== null && source.count >= limit) throw refuse("RATE_LIMITED", "too_many_attempts");
    const attempts = this.attempts(`${address} ${name}`);
    if (attempts.count >= this.config.authFailuresPerMinute) throw refuse("RATE_LIMITED", "too_many_attempts");
    const counts = source === null ? [attempts] : [attempts, source];
    // Counted before the check, so that attempts sent together do not all get one.
    for (const count of counts) count.count += 1;
    const user = this.users.get(name);
    const good = await this.matches(user, password);
    if (!good || user === undefined || user.disabled || this.users.get(name) !== user) throw refuse("UNAUTHENTICATED", "bad_credentials");
    let recoveryLeft: number | undefined;
    if (user.totp !== null) {
      if (given === undefined || given === "") {
        for (const count of counts) count.count -= 1;
        throw refuse("UNAUTHENTICATED", "code_required");
      }
      // A recovery code takes the place of the code of the application, under the same limit of attempts.
      if (recoveryCode(given) !== null) {
        if (!this.useRecovery(user, given)) throw refuse("UNAUTHENTICATED", "bad_code");
        recoveryLeft = user.recovery?.length ?? 0;
      } else if (!this.useCode(user, this.unseal(user.totp, name), given)) throw refuse("UNAUTHENTICATED", "bad_code");
    }
    for (const count of counts) count.count -= 1;
    const now = this.clock.mono();
    for (const [key, session] of this.sessions) if (session.expiresAt <= now) this.sessions.delete(key);
    // An account that signs in over and over ends its own oldest sessions, not those of the others.
    const most = this.config.sessionsPerAccount;
    if (most > 0) {
      const own = [...this.sessions].filter(([, session]) => session.name === name);
      for (const [key] of own.slice(0, Math.max(0, own.length - most + 1))) this.sessions.delete(key);
    }
    const { token, expiresAt } = this.open(name, address, this.config.sessionTtlMs, false);
    return { token, identity: { actor: name, role: user.role }, expiresAt, ...(recoveryLeft === undefined ? {} : { recoveryLeft }) };
  }

  /**
   * The user of a session token, with the role it has now. A session signed in with a PIN is not one of these: only
   * screenSession() knows it, so that what does not ask for it refuses it.
   */
  session(token: string): Identity | null {
    const session = this.sessions.get(digest(token));
    if (session === undefined || session.screen === true || session.expiresAt <= this.clock.mono()) return null;
    const user = this.users.get(session.name);
    return user === undefined || user.disabled ? null : { actor: user.name, role: user.role };
  }

  /** The user of a session signed in with a PIN. */
  screenSession(token: string): Identity | null {
    const session = this.sessions.get(digest(token));
    if (!this.config.panelPin || session?.screen !== true || session.expiresAt <= this.clock.mono()) return null;
    const user = this.users.get(session.name);
    return user === undefined || user.disabled || user.pin === undefined ? null : this.screenIdentity(user);
  }

  private screenIdentity(user: User): Identity {
    return { actor: user.name, role: user.role, screen: true, ...(this.config.panelArm ? { arm: true } : {}) };
  }

  /**
   * A person is at the screen: the time of a PIN session counts from now again, so that it ends only after that long
   * without anybody. False when there is no such session.
   */
  touch(token: string): boolean {
    if (this.screenSession(token) === null) return false;
    const session = this.sessions.get(digest(token)) as Session;
    session.expiresAt = this.clock.mono() + this.config.panelSessionMs;
    session.expiresIso = new Date(this.clock.wall().getTime() + this.config.panelSessionMs).toISOString();
    return true;
  }

  /** A user sets their own PIN, or takes it away with null. It needs the password. */
  async setPin(name: string, password: unknown, pin: unknown): Promise<void> {
    this.writable();
    if (pin !== null) {
      if (!this.config.panelPin) throw refuse("INVALID_STATE", "panel_pin_off");
      if (typeof pin !== "string" || !PIN.test(pin)) throw refuse("INVALID_SCHEMA", "bad_pin");
    }
    const user = await this.own(name, password);
    if (pin === null) delete user.pin;
    else user.pin = { ...(await this.hashed(pin as string)), failures: 0 };
    this.save();
    for (const [key, session] of this.sessions) if (session.name === name && session.screen === true) this.sessions.delete(key);
  }

  /**
   * A short session for the screen of the equipment. Few tries a minute for each user, whatever the address, and after
   * too many wrong ones in a row the PIN is taken away: it is set again with the password.
   */
  async pinLogin(address: string, name: unknown, pin: unknown): Promise<{ token: string; identity: Identity; expiresAt: string }> {
    if (!this.config.panelPin) throw refuse("INVALID_STATE", "panel_pin_off");
    if (typeof name !== "string" || !NAME.test(name)) throw refuse("UNAUTHENTICATED", "bad_credentials");
    const attempts = this.attempts(`pin ${name}`);
    if (attempts.count >= PIN_PER_MINUTE) throw refuse("RATE_LIMITED", "too_many_attempts");
    attempts.count += 1;
    const user = this.users.get(name);
    const stored = user?.pin;
    const given = typeof pin === "string" && PIN.test(pin) ? pin : "";
    // An unknown name, or a user without a PIN, costs the same as a wrong PIN.
    const hash = await this.checked(() => derive(given, Buffer.from(stored?.salt ?? "00".repeat(16), "hex")));
    const good = stored !== undefined && given !== "" && timingSafeEqual(hash, Buffer.from(stored.hash, "hex"));
    if (user === undefined || user.disabled || stored === undefined || this.users.get(name) !== user || user.pin !== stored) {
      throw refuse("UNAUTHENTICATED", "bad_credentials");
    }
    if (!good) {
      stored.failures += 1;
      if (stored.failures >= PIN_IN_A_ROW) delete user.pin;
      this.save();
      throw refuse("UNAUTHENTICATED", "bad_credentials");
    }
    attempts.count -= 1;
    if (stored.failures !== 0) {
      stored.failures = 0;
      this.save();
    }
    // One screen session for each user: the next sign in ends the one before.
    for (const [key, session] of this.sessions) if (session.name === name && session.screen === true) this.sessions.delete(key);
    const identity = this.screenIdentity(user);
    return { ...this.open(name, address, this.config.panelSessionMs, true), identity };
  }

  private open(name: string, address: string, ttl: number, screen: boolean): { token: string; expiresAt: string } {
    if (this.sessions.size >= SESSIONS_MAX) this.sessions.delete(this.sessions.keys().next().value as string);
    const token = `s.${randomBytes(32).toString("base64url")}`;
    const wall = this.clock.wall().getTime();
    const expiresAt = new Date(wall + ttl).toISOString();
    this.sessions.set(digest(token), {
      id: randomBytes(8).toString("hex"), name, address, createdAt: new Date(wall).toISOString(), expiresIso: expiresAt,
      expiresAt: this.clock.mono() + ttl, ...(screen ? { screen } : {}),
    });
    return { token, expiresAt };
  }

  logout(token: string): void {
    this.sessions.delete(digest(token));
  }

  /** The open sessions, oldest first: those of one user, or all. `token` marks the one that is asking. */
  openSessions(token: string, name?: string): SessionView[] {
    const now = this.clock.mono();
    const asking = digest(token);
    return [...this.sessions]
      .filter(([, session]) => session.expiresAt > now && (name === undefined || session.name === name))
      .map(([key, session]) => ({
        id: session.id, user: session.name, address: session.address, created_at: session.createdAt,
        expires_at: session.expiresIso, current: key === asking,
      }));
  }

  /** A user closes their own sessions: one by its identifier, or all but the one that asks. Answers how many. */
  closeOwn(name: string, token: string, id: unknown, others: unknown): number {
    if (others === true ? id !== undefined : typeof id !== "string") throw refuse("INVALID_SCHEMA", "bad_request");
    const asking = digest(token);
    let closed = 0;
    for (const [key, session] of this.sessions) {
      if (session.name !== name || (others === true ? key === asking : session.id !== id)) continue;
      this.sessions.delete(key);
      closed += 1;
    }
    if (others !== true && closed === 0) throw refuse("NOT_FOUND", "no_such_session");
    return closed;
  }

  /** An administrator ends every session of another user; the account stays as it is. */
  signOut(by: string, name: string): void {
    if (by === name) throw refuse("INVALID_STATE", "own_account");
    this.user(name);
    this.revoke(name);
  }

  private revoke(name: string, keep?: string): void {
    const kept = keep === undefined ? "" : digest(keep);
    for (const [key, session] of this.sessions) if (session.name === name && key !== kept) this.sessions.delete(key);
  }

  private user(name: string): User {
    const user = this.users.get(name);
    if (user === undefined) throw refuse("NOT_FOUND", "no_such_user");
    return user;
  }

  private writable(): void {
    if (!this.available) throw refuse("INVALID_STATE", "no_data_folder");
  }

  list(): { name: string; role: Role; disabled: boolean; two_factor: boolean }[] {
    return [...this.users.values()].map(({ name, role, disabled, totp }) => ({ name, role, disabled, two_factor: totp !== null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  twoFactor(name: string): boolean {
    return this.user(name).totp !== null;
  }

  /** How many recovery codes of a user are still good. */
  recoveryLeft(name: string): number {
    const user = this.user(name);
    return user.totp === null ? 0 : (user.recovery?.length ?? 0);
  }

  async create(name: unknown, role: unknown, password: unknown): Promise<void> {
    this.writable();
    if (typeof name !== "string" || !NAME.test(name)) throw refuse("INVALID_SCHEMA", "bad_name");
    const wanted = roleOf(role);
    const secret = await this.hashed(newPassword(password));
    if (this.users.has(name) || this.reserved.has(name)) throw refuse("ID_CONFLICT", "name_taken");
    if (this.users.size >= USERS_MAX) throw refuse("RESOURCE_EXHAUSTED", "too_many_users");
    this.users.set(name, { name, role: wanted, disabled: false, totp: null, ...secret });
    this.save();
  }

  /** What an administrator changes of a user. Nobody changes their own role or locks themself out. */
  async change(by: string, name: string, changes: Record<string, unknown>): Promise<void> {
    this.writable();
    const { role, disabled, password, reset_two_factor: reset } = changes;
    if (by === name && (role !== undefined || disabled !== undefined || password !== undefined || reset !== undefined)) {
      throw refuse("INVALID_STATE", "own_account");
    }
    const wanted = role === undefined ? undefined : roleOf(role);
    if (disabled !== undefined && typeof disabled !== "boolean") throw refuse("INVALID_SCHEMA", "bad_request");
    const secret = password === undefined ? undefined : await this.hashed(newPassword(password));
    const user = this.user(name);
    if (wanted !== undefined) user.role = wanted;
    if (disabled !== undefined) user.disabled = disabled as boolean;
    if (secret !== undefined) {
      Object.assign(user, secret);
      delete user.pin;  // whoever is given a new password sets a new PIN
    }
    if (reset === true) {
      user.totp = null;
      delete user.recovery;
    }
    this.save();
    this.revoke(name);
  }

  remove(by: string, name: string): void {
    this.writable();
    if (by === name) throw refuse("INVALID_STATE", "own_account");
    this.user(name);
    this.users.delete(name);
    this.pending.delete(name);
    this.lastStep.delete(name);
    this.save();
    this.revoke(name);
  }

  private async own(name: string, password: unknown): Promise<User> {
    const attempts = this.attempts(`own ${name}`);
    if (attempts.count >= this.config.authFailuresPerMinute) throw refuse("RATE_LIMITED", "too_many_attempts");
    attempts.count += 1;
    const user = this.user(name);
    if (!(await this.matches(user, password)) || this.users.get(name) !== user) throw refuse("PERMISSION_DENIED", "wrong_password");
    attempts.count -= 1;
    return user;
  }

  async changePassword(name: string, current: unknown, next: unknown, token: string): Promise<void> {
    const wanted = newPassword(next);
    const user = await this.own(name, current);
    Object.assign(user, await this.hashed(wanted));
    this.save();
    this.revoke(name, token);
  }

  /** The first step to switch the codes on: the secret is shown once and counts only after a good code. */
  async startTwoFactor(name: string, password: unknown): Promise<{ secret: string; uri: string }> {
    const user = await this.own(name, password);
    if (user.totp !== null) throw refuse("INVALID_STATE", "two_factor_on");
    const secret = newSecret();
    this.pending.set(name, secret);
    const text = base32(secret);
    return { secret: text, uri: `otpauth://totp/SYNWAVE:${encodeURIComponent(name)}?secret=${text}&issuer=SYNWAVE` };
  }

  /** Switches the codes on and answers the recovery codes, shown only now. */
  confirmTwoFactor(name: string, given: unknown, token: string): string[] {
    const user = this.user(name);
    const secret = this.pending.get(name);
    if (secret === undefined) throw refuse("INVALID_STATE", "not_started");
    // The codes answered here are good for signing in: guessing is limited as for a password.
    const attempts = this.attempts(`own ${name}`);
    if (attempts.count >= this.config.authFailuresPerMinute) throw refuse("RATE_LIMITED", "too_many_attempts");
    attempts.count += 1;
    if (!this.useCode(user, secret, given)) throw refuse("PERMISSION_DENIED", "bad_code");
    attempts.count -= 1;
    user.totp = this.seal(secret, name);
    const codes = this.issueRecovery(user);
    this.pending.delete(name);
    this.save();
    this.revoke(name, token);
    return codes;
  }

  /** Other recovery codes, for who has the password: the old ones stop working. */
  async renewRecovery(name: string, password: unknown): Promise<string[]> {
    const user = await this.own(name, password);
    if (user.totp === null) throw refuse("INVALID_STATE", "two_factor_off");
    const codes = this.issueRecovery(user);
    this.save();
    return codes;
  }

  async stopTwoFactor(name: string, password: unknown): Promise<void> {
    const user = await this.own(name, password);
    user.totp = null;
    delete user.recovery;
    this.save();
  }

  exportUsers(): ExportedUser[] {
    return [...this.users.values()].map(({ totp, ...user }) => ({ ...user, totp_secret: totp === null ? null : this.unseal(totp, user.name).toString("hex") }));
  }

  /** The users of a backup, ready to take; nothing changes until the returned function is called. */
  prepareImport(exported: ExportedUser[]): () => void {
    if (exported.length > 0) this.writable();
    const next = new Map<string, User>();
    for (const { totp_secret: secret, recovery, ...user } of exported.map(parseUser)) {
      if (next.has(user.name) || this.reserved.has(user.name)) throw refuse("ID_CONFLICT", "name_taken");
      next.set(user.name, {
        name: user.name, role: user.role, disabled: user.disabled, salt: user.salt, hash: user.hash,
        totp: secret === null ? null : this.seal(Buffer.from(secret, "hex"), user.name),
        ...(recovery === undefined ? {} : { recovery: [...recovery] }),
        ...(user.pin === undefined ? {} : { pin: { ...user.pin } }),
      });
    }
    if (next.size > USERS_MAX) throw refuse("RESOURCE_EXHAUSTED", "too_many_users");
    return () => {
      this.users.clear();
      for (const [name, user] of next) this.users.set(name, user);
      this.pending.clear();
      this.sessions.clear();
      this.save();
    };
  }
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
