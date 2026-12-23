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
import { ROLES, type Role } from "./contract.ts";
import { isObject } from "./schema.ts";

export const ACTIONS = ["read", "acknowledge", "configure", "inhibit", "clear_fault", "audit", "simulate", "programme", "administer"] as const;
export type Action = (typeof ACTIONS)[number];

export type Permissions = Record<Action, readonly Role[]>;

/** Draft. Each list is explicit: no role inherits from another. */
export const DEFAULT_PERMISSIONS: Permissions = {
  read: ["viewer", "operator", "engineer", "service", "administrator"],
  acknowledge: ["operator", "engineer", "service", "administrator"],
  configure: ["engineer"],
  inhibit: ["operator", "engineer", "service", "administrator"],
  clear_fault: ["service", "administrator"],
  audit: ["administrator", "auditor"],
  simulate: ["engineer", "service"],
  // Manual override of the programme information; editing the timetable is "configure".
  programme: ["operator", "engineer"],
  // Trusting an input module of the network.
  administer: ["administrator"],
};

export interface Identity {
  actor: string;
  role: Role;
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
  if (!security.permissions[action].includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
}
