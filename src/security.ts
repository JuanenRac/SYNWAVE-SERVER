// =============================================================================
// SYNWAVE - src/security.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Who may do what. Deny by default: there is no built-in user or password, and
// the security file holds only the SHA-256 of each token.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { ApiError } from "./errors.ts";
import { ACTIONS, DEFAULT_PERMISSIONS, ROLES, type Action, type Role } from "./shared.ts";
import { isObject } from "./schema.ts";

export { ACTIONS, DEFAULT_PERMISSIONS, type Action };

export type Permissions = Record<Action, readonly Role[]>;

export interface Identity {
  actor: string;
  role: Role;
  /** A session signed in with a PIN on the screen of the equipment: it may do less than the user. */
  screen?: boolean;
  /** A PIN session that may also arm and activate (SYNWAVE_PANEL_ARM). */
  arm?: boolean;
  /** The token of the screen of the equipment ("panel": true in the security file), while signing in with a PIN is on. */
  panel?: boolean;
  /** The token of the screen of the equipment, used from this computer, while signing in with a PIN is off (as shipped). */
  local?: boolean;
}

/**
 * What a PIN session of the screen may do at most, whatever the role: it never raises the output ceiling or administers,
 * and it arms and transmits only when that is switched on for the screen.
 */
export const SCREEN_ACTIONS: readonly Action[] = ["read", "acknowledge", "inhibit", "programme", "clear_fault"];
/** Added for a PIN session when arming from the screen is switched on. */
export const SCREEN_AIR_ACTIONS: readonly Action[] = ["arm", "transmit"];
/** What the token of the screen may do while people sign in with a PIN: what needs a person goes with their session. */
export const PANEL_ACTIONS: readonly Action[] = ["read", "inhibit"];

/**
 * What the screen built into the equipment does on its cable without anybody signed in, while signing in with a PIN is
 * off: what is programmed and configured, whatever the role of its token. It adds nothing for the air, the output
 * ceiling, the accounts, the updates or the factory: those stay with the role.
 */
export const LOCAL_ACTIONS: readonly Action[] = ["read", "acknowledge", "inhibit", "programme", "configure", "clear_fault"];

/** The permissions that hold for who is asking: those of the security file, fewer for the screen and its PIN sessions. */
export function permissionsOf(security: Security, identity: Identity): Permissions {
  const allowed = identity.screen === true ? [...SCREEN_ACTIONS, ...(identity.arm === true ? SCREEN_AIR_ACTIONS : [])]
    : identity.panel === true ? PANEL_ACTIONS : null;
  if (identity.local === true) {
    return Object.fromEntries(ACTIONS.map((action) => [action, LOCAL_ACTIONS.includes(action) && !security.permissions[action].includes(identity.role)
      ? [...security.permissions[action], identity.role] : security.permissions[action]])) as unknown as Permissions;
  }
  if (allowed === null) return security.permissions;
  return Object.fromEntries(ACTIONS.map((action) => [action, allowed.includes(action) ? security.permissions[action] : []])) as unknown as Permissions;
}

/**
 * The permissions to write and take back the settings of the equipment. A PIN session has no `configure`, so that it
 * cannot apply a multiplex or replace programmes, streams or the timetable; here, and only here, it counts.
 */
export function settingsPermissionsOf(security: Security, identity: Identity): Permissions {
  const held = permissionsOf(security, identity);
  return identity.screen === true ? { ...held, configure: security.permissions.configure } : held;
}

export interface Security {
  users: (Identity & { digest: Buffer })[];
  permissions: Permissions;
}

export function emptySecurity(): Security {
  return { users: [], permissions: DEFAULT_PERMISSIONS };
}

export function parseSecurity(document: unknown): Security {
  if (!isObject(document) || !Array.isArray(document.tokens)) throw new Error("the security file needs a list of tokens");
  const users = document.tokens.map((entry: unknown, index: number) => {
    if (!isObject(entry)) throw new Error(`token ${index} is not an object`);
    const { actor, role, token_sha256: digest, panel } = entry;
    if (typeof actor !== "string" || actor === "") throw new Error(`token ${index} needs an actor`);
    if (!ROLES.includes(role as Role)) throw new Error(`token ${index} has an unknown role`);
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw new Error(`token ${index} needs token_sha256 in lower-case hexadecimal`);
    if (panel !== undefined && typeof panel !== "boolean") throw new Error(`token ${index} has a "panel" that is not true or false`);
    return { actor, role: role as Role, digest: Buffer.from(digest, "hex"), ...(panel === true ? { panel } : {}) };
  });
  const permissions: Permissions = { ...DEFAULT_PERMISSIONS };
  if (document.permissions !== undefined) {
    if (!isObject(document.permissions)) throw new Error("permissions must be an object");
    for (const [action, roles] of Object.entries(document.permissions)) {
      if (!ACTIONS.includes(action as Action)) throw new Error(`unknown action ${action}`);
      if (!Array.isArray(roles) || !roles.every((role) => ROLES.includes(role as Role))) throw new Error(`${action} needs a list of roles`);
      permissions[action as Action] = roles as Role[];
    }
  }
  return { users, permissions };
}

export function loadSecurity(file: string): Security {
  return file === "" ? emptySecurity() : parseSecurity(JSON.parse(readFileSync(file, "utf8")));
}

/** The user of an "Authorization: Bearer <token>" header, or null. */
export function identify(security: Security, authorization: string | undefined): Identity | null {
  const token = /^Bearer (\S{1,512})$/.exec(authorization ?? "")?.[1];
  if (token === undefined) return null;
  const digest = createHash("sha256").update(token).digest();
  let found: Identity | null = null;
  for (const user of security.users) {
    if (timingSafeEqual(user.digest, digest)) found = { actor: user.actor, role: user.role, ...(user.panel === true ? { panel: true } : {}) };
  }
  return found;
}

export function authorise(security: Security, identity: Identity, action: Action): void {
  if (!permissionsOf(security, identity)[action].includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
}
