// =============================================================================
// SYNWAVE - src/roles.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The lists of roles of each action, changed from a client by an administrator.
// Off as shipped: without the switch the security file is the only word. What is
// saved goes to roles.json of the data folder and replaces the list of the
// security file for that action, also after the switch is turned off again, so
// that turning it off never gives back a permission that was taken. Some things
// never change from a client: who administers, and nobody loses the order that
// mutes. Arming, transmitting and the output ceiling need a second switch.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { ACTIONS, DEFAULT_PERMISSIONS, ROLES, type Action, type Role } from "./shared.ts";
import type { Permissions, Security } from "./security.ts";
import { JsonFile } from "./store.ts";

export const ROLES_FILE = "roles.json";
export const AIR_ACTIONS: readonly Action[] = ["arm", "transmit", "level_ceiling"];

export interface RolesSwitches {
  enabled: boolean;
  air: boolean;
}

export interface RoleChange {
  action: Action;
  from: Role[];
  to: Role[];
}

type Lists = Partial<Record<Action, Role[]>>;

const refused = (field: string, reason: string): ApiError =>
  new ApiError("INVALID_SCHEMA", "The list of roles was refused.", { field, reason });

/** The roles in their usual order, or null when it is not a list of known roles. */
function rolesOf(value: unknown): Role[] | null {
  if (!Array.isArray(value) || !value.every((role) => ROLES.includes(role as Role))) return null;
  return ROLES.filter((role) => value.includes(role));
}

export class RoleStore {
  /** The lists of the security file, or of the factory, as they were at the start. */
  private readonly base: Permissions;
  private readonly security: Security;
  private readonly file: JsonFile | null;
  private readonly settings: () => RolesSwitches;
  private saved: Lists = {};

  constructor(security: Security, folder: string, settings: () => RolesSwitches) {
    this.base = { ...(security.permissions ?? DEFAULT_PERMISSIONS) };
    security.permissions = { ...this.base };
    this.security = security;
    this.settings = settings;
    this.file = folder === "" ? null : new JsonFile(folder, ROLES_FILE);
    // A file that is not understood stops the start: nobody is let in on a guess.
    const document = this.file?.read() ?? null;
    if (document === null) return;
    if (!isObject(document) || document.version !== 1 || !isObject(document.permissions)) throw new Error(`${ROLES_FILE} is not understood`);
    for (const [action, roles] of Object.entries(document.permissions)) {
      const list = rolesOf(roles);
      if (!ACTIONS.includes(action as Action) || list === null || this.problem(action as Action, list, true) !== null) {
        throw new Error(`${ROLES_FILE} is not understood`);
      }
      this.saved[action as Action] = list;
    }
    this.apply();
  }

  private apply(): void {
    this.security.permissions = { ...this.base, ...this.saved };
  }

  /** Why a list cannot be taken; null when it can. `air` says that the order to arm and transmit may be touched. */
  private problem(action: Action, roles: Role[], air: boolean): string | null {
    if (action === "administer" || action === "factory") return "fixed";
    if (!air && AIR_ACTIONS.includes(action)) return "air_locked";
    if (action === "inhibit" && !this.base.inhibit.every((role) => roles.includes(role))) return "mute_cannot_be_taken";
    if (action === "read" && this.base.read.includes("administrator") && !roles.includes("administrator")) return "administrator_must_read";
    return null;
  }

  /** The actions no client can change now. */
  locked(): Action[] {
    const { enabled, air } = this.settings();
    if (!enabled || this.file === null) return [...ACTIONS];
    return ACTIONS.filter((action) => action === "administer" || action === "factory" || (!air && AIR_ACTIONS.includes(action)));
  }

  view() {
    const { enabled, air } = this.settings();
    return {
      editable: enabled && this.file !== null,
      air_editable: enabled && air && this.file !== null,
      locked: this.locked(),
      /** The actions whose list is not that of the security file. */
      changed: ACTIONS.filter((action) => this.saved[action] !== undefined),
      security_file: Object.fromEntries(ACTIONS.map((action) => [action, [...this.base[action]]])),
    };
  }

  /** All of the changes or none; null takes an action back to the list of the security file. */
  change(changes: unknown): RoleChange[] {
    const { enabled, air } = this.settings();
    if (!enabled) throw new ApiError("INVALID_STATE", "Changing roles from a client is switched off.", { reason: "feature_off", feature: "roles_edit" });
    if (this.file === null) throw new ApiError("INVALID_STATE", "There is no data folder.", { reason: "no_data_folder" });
    if (!isObject(changes) || Object.keys(changes).length === 0 || Object.keys(changes).length > ACTIONS.length) {
      throw refused("permissions", "wrong_type");
    }
    const next: Lists = { ...this.saved };
    const done: RoleChange[] = [];
    for (const [name, value] of Object.entries(changes)) {
      if (!ACTIONS.includes(name as Action)) throw refused(name.slice(0, 64), "unknown_action");
      const action = name as Action;
      const list = value === null ? [...this.base[action]] : rolesOf(value);
      if (list === null) throw refused(action, "unknown_role");
      const from = [...this.security.permissions[action]];
      // Going back to the security file is a change too, and needs the same switches.
      const wrong = this.problem(action, list, air);
      if (wrong !== null) throw refused(action, wrong);
      if (value === null) delete next[action];
      else next[action] = list;
      done.push({ action, from, to: list });
    }
    this.write(next);
    return done;
  }

  private write(next: Lists): void {
    this.file?.write({ version: 1, permissions: next });
    this.saved = next;
    this.apply();
  }

  /** What a backup carries; undefined when nothing was changed from a client. */
  document(): { version: 1; permissions: Lists } | undefined {
    return Object.keys(this.saved).length === 0 ? undefined : { version: 1, permissions: { ...this.saved } };
  }

  /** The lists of a backup, under the same switches as a change. Returns the names of what was left out. */
  restore(permissions: Readonly<Record<string, unknown>>): string[] {
    const { enabled, air } = this.settings();
    const next: Lists = { ...this.saved };
    const left: string[] = [];
    for (const [name, value] of Object.entries(permissions)) {
      const list = rolesOf(value);
      if (enabled && this.file !== null && ACTIONS.includes(name as Action) && list !== null && this.problem(name as Action, list, air) === null) {
        next[name as Action] = list;
      } else left.push(`roles.${name.slice(0, 32)}`);
    }
    if (enabled && this.file !== null) this.write(next);
    return left;
  }
}
