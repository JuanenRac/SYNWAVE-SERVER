// =============================================================================
// SYNWAVE - src/nodes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The nodes (modules) of the unit: which ones answer, which ones an
// administrator has enrolled and how each of them is. The nodes are simulated.
// The registry is given a clock, a source of announcements and a way to announce
// events, and nothing else: enrolling a node cannot arm, enable or mute the
// transmitter.
import can from "../schemas/catalog/can.json" with { type: "json" };
import { refuse } from "./accounts.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const NODE_KINDS = ["power_amplifier", "power_supply", "fan_board"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/**
 * `discovered`: answers and is not enrolled. `online`: enrolled and well. `silent`: enrolled and not heard. `fault`: it says
 * something is wrong. `replaced`: another unit answers at that place. `conflict`: two units answer at the same place.
 */
export const NODE_STATUSES = ["discovered", "online", "silent", "fault", "replaced", "conflict"] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];

/** The alarm numbers of the bus that have a meaning; any other is reported as unknown, never dropped. */
const KNOWN_ALARMS: ReadonlySet<number> = new Set(can.alarms.map((alarm) => alarm.code));
const ALARMS_MAX = 16;

export const ENROLLED_MAX = 64;
const HEARD_MAX = 128;

/** What a node says about itself. `node_id` is its place in the unit; `fingerprint` tells one board from another. */
export interface Announcement {
  node_id: string;
  kind: NodeKind;
  fingerprint: string;
  firmware: string;
  fault: boolean;
  /** The numbers of the alarms the node is sending now (catalog of the bus, can.json). */
  alarms?: number[];
}

export interface NodeSource {
  /** The announcements of the nodes that are answering now. */
  poll(): Announcement[];
}

export interface Enrolled {
  node_id: string;
  kind: NodeKind;
  fingerprint: string;
  enrolled_at: string;
  enrolled_by: string;
}

export interface NodeView {
  node_id: string;
  kind: NodeKind;
  fingerprint: string;
  status: NodeStatus;
  enrolled: boolean;
  firmware: string | null;
  last_seen_age_ms: number | null;
  /** The fingerprints answering now, when they are not just the enrolled one. */
  answering?: string[];
  enrolled_at?: string;
  enrolled_by?: string;
}

export interface NodeDocument {
  version: 1;
  nodes: Enrolled[];
}

const NODE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const FINGERPRINT = /^[0-9a-f]{8,64}$/;

/** A pretend set of nodes; a test or a bench changes `units` to take one away, swap it or make it fail. */
export class SimulatedNodes implements NodeSource {
  units: Announcement[] = [
    { node_id: "pa-1", kind: "power_amplifier", fingerprint: "5157000000a1", firmware: "sim-1", fault: false },
    { node_id: "pa-2", kind: "power_amplifier", fingerprint: "5157000000a2", firmware: "sim-1", fault: false },
    { node_id: "supply-1", kind: "power_supply", fingerprint: "5157000000b1", firmware: "sim-1", fault: false },
    { node_id: "fans-1", kind: "fan_board", fingerprint: "5157000000c1", firmware: "sim-1", fault: false },
  ];

  poll(): Announcement[] {
    return this.units.map((unit) => ({ ...unit }));
  }
}

/** A saved document that is not understood is refused whole. */
export function parseNodeDocument(value: unknown): NodeDocument {
  const bad = () => new Error("the saved nodes are not understood");
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.nodes) || value.nodes.length > ENROLLED_MAX) throw bad();
  const seen = new Set<string>();
  const nodes = value.nodes.map((entry: unknown): Enrolled => {
    if (!isObject(entry)) throw bad();
    const { node_id, kind, fingerprint, enrolled_at, enrolled_by } = entry;
    if (typeof node_id !== "string" || !NODE_ID.test(node_id) || seen.has(node_id) || !NODE_KINDS.includes(kind as NodeKind) ||
      typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint) || typeof enrolled_at !== "string" || typeof enrolled_by !== "string") {
      throw bad();
    }
    seen.add(node_id);
    return { node_id, kind: kind as NodeKind, fingerprint, enrolled_at, enrolled_by };
  });
  return { version: 1, nodes };
}

type Announce = (type: "NODE_ENROLLED" | "NODE_REMOVED" | "NODE_STATUS", severity: "INFO" | "WARNING", payload: Record<string, unknown>) => void;

export class NodeRegistry {
  saveFailed = false;
  /** True when there was a saved document and it could not be used; the file is kept aside. */
  readonly loadFailed: boolean = false;
  private readonly enrolled = new Map<string, Enrolled>();
  /** Last announcement of each unit, by place and fingerprint. */
  private readonly heard = new Map<string, { unit: Announcement; at: number }>();
  /** The status of each enrolled node at the last look, to tell of changes. */
  private readonly last = new Map<string, NodeStatus>();
  /** The unknown alarm numbers in the last answer of each place; a silent node keeps what it said. */
  private readonly unknown = new Map<string, ReadonlySet<number>>();
  private readonly clock: Clock;
  private readonly source: NodeSource;
  private readonly freshMs: number;
  private readonly file: JsonFile | null;
  private readonly announce: Announce;

  constructor(clock: Clock, source: NodeSource, freshMs: number, dataDir: string, announce: Announce) {
    this.clock = clock;
    this.source = source;
    this.freshMs = freshMs;
    this.announce = announce;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "nodes.json");
    if (this.file === null) return;
    try {
      const document = this.file.read();
      if (document !== null) for (const node of parseNodeDocument(document).nodes) this.enrolled.set(node.node_id, node);
    } catch (error) {
      console.error("the saved nodes cannot be used:", (error as Error).message);
      this.file.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  /** Takes in what is answering now and announces what changed for the enrolled nodes. */
  tick(): void {
    const now = this.clock.mono();
    const said = new Map<string, Set<number>>();
    for (const unit of this.source.poll()) {
      const key = `${unit.node_id} ${unit.fingerprint}`;
      if (!NODE_ID.test(unit.node_id) || !FINGERPRINT.test(unit.fingerprint) || !NODE_KINDS.includes(unit.kind)) continue;
      if (this.heard.has(key) || this.heard.size < HEARD_MAX) this.heard.set(key, { unit, at: now });
      const numbers = said.get(unit.node_id) ?? new Set<number>();
      said.set(unit.node_id, numbers);
      for (const number of unit.alarms ?? []) {
        if (numbers.size < ALARMS_MAX && Number.isInteger(number) && number >= 0 && number <= 0xffff && !KNOWN_ALARMS.has(number)) numbers.add(number);
      }
    }
    for (const [nodeId, numbers] of said) {
      if (this.unknown.has(nodeId) || this.unknown.size < HEARD_MAX) this.unknown.set(nodeId, numbers);
    }
    for (const [key, entry] of this.heard) {
      // Kept while somebody may still want to know when it was last heard; an enrolled unit keeps that.
      if (now - entry.at > this.freshMs && this.enrolled.get(entry.unit.node_id)?.fingerprint !== entry.unit.fingerprint) this.heard.delete(key);
    }
    for (const node of this.enrolled.values()) {
      const status = this.statusOf(node);
      const before = this.last.get(node.node_id);
      this.last.set(node.node_id, status);
      // At the first look only what is wrong is worth telling.
      if (status === before || (before === undefined && status === "online")) continue;
      this.announce("NODE_STATUS", status === "online" ? "INFO" : "WARNING", { node_id: node.node_id, status });
    }
  }

  /** The unknown alarm numbers of each place that has answered since the start. */
  unknownAlarms(): ReadonlyMap<string, ReadonlySet<number>> {
    return this.unknown;
  }

  /** The units answering at a place now. */
  private answering(nodeId: string): { unit: Announcement; at: number }[] {
    const now = this.clock.mono();
    return [...this.heard.values()].filter((entry) => entry.unit.node_id === nodeId && now - entry.at <= this.freshMs);
  }

  private statusOf(node: Enrolled): NodeStatus {
    const units = this.answering(node.node_id);
    if (units.length === 0) return "silent";
    if (units.length > 1) return "conflict";
    const { unit } = units[0]!;
    if (unit.fingerprint !== node.fingerprint || unit.kind !== node.kind) return "replaced";
    return unit.fault ? "fault" : "online";
  }

  /** Enrolled nodes first, then those that answer and are not enrolled; each list by place. */
  view(): { simulated: true; nodes: NodeView[] } {
    const now = this.clock.mono();
    const byId = (a: { node_id: string }, b: { node_id: string }) => a.node_id.localeCompare(b.node_id);
    const nodes: NodeView[] = [...this.enrolled.values()].sort(byId).map((node) => {
      const status = this.statusOf(node);
      const own = this.heard.get(`${node.node_id} ${node.fingerprint}`);
      return {
        ...node,
        status,
        enrolled: true,
        firmware: own?.unit.firmware ?? null,
        last_seen_age_ms: own === undefined ? null : Math.round(now - own.at),
        ...(status === "replaced" || status === "conflict" ? { answering: this.answering(node.node_id).map((entry) => entry.unit.fingerprint).sort() } : {}),
      };
    });
    const others = [...new Set([...this.heard.values()].map((entry) => entry.unit.node_id))].filter((id) => !this.enrolled.has(id)).sort();
    for (const id of others) {
      const units = this.answering(id);
      if (units.length === 0) continue;
      const { unit, at } = units[0]!;
      nodes.push({
        node_id: id, kind: unit.kind, fingerprint: unit.fingerprint, status: units.length > 1 ? "conflict" : "discovered", enrolled: false,
        firmware: unit.firmware, last_seen_age_ms: Math.round(now - at),
        ...(units.length > 1 ? { answering: units.map((entry) => entry.unit.fingerprint).sort() } : {}),
      });
    }
    return { simulated: true, nodes };
  }

  /** The authorised person names the unit seen, so that another one that took its place meanwhile is not enrolled. */
  enrol(nodeId: string, fingerprint: unknown, actor: string): void {
    this.tick();
    if (this.enrolled.has(nodeId)) throw refuse("INVALID_STATE", "already_enrolled");
    const units = this.answering(nodeId);
    if (units.length === 0) throw new ApiError("NOT_FOUND");
    if (units.length > 1) throw refuse("INVALID_STATE", "address_conflict");
    const { unit } = units[0]!;
    if (fingerprint !== unit.fingerprint) throw refuse("INVALID_STATE", "fingerprint_mismatch");
    if (this.enrolled.size >= ENROLLED_MAX) throw new ApiError("RESOURCE_EXHAUSTED");
    this.enrolled.set(nodeId, {
      node_id: nodeId, kind: unit.kind, fingerprint: unit.fingerprint, enrolled_at: this.clock.wall().toISOString(), enrolled_by: actor,
    });
    this.save();
    this.announce("NODE_ENROLLED", "INFO", { node_id: nodeId, actor });
    this.tick();
  }

  remove(nodeId: string, actor: string): void {
    if (!this.enrolled.delete(nodeId)) throw new ApiError("NOT_FOUND");
    this.last.delete(nodeId);
    this.save();
    this.announce("NODE_REMOVED", "INFO", { node_id: nodeId, actor });
  }

  document(): NodeDocument {
    return { version: 1, nodes: [...this.enrolled.values()].map((node) => ({ ...node })) };
  }

  restore(document: NodeDocument): void {
    this.enrolled.clear();
    this.last.clear();
    for (const node of document.nodes) this.enrolled.set(node.node_id, { ...node });
    this.save();
    this.tick();
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the nodes cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }
}
