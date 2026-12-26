// =============================================================================
// SYNWAVE - src/backup.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A backup is one small file, always encrypted: AES-256-GCM with a key made
// from a passphrase (scrypt). It holds the configuration, the alarms, the audit,
// the users, their preferences, and the server settings and roles changed from a client. It
// does not hold the security file, the key file or sessions.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { derive, parseUser, refuse, type Accounts, type ExportedUser } from "./accounts.ts";
import { parseInputsDocument, type InputsDocument } from "./inputs.ts";
import { parseNodeDocument, type NodeDocument } from "./nodes.ts";
import { parseRfDocument, type RfDocument } from "./rfAlarms.ts";
import { parsePreferencesDocument, type PreferencesDocument } from "./preferences.ts";
import { parseStationSwitchesDocument, type StationSwitchesDocument } from "./stationSwitches.ts";
import { parseProcessorDocument, type ProcessorDocument } from "./processor.ts";
import { parseGridDocument, type GridDocument } from "./grid.ts";
import { parseProgrammeDocument, type ProgrammeDocument } from "./programme/service.ts";
import { parseRdsDocument, type RdsDocument } from "./rds.ts";
import { isObject } from "./schema.ts";
import { parseState } from "./state.ts";
import type { System } from "./system.ts";

export const PASSPHRASE_MIN = 12;
const FORMAT = "synwave-backup";

export interface BackupDocument {
  format: typeof FORMAT;
  version: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

function passphraseOf(value: unknown): string {
  if (typeof value !== "string" || value.length < PASSPHRASE_MIN || value.length > 256) throw refuse("INVALID_SCHEMA", "weak_passphrase");
  return value;
}

export async function makeBackup(system: System, accounts: Accounts, passphrase: unknown): Promise<BackupDocument> {
  const secret = passphraseOf(passphrase);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derive(secret, salt);
  const plain = JSON.stringify({ state: system.savedState(), users: accounts.exportUsers(), programme: system.programme.document(), grid: system.grid.document(), rds: system.rds.document(), nodes: system.nodes.document(), inputs: system.inputs.document(), preferences: system.preferences.document(), stationSwitches: system.stationSwitches.document(), processor: system.processor.document(), rfAlarms: system.analyzer.alarms.document(), serverSettings: system.serverSettings?.document() ?? undefined, roles: system.roles?.document() });
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(`${FORMAT}/1`));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { format: FORMAT, version: 1, salt: salt.toString("hex"), iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("base64") };
}

/** Opens a backup and checks everything in it; nothing is changed. */
export async function readBackup(passphrase: unknown, document: unknown) {
  const secret = passphraseOf(passphrase);
  if (!isObject(document) || document.format !== FORMAT || document.version !== 1 ||
    !["salt", "iv", "tag", "data"].every((key) => typeof document[key] === "string")) throw refuse("INVALID_SCHEMA", "bad_backup");
  const { salt, iv, tag, data } = document as unknown as BackupDocument;
  const key = await derive(secret, Buffer.from(salt, "hex"));
  let content: unknown;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`${FORMAT}/1`)).setAuthTag(Buffer.from(tag, "hex"));
    content = JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8"));
  } catch {
    throw refuse("INVALID_SCHEMA", "wrong_passphrase");
  }
  let state;
  let users: ExportedUser[];
  // A backup made before there was a timetable leaves the one in force.
  let programme: ProgrammeDocument | null = null;
  // A backup made before there was a grid leaves the one in force.
  let grid: GridDocument | null = null;
  let rds: RdsDocument | null = null;
  let nodes: NodeDocument | null = null;
  let inputs: InputsDocument | null = null;
  let preferences: PreferencesDocument | null = null;
  let stationSwitches: StationSwitchesDocument | null = null;
  let processor: ProcessorDocument | null = null;
  let rfAlarms: RfDocument | null = null;
  let serverSettings: Record<string, unknown> | null = null;
  let roles: Record<string, unknown> | null = null;
  try {
    const parts = content as { state: unknown; users: unknown[]; programme?: unknown; grid?: unknown; rds?: unknown; nodes?: unknown; inputs?: unknown; preferences?: unknown; stationSwitches?: unknown; processor?: unknown; rfAlarms?: unknown; serverSettings?: unknown; roles?: unknown };
    state = parseState(parts.state);
    users = parts.users.map(parseUser);
    if (parts.programme !== undefined) programme = parseProgrammeDocument(parts.programme);
    if (parts.grid !== undefined) grid = parseGridDocument(parts.grid);
    if (parts.rds !== undefined) rds = parseRdsDocument(parts.rds);
    if (parts.nodes !== undefined) nodes = parseNodeDocument(parts.nodes);
    if (parts.inputs !== undefined) inputs = parseInputsDocument(parts.inputs);
    if (parts.preferences !== undefined) preferences = parsePreferencesDocument(parts.preferences);
    if (parts.stationSwitches !== undefined) stationSwitches = parseStationSwitchesDocument(parts.stationSwitches);
    if (parts.processor !== undefined) processor = parseProcessorDocument(parts.processor);
    if (parts.rfAlarms !== undefined) rfAlarms = parseRfDocument(parts.rfAlarms);
    if (parts.serverSettings !== undefined) {
      const saved = parts.serverSettings;
      if (!isObject(saved) || saved.version !== 1 || !isObject(saved.values)) throw new Error("not server settings");
      serverSettings = saved.values;
    }
    if (parts.roles !== undefined) {
      const saved = parts.roles;
      if (!isObject(saved) || saved.version !== 1 || !isObject(saved.permissions)) throw new Error("not roles");
      roles = saved.permissions;
    }
  } catch {
    throw refuse("INVALID_SCHEMA", "bad_backup");
  }
  return { state, users, programme, grid, rds, nodes, inputs, preferences, stationSwitches, processor, rfAlarms, serverSettings, roles };
}

/**
 * All or nothing: everything is read and checked before anything changes. `tokenAdministrator` says whether the security
 * file has an administrator; without one the backup has to bring an enabled administrator, or nobody could manage the users.
 * Returns the server settings of the backup that this installation cannot take.
 */
export async function restoreBackup(system: System, accounts: Accounts, passphrase: unknown, document: unknown, tokenAdministrator: boolean): Promise<string[]> {
  const { state, users, programme, grid, rds, nodes, inputs, preferences, stationSwitches, processor, rfAlarms, serverSettings, roles } = await readBackup(passphrase, document);
  if (!tokenAdministrator && !users.some((user) => user.role === "administrator" && !user.disabled)) {
    throw refuse("INVALID_STATE", "no_administrator");
  }
  const takeUsers = accounts.prepareImport(users);
  system.restoreBackup(state);
  if (programme !== null) system.programme.restore(programme);
  if (grid !== null) system.grid.restore(grid);
  if (rds !== null) system.rds.restore(rds);
  if (nodes !== null) system.nodes.restore(nodes);
  if (inputs !== null) system.inputs.restore(inputs);
  if (preferences !== null) system.preferences.restore(preferences);
  if (stationSwitches !== null) system.stationSwitches.restore(stationSwitches);
  if (processor !== null) system.processor.restore(processor);
  if (rfAlarms !== null) system.analyzer.alarms.restore(rfAlarms);
  takeUsers();
  const left = serverSettings === null ? [] : (system.serverSettings?.restore(serverSettings) ?? Object.keys(serverSettings));
  return roles === null ? left : [...left, ...(system.roles?.restore(roles) ?? Object.keys(roles).map((name) => `roles.${name}`))];
}
