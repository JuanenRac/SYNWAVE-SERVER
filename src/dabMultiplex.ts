// =============================================================================
// SYNWAVE - src/dabMultiplex.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Handing a multiplex configuration to the DAB chain service of this computer.
// The server writes one request file; the service (synwave_chain.py) reads it,
// checks the text with the multiplexer, tries it, keeps the one before when it
// does not run, and says so in its statistics file. Off until both files are
// named. Software on a computer: nothing is transmitted.
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readDabApply, readBounded, type ChainApply, type ChainLink, type DabChainConfig } from "./dabChain.ts";
import { OPTIONAL_FIELDS, sourcesProblem } from "./chainSources.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";

export const MULTIPLEX_MAX = 64 * 1024;
export const NETWORK_MAX = 16 * 1024;
/** The service does not act on a request older than this, and neither is it waited for. */
export const REQUEST_LIFE_MS = 60_000;

export type MultiplexAction = "apply" | "revert";

export interface MultiplexView {
  enabled: boolean;
  origin: "SIMULATED";
  link: ChainLink | null;
  state: ChainApply["state"] | "pending" | "no_answer" | null;
  action: MultiplexAction | null;
  request_id: string | null;
  detail: string | null;
  revision: string | null;
  can_apply: boolean;
  can_revert: boolean;
  takes_network: boolean;
  takes_sources: boolean;
  /** Optional fields of a source the service takes (psy_model, resample, input_rate); left out when it takes none. */
  source_fields?: string[];
}

/** The sections of multiplex.conf of SYNWAVE-MUX (docs/SIGNALLING.md): the organisation and the signalling. */
const SECTION = /^\[(?:ensemble|subchannel +([0-9]{1,2})|service +[0-9A-Fa-f]{1,8}|component +[0-9A-Fa-f]{1,8} +[0-9]{1,2}|linkage +[0-9A-Fa-f]{1,3}|frequency +(?:dab|fm|drm|amss) +[0-9A-Fa-f]{1,6}|other_service +[0-9A-Fa-f]{1,8}|change +[0-9A-Fa-f]{1,8} +[0-9]{1,2})\]$/;

/** Why the text is not handed over, or null. The multiplexer makes the real check; this one keeps out what cannot be one. */
export function multiplexProblem(text: unknown): string | null {
  if (typeof text !== "string" || text === "") return "multiplex must be the text of multiplex.conf.";
  if (Buffer.byteLength(text, "utf8") > MULTIPLEX_MAX) return `The configuration is larger than ${MULTIPLEX_MAX} bytes.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) || /\p{Surrogate}/u.test(text)) return "The configuration holds a control character.";
  let section = "";
  let ensembles = 0;
  const subchannels = new Set<number>();
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    const where = `Line ${index + 1}: `;
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const found = SECTION.exec(line);
      if (found === null) return `${where}unknown section.`;
      section = line;
      if (line === "[ensemble]") ensembles += 1;
      if (found[1] !== undefined) {
        const id = Number(found[1]);
        if (id > 63 || subchannels.has(id)) return `${where}a sub-channel number from 0 to 63, used once.`;
        subchannels.add(id);
      }
    } else if (section === "" || !/^[a-z_]+ *=/.test(line)) {
      return `${where}expected key = value inside a section.`;
    }
  }
  if (ensembles !== 1) return "There is one [ensemble] section.";
  return subchannels.size === 0 ? "There is no sub-channel." : null;
}

const NETWORK_FIELDS = ["zmq_enabled", "watch_multiplex", "inputs", "destinations"];
const INPUTS_MAX = 64;
const DESTINATIONS_MAX = 16;

/** Why network settings are not handed over, or null. Only the shape: the chain service checks every value. */
export function networkProblem(value: unknown): string | null {
  if (!isObject(value) || !Object.keys(value).every((name) => NETWORK_FIELDS.includes(name))) return `network is an object with ${NETWORK_FIELDS.join(", ")}.`;
  for (const name of ["zmq_enabled", "watch_multiplex"]) {
    if (name in value && typeof value[name] !== "boolean") return `network.${name}: true or false.`;
  }
  for (const [name, most] of [["inputs", INPUTS_MAX], ["destinations", DESTINATIONS_MAX]] as const) {
    const list = value[name];
    if (list !== undefined && !(Array.isArray(list) && list.length <= most && list.every(isObject))) return `network.${name}: at most ${most} objects.`;
  }
  return Buffer.byteLength(JSON.stringify(value), "utf8") > NETWORK_MAX ? "network is too large." : null;
}

interface Sent {
  request_id: string;
  action: MultiplexAction;
  created: number;
}

/** The request in the file the server writes, so that a restart of the server does not forget what it asked. */
function lastSent(file: string): Sent | null {
  try {
    const raw = readBounded(file);
    const value: unknown = raw === null ? null : JSON.parse(raw);
    if (!isObject(value) || typeof value.request_id !== "string" || (value.action !== "apply" && value.action !== "revert")) return null;
    const created = Date.parse(String(value.created));
    return Number.isNaN(created) ? null : { request_id: value.request_id, action: value.action, created };
  } catch {
    return null;
  }
}

export class DabMultiplex {
  constructor(private readonly chain: DabChainConfig, private readonly clock: Clock) {}

  view(): MultiplexView {
    const nothing: MultiplexView = {
      enabled: false, origin: "SIMULATED", link: null, state: null, action: null, request_id: null, detail: null,
      revision: null, can_apply: false, can_revert: false, takes_network: false, takes_sources: false,
    };
    if (this.chain.applyFile === "") return nothing;
    const { link, apply } = readDabApply(this.chain, this.clock);
    const sent = lastSent(this.chain.applyFile);
    const view: MultiplexView = {
      ...nothing, enabled: true, link,
      ...(apply === null ? {} : { state: apply.state, action: apply.action, request_id: apply.request_id, detail: apply.detail || null, revision: apply.revision }),
    };
    if (sent !== null && sent.request_id !== apply?.request_id) {
      const waiting = this.clock.wall().getTime() - sent.created <= REQUEST_LIFE_MS;
      Object.assign(view, { state: waiting ? "pending" : "no_answer", action: sent.action, request_id: sent.request_id, detail: null });
    }
    view.can_apply = apply !== null && view.state !== "pending" && view.state !== "applying";
    view.can_revert = view.can_apply && apply?.can_revert === true;
    view.takes_network = apply?.takes_network === true;
    view.takes_sources = apply?.takes_sources === true;
    if (apply !== null && apply.source_fields.length > 0) view.source_fields = apply.source_fields;
    return view;
  }

  /** Writes the request; the answer is the view, pending until the service says otherwise. */
  send(action: MultiplexAction, confirm: unknown, text?: unknown, network?: unknown, sources?: unknown): MultiplexView {
    const refuse = (reason: string, message: string) => new ApiError("INVALID_STATE", message, { reason });
    if (action === "apply") {
      // With network settings or sources the multiplex may be left out: the one in use stays.
      const alone = text === undefined && (network !== undefined || sources !== undefined);
      const problem = (alone ? null : multiplexProblem(text)) ?? (network === undefined ? null : networkProblem(network))
        ?? (sources === undefined ? null : sourcesProblem(sources));
      if (problem !== null) throw new ApiError("INVALID_SCHEMA", problem, { reason: "multiplex_not_accepted" });
    }
    if (confirm !== true) throw refuse("confirmation_required", "Applying a multiplex needs a confirmation.");
    const now = this.view();
    if (!now.enabled) throw refuse("apply_not_enabled", "The server is not set up to apply a multiplex.");
    if (now.state === "pending" || now.state === "applying") throw refuse("request_pending", "Another configuration is being applied.");
    if (!now.can_apply) throw refuse("chain_not_reporting", "The DAB chain service is not running or does not take configurations.");
    if (action === "apply" && network !== undefined && !now.takes_network) throw refuse("network_not_taken", "The DAB chain service does not take network settings.");
    if (action === "apply" && sources !== undefined && !now.takes_sources) throw refuse("sources_not_taken", "The DAB chain service does not take audio sources.");
    for (const item of action === "apply" && Array.isArray(sources) ? sources as Record<string, unknown>[] : []) {
      const field = OPTIONAL_FIELDS.find((name) => item[name] !== undefined && !now.source_fields?.includes(name));
      if (field !== undefined) throw new ApiError("INVALID_STATE", `The DAB chain service does not take ${field}.`, { reason: "source_field_not_taken", field });
    }
    if (action === "revert" && !now.can_revert) throw refuse("nothing_to_revert", "There is no earlier configuration.");
    const request = {
      service: "synwave-apply", schema_version: "1.0", request_id: randomUUID(), action, created: this.clock.wall().toISOString(),
      ...(action === "apply" && text !== undefined ? { multiplex: text as string } : {}),
      ...(action === "apply" && network !== undefined ? { network } : {}),
      ...(action === "apply" && sources !== undefined ? { sources } : {}),
    };
    // Whole or not at all: the service never reads half a file.
    const temporary = `${this.chain.applyFile}.tmp`;
    try {
      rmSync(temporary, { force: true });
      writeFileSync(temporary, `${JSON.stringify(request)}\n`, { flag: "wx" });
      chmodSync(temporary, 0o644); // the service runs as another user
      renameSync(temporary, this.chain.applyFile);
    } catch (error) {
      console.error("the multiplex request cannot be written:", (error as Error).message);
      throw new ApiError("INTERNAL_FAULT", "The request cannot be written.");
    }
    return this.view();
  }
}
