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
}

/**
 * What a PIN session of the screen may do at most, whatever the role: it never arms, transmits, raises the output ceiling,
 * clears a fault or administers.
 */
export const SCREEN_ACTIONS: readonly Action[] = ["read", "acknowledge", "configure", "inhibit", "programme"];

/** The permissions that hold for who is asking: those of the security file, fewer for a PIN session. */
export function permissionsOf(security: Security, identity: Identity): Permissions {
  if (identity.screen !== true) return security.permissions;
  return Object.fromEntries(ACTIONS.map((action) => [action, SCREEN_ACTIONS.includes(action) ? security.permissions[action] : []])) as unknown as Permissions;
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
    const { actor, role, token_sha256: digest } = entry;
    if (typeof actor !== "string" || actor === "") throw new Error(`token ${index} needs an actor`);
    if (!ROLES.includes(role as Role)) throw new Error(`token ${index} has an unknown role`);
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw new Error(`token ${index} needs token_sha256 in lower-case hexadecimal`);
    return { actor, role: role as Role, digest: Buffer.from(digest, "hex") };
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
    if (timingSafeEqual(user.digest, digest)) found = { actor: user.actor, role: user.role };
  }
  return found;
}

export function authorise(security: Security, identity: Identity, action: Action): void {
  if (!permissionsOf(security, identity)[action].includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
}
