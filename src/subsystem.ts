// =============================================================================
// SYNWAVE - src/subsystem.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Who the server asks about the RF and tells to mute: the simulator, or the
// supervisor of SYNWAVE-CONTROL through its local socket. The other figures of the
// unit still come from the simulator. The mute takes the RF off and is the only
// order repeated. "arm" and "activate" go to the supervisor of SYNWAVE-CONTROL
// only when the server has them switched on: each is sent once, for one request of
// a person, and never again. Without a fresh answer every reading is unknown.
// The loads it switched off and the hours of its fans are given as readings in place
// of the pretend ones, and its notices raise the alarms of the same codes. It
// keeps the ceiling of the output level: the one of a person is sent to it once,
// and what it says it holds is the only one shown.
import { createConnection } from "node:net";
import { CANONICAL_STATES, muteConfirmation, TX_CONDITIONS, type CanonicalState, type TxCondition } from "./contract.ts";
import type { Reading } from "./plant.ts";
import type { Clock } from "./simulator.ts";

export interface MuteReadings {
  command_mute: boolean | null;
  rf_permit: boolean | null;
  rf_silent: boolean | null;
}

export interface Subsystem {
  /** Readings asked up to now carry this number or a lower one. */
  mark(): number;
  /** The number of the latest reading held. */
  readingNumber(): number;
  muteReadings(): MuteReadings;
  muteConfirmed(): boolean | null;
  disarmed(): boolean | null;
  orderMute(): void;
}

/** One answer of the supervisor to state.get. */
export interface SupervisorState extends MuteReadings {
  state: CanonicalState;
  rf_requested: boolean;
  fault: string;
  /** The conditions it reads as not met; null when it does not say. */
  blockers: TxCondition[] | null;
  /** true only when it says that it is a simulation. */
  simulated: boolean;
  service: SupervisorService;
  /** The ceiling of the output level it holds, in dBm; null: none; absent: it does not say. */
  level_ceiling?: number | null;
}

/** The service loads and fans as the supervisor says them; null for what it does not say. */
export interface SupervisorService {
  /** 0 none, 1 the service USB, 2 the USB and the front LEDs. */
  load_shed: number | null;
  service_usb: boolean | null;
  front_leds: boolean | null;
  /** Whole hours of each fan; null for one that cannot be read, and for the list when it is not said. */
  fan_hours: (number | null)[] | null;
  fan_test: string | null;
  fans_saved: boolean | null;
  alarms: string[] | null;
}

/** By their position, the value of the quantity supply.load_shed. */
const SHED_LEVELS = ["NONE", "USB_SERVICE", "USB_SERVICE_AND_LEDS"];
const FAN_TESTS = ["never_run", "running", "passed", "failed", "skipped"];
const FANS_MAX = 16;
const UNKNOWN_SERVICE: SupervisorService = {
  load_shed: null, service_usb: null, front_leds: null, fan_hours: null, fan_test: null, fans_saved: null, alarms: null,
};

function serviceOf(value: Record<string, unknown>): SupervisorService {
  const flag = (item: unknown) => (typeof item === "boolean" ? item : null);
  const level = SHED_LEVELS.indexOf(value.load_shed as string);
  const hours = (item: unknown) => (typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 1_000_000 ? item : null);
  return {
    load_shed: level < 0 ? null : level,
    service_usb: flag(value.service_usb),
    front_leds: flag(value.front_leds),
    fan_hours: Array.isArray(value.fan_hours) && value.fan_hours.length <= FANS_MAX ? value.fan_hours.map(hours) : null,
    fan_test: FAN_TESTS.find((item) => item === value.fan_test) ?? null,
    fans_saved: flag(value.fans_saved),
    alarms: typeof value.alarms === "string" ? value.alarms.split(" ").filter(Boolean) : null,
  };
}

/** What the supervisor answered to an order towards the air; null: no whole answer in time. */
export type OrderAnswer = { armId: number; expiresInMs: number } | { done: true } | { refused: string } | null;

export function parseOrder(line: string | null): OrderAnswer {
  if (line === null) return null;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || value.v !== 1) return null;
  if (value.status === "rejected") return { refused: typeof value.reason === "string" ? value.reason.slice(0, 256) : "" };
  if (value.status !== "completed") return null;
  const { arm_id: armId, expires_in_ms: expiresInMs } = value;
  if (typeof armId === "number" && typeof expiresInMs === "number" && armId > 0 && expiresInMs > 0) return { armId, expiresInMs };
  return { done: true };
}

const REPLY_MAX = 4096;

/** null unless the line is a complete state answer of version 1. */
export function parseState(line: string): SupervisorState | null {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || value.v !== 1 || value.status !== "completed") return null;
  const state = CANONICAL_STATES.find((item) => item === value.state);
  if (state === undefined || typeof value.rf_requested !== "boolean" || typeof value.fault !== "string") return null;
  const reading = (item: unknown) => (typeof item === "boolean" ? item : null);
  const ceiling = value.level_ceiling_dbm;
  return {
    ...(ceiling === null || (typeof ceiling === "number" && Number.isFinite(ceiling)) ? { level_ceiling: ceiling } : {}),
    state, rf_requested: value.rf_requested, fault: value.fault,
    command_mute: reading(value.command_mute), rf_permit: reading(value.rf_permit), rf_silent: reading(value.rf_silent),
    blockers: typeof value.blockers === "string" ? TX_CONDITIONS.filter((item) => (value.blockers as string).split(" ").includes(item)) : null,
    simulated: value.simulated === true,
    service: serviceOf(value),
  };
}

/** One line out, one line back, one connection for each; null when there is no whole answer in time. */
export function exchange(path: string, request: object, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let reply = "";
    const socket = createConnection(path);
    const done = (line: string | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(line);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      reply += chunk;
      const end = reply.indexOf("\n");
      if (end >= 0) done(reply.slice(0, end));
      else if (reply.length > REPLY_MAX) done(null);
    });
    socket.on("error", () => done(null));
    socket.on("close", () => done(null));
  });
}

export class SupervisorLink implements Subsystem {
  /** Called when a new reading has arrived. */
  onReading: () => void = () => {};
  private readonly path: string;
  private readonly clock: Clock;
  private readonly freshnessMs: number;
  private readonly startedAt: number;
  private sent = 0;
  private held = 0;
  private heldAt: number | null = null;
  private last: SupervisorState | null = null;
  private asking: Promise<void> | null = null;
  private muting: Promise<void> | null = null;
  private readonly ordering = new Set<Promise<void>>();
  /** The most fans it has spoken of, so that an unknown one does not disappear. */
  private fans = 0;

  constructor(path: string, clock: Clock, freshnessMs: number) {
    this.path = path;
    this.clock = clock;
    this.freshnessMs = freshnessMs;
    this.startedAt = clock.mono();
  }

  private current(): SupervisorState | null {
    return this.heldAt !== null && this.clock.mono() - this.heldAt <= this.freshnessMs ? this.last : null;
  }

  /** No answer for longer than a reading stays fresh, also from the start. */
  lost(): boolean {
    return this.clock.mono() - (this.heldAt ?? this.startedAt) > this.freshnessMs;
  }

  mark(): number {
    return this.sent;
  }

  readingNumber(): number {
    return this.held;
  }

  state(): CanonicalState | null {
    return this.current()?.state ?? null;
  }

  /** The cause latched in the supervisor, "" without one, null without a fresh reading. */
  fault(): string | null {
    return this.current()?.fault ?? null;
  }

  /** The conditions the supervisor reads as not met; null without a fresh reading that names them. */
  blockers(): TxCondition[] | null {
    return this.current()?.blockers ?? null;
  }

  /** True only with a fresh reading of a supervisor that says it is simulated. */
  simulated(): boolean {
    return this.current()?.simulated === true;
  }

  /** What it says of its loads and fans; every figure null without a fresh reading. */
  service(): SupervisorService {
    return this.current()?.service ?? UNKNOWN_SERVICE;
  }

  /** The ceiling it holds; null: none; undefined without a fresh reading that says it. */
  ceiling(): number | null | undefined {
    return this.current()?.level_ceiling;
  }

  /** For the answer of the telemetry: the figures that are not readings of the catalog. */
  serviceView() {
    const { service_usb, front_leds, fan_test, fans_saved, alarms } = this.service();
    const origin = this.current()?.simulated === true ? "SIMULATED" as const : null;
    return { origin, service_usb, front_leds, fan_test, fans_saved, alarms };
  }

  /**
   * The readings with those of the loads switched off, of the fan hours and of the ceiling taken from the supervisor. One it does not
   * say, or says too long ago, carries no value.
   */
  overlay(readings: Reading[]): Reading[] {
    const now = this.current();
    const age = now === null || this.heldAt === null ? null : Math.max(0, Math.round(this.clock.mono() - this.heldAt));
    const service = this.service();
    const reading = (metric_id: string, unit: string, value: number | null, instance?: string): Reading => ({
      schema_version: "0.2", metric_id, source_id: "supervisor", ...(now === null || now.simulated ? { origin: "SIMULATED" } : {}),
      ...(instance === undefined ? {} : { instance }), value, unit, quality: value === null ? "UNAVAILABLE" : "VALID",
      sample_period_ms: readings[0]?.sample_period_ms,
      ...(age === null ? {} : { age_ms: age, sequence: this.held, timestamp: new Date(this.clock.wall().getTime() - age).toISOString() }),
    });
    this.fans = Math.max(this.fans, service.fan_hours?.length ?? 0);
    const pretend = readings.filter((item) => item.metric_id === "fans.running_hours");
    const fans = this.fans > 0 ? this.fans : pretend.length;
    return readings.flatMap((item) => {
      if (item.metric_id === "supply.load_shed") return [reading(item.metric_id, "enum", service.load_shed)];
      if (item.metric_id === "frequency.level_ceiling") return [reading(item.metric_id, "dBm", this.ceiling() ?? null)];
      if (item.metric_id !== "fans.running_hours") return [item];
      if (item !== pretend[0]) return [];
      return Array.from({ length: fans }, (_none, index) => reading(item.metric_id, "h", service.fan_hours?.[index] ?? null, String(index + 1)));
    });
  }

  /**
   * Sends one order towards the air, once. `answered` gets what came back, and then the state is asked again so that a
   * reading can confirm it.
   */
  orderAir(request: { action: "arm" } | { action: "activate"; arm_id: number }, answered: (answer: OrderAnswer) => void): void {
    this.sendOnce(request, answered);
  }

  /** Sends the ceiling of a person, once. `raise` says that going up was allowed. */
  orderCeiling(level: number, raise: boolean, answered: (answer: OrderAnswer) => void): void {
    this.sendOnce({ action: "ceiling", level_dbm: level, ...(raise ? { raise: true } : {}) }, answered);
  }

  private sendOnce(request: object, answered: (answer: OrderAnswer) => void): void {
    const order = (async () => {
      answered(parseOrder(await exchange(this.path, { v: 1, ...request }, Math.min(this.freshnessMs, 2000))));
      await this.asking;
      await this.poll();
    })();
    this.ordering.add(order);
    void order.finally(() => this.ordering.delete(order));
  }

  muteReadings(): MuteReadings {
    const now = this.current();
    return { command_mute: now?.command_mute ?? null, rf_permit: now?.rf_permit ?? null, rf_silent: now?.rf_silent ?? null };
  }

  muteConfirmed(): boolean | null {
    const { command_mute, rf_permit, rf_silent } = this.muteReadings();
    return muteConfirmation(command_mute, rf_permit, rf_silent);
  }

  disarmed(): boolean | null {
    const now = this.current();
    return now === null ? null : !now.rf_requested && now.state !== "ARM_PENDING";
  }

  /** Asks for the state; one question at a time. */
  poll(): Promise<void> {
    this.asking ??= this.ask().finally(() => (this.asking = null));
    return this.asking;
  }

  private async ask(): Promise<void> {
    const number = ++this.sent;
    const line = await exchange(this.path, { v: 1, type: "state.get" }, Math.min(this.freshnessMs, 2000));
    const state = line === null ? null : parseState(line);
    if (state === null) return;
    this.last = state;
    this.held = number;
    this.heldAt = this.clock.mono();
    this.onReading();
  }

  /** Sends the mute and then asks what happened. An order that is lost shows as an unconfirmed mute. */
  orderMute(): void {
    this.muting ??= this.sendMute().finally(() => (this.muting = null));
  }

  private async sendMute(): Promise<void> {
    await exchange(this.path, { v: 1, action: "mute" }, Math.min(this.freshnessMs, 2000));
    await this.asking;
    await this.poll();
  }

  /** Resolves when nothing is on its way. */
  async settled(): Promise<void> {
    while (this.muting !== null || this.asking !== null || this.ordering.size > 0) {
      await Promise.all([this.muting, this.asking, ...this.ordering]);
    }
  }
}
