// =============================================================================
// SYNWAVE - src/system.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The state of the server: alarms, events, audit, the configuration transaction
// and the transmitter. With a data folder, what state.ts names outlives a restart.
// Nothing real is ever transmitted. With SYNWAVE_ARM_ENABLED (off by default) a
// person may arm and then activate the simulated supervisor of SYNWAVE-CONTROL;
// nothing here sends either by itself, at start, after a loss or on reconnection.
// A completed transaction changes parameters only.
import { AnalyzerLink } from "./analyzer.ts";
import type { ServerSettings } from "./serverSettings.ts";
import { CHECKS as RF_CHECKS } from "./rfAlarms.ts";
import { seal, verifyChain } from "./auditChain.ts";
import { AuditTrail } from "./auditTrail.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { DATABASE_FILE, openDatabase, type Opened } from "./database.ts";
import {
  canMoveConfig, canonicalState, commitBlockers, eventsMissed, passes, rfCondition, txBlockers, UNCOMMITTED, TRANSMITTER_TRANSITIONS,
  type AbiError, type CanonicalState, type TxCondition, type ConfigState, type RuleResult, type Severity, type Transaction, type TransmitterState,
} from "./contract.ts";
import { QUANTITIES } from "./catalog.ts";
import { DabMultiplex, REQUEST_LIFE_MS, type MultiplexAction } from "./dabMultiplex.ts";
import { ApiError } from "./errors.ts";
import { History } from "./history.ts";
import { InputsService, SimulatedInputs } from "./inputs.ts";
import { CEILING_MAX_DBM, CEILING_MIN_DBM, parseState, type LevelCeiling, type SavedState } from "./state.ts";
import { VERSION } from "./status.ts";
import { JsonFile, keepCopy } from "./store.ts";
import { Pairing } from "./pairing.ts";
import { PreferencesStore } from "./preferences.ts";
import { EquipmentStore, parseProfile, refusedChanges, type EquipmentProfile } from "./equipment.ts";
import { ReceptionLinkage } from "./reception.ts";
import { StationSwitchStore } from "./stationSwitches.ts";
import { ProcessorStore } from "./processor.ts";
import { AudioListenStore } from "./audioPoints.ts";
import { violations } from "./limits.ts";
import { holdoverRemaining } from "./reference.ts";
import { factoryValues, settingsCatalog } from "./catalog.ts";
import { CHANGES_MAX, checkChanges, specOf, writtenSettings, type SettingError } from "./settings.ts";
import type { Permissions } from "./security.ts";
import type { Notices } from "./notices.ts";
import { alarmOf, LEVELS, LimitMonitor, withOverrides, type Level } from "./watch.ts";
import { GridService } from "./grid.ts";
import { ProgrammeService } from "./programme/service.ts";
import { ContinuityService } from "./continuity.ts";
import { EwsService } from "./ews.ts";
import { Recorder } from "./recorder.ts";
import type { RoleStore } from "./roles.ts";
import { RdsService } from "./rds.ts";
import { RdsSources } from "./rdsSources.ts";
import { PowerService } from "./powerTimetable.ts";
import { NodeRegistry, SimulatedNodes } from "./nodes.ts";
import { Simulator, SOURCE_ID, systemClock, type Clock, type Fault, type Settings } from "./simulator.ts";
import { SupervisorLink, type Subsystem } from "./subsystem.ts";

const EVENTS_KEPT = 1000;
const TRANSACTIONS_KEPT = 1000;
const DAY_MS = 86_400_000;
/** The most lines one export of the audit holds, the newest ones. */
export const AUDIT_EXPORT_MAX = 100_000;
export const SETTINGS_MAX = 64;

export interface Alarm {
  alarm_id: string;
  code: string;
  severity: Severity;
  source: string;
  /** Which one of several, for an alarm of a quantity. */
  instance_id?: string;
  activation_condition?: string;
  started_at: string;
  updated_at: string;
  active: boolean;
  latched: boolean;
  acknowledged_by?: string;
}

export interface Event {
  event_id: string;
  event_type: string;
  severity: Severity;
  source: string;
  timestamp_utc: string;
  boot_id: string;
  config_generation: number;
  sequence: number;
  correlation_id?: string;
  payload?: Record<string, unknown>;
}

export interface AuditEntry {
  timestamp_utc: string;
  actor: string;
  role: string;
  action: string;
  target: string;
  outcome: string;
  reason?: string;
  /** The hash chain (auditChain.ts); absent in an entry written before it existed. */
  prev_hash?: string;
  hash?: string;
}

export type TxStatus = "REQUESTED" | "CONFIRMED" | "UNCONFIRMED" | "REFUSED";
type Who = { actor: string; role: AuditEntry["role"] };

/** The last order towards the air and what became of it. It is not kept across a restart. */
interface TxRequest {
  kind: "arm" | "activate";
  status: TxStatus;
  who: Who;
  requestedAt: string;
  deadline: string;
  expiresAt: number;
  /** Set when the supervisor took the order: only a later reading than this confirms it. */
  afterReading?: number;
  armed?: { supervisorId: number; expiresInMs: number; destination: Destination };
  detail?: string;
}

const DESTINATIONS = ["ANTENNA", "LOAD"] as const;
type Destination = (typeof DESTINATIONS)[number];

interface ArmSummary {
  mode: "SIMULATION";
  destination: Destination;
  config_generation: number;
  boot_id: string;
  warnings: string[];
  simulated: true;
}

/** An arming in force: used once, and gone with a mute, a stop or a critical alarm. */
interface Arming {
  id: string;
  supervisorId: number;
  expiresAt: number;
  expiresWall: string;
  summary: ArmSummary;
  digest: string;
}

interface Record_ {
  txn: Transaction;
  settings: Settings;
  expiresAt: number;
  report: { rule: string; result: RuleResult }[];
}

export type MuteStatus = "REQUESTED" | "CONFIRMED" | "UNCONFIRMED";

/** A request to mute and what has been read since. */
interface MuteRequest {
  status: MuteStatus;
  requestedAt: string;
  deadline: string;
  expiresAt: number;
  /** Only a reading taken after this one can confirm the request. */
  afterReading: number;
  /** A reading contradicted the mute while it was unconfirmed; without one the readings are only missing. */
  mismatch: boolean;
}

/** A warning that is there while the supervisor names it; a reading that is missing closes nothing. */
function supervisorNotice(code: string) {
  return {
    severity: "WARNING" as const, latched: false,
    holds: (s: System) => s.supervisor !== null && (s.supervisor.service().alarms?.includes(code) ?? s.activeAlarm(code) !== undefined),
    describe: () => ({ source: "supervisor", activation_condition: "named by the supervisor" }),
  };
}

/** The alarm for a number of a node that is not in the catalog of the bus: one for each node and number. */
const NODE_ALARM = "NODE_ALARM_UNKNOWN";

/** Why the alarm of each code is still there; an alarm is closed only when this turns false. */
const CONDITIONS: Record<string, {
  severity: Severity; latched: boolean; holds: (system: System) => boolean;
  /** Where it comes from when not the unit itself, and why it was raised. */
  describe?: (system: System) => { source: string; activation_condition: string };
}> = {
  // The limits of what the RF analyzer measured (rfAlarms.ts). Without an answer the alarms stay as they were: a restart or a
  // lost link closes nothing.
  ...Object.fromEntries(Object.entries(RF_CHECKS).map(([id, check]) => [check.code, {
    severity: "WARNING" as const, latched: false,
    holds: (s: System) => s.analyzer.enabled && (s.analyzer.alarms.exceeded(id) ?? s.activeAlarm(check.code) !== undefined),
    describe: (s: System) => ({ source: "rf-analyzer", activation_condition: s.analyzer.alarms.condition(id) }),
  }])),
  SIM_SENSOR_FAULT: { severity: "WARNING", latched: false, holds: (s) => s.simulator.faults.has("sensor_fault") },
  TELEMETRY_STALE: { severity: "ERROR", latched: false, holds: (s) => s.simulator.health() === "UNKNOWN" },
  SIM_CRITICAL_FAULT: { severity: "CRITICAL", latched: true, holds: (s) => s.simulator.faults.has("critical_fault") },
  // The supervisor does not answer: nothing about the RF can be read.
  SUPERVISOR_HEARTBEAT_LOST: { severity: "CRITICAL", latched: false, holds: (s) => s.supervisor?.lost() === true },
  // Notices of the supervisor about its loads and fans; they change nothing. Without an answer they stay as they were.
  PWR_LOAD_SHED: supervisorNotice("PWR_LOAD_SHED"),
  FAN_CHANGE_DUE: supervisorNotice("FAN_CHANGE_DUE"),
  // A mute was asked for and no reading says that it happened.
  RF_MUTE_UNCONFIRMED: {
    severity: "CRITICAL", latched: true, holds: (s) => s.muteRequest?.status === "UNCONFIRMED" && !s.muteRequest.mismatch,
  },
  // The three readings of a mute that was asked for do not agree.
  RF_MUTE_FEEDBACK_MISMATCH: {
    severity: "CRITICAL", latched: true, holds: (s) => s.muteRequest?.status === "UNCONFIRMED" && s.muteRequest.mismatch,
  },
  // What the commit left behind cannot be observed any better later: an authorised person closes it.
  CONFIG_ROLLBACK_REQUIRED: { severity: "ERROR", latched: true, holds: () => false },
  // The saved state could not be read at start: what it held is not in force, and somebody has to look at it.
  STATE_NOT_RESTORED: { severity: "ERROR", latched: true, holds: () => false },
  // Notices have not been delivered for a long time: somebody is not being told (see notices.ts).
  NOTIFY_CHANNEL_FAILED: { severity: "WARNING", latched: false, holds: (s) => s.noticesFailing },
  // The disk does not take the state: a restart now would lose the last changes.
  STATE_NOT_SAVED: { severity: "ERROR", latched: false, holds: (s) => s.saveFailed || s.auditNotSaved || s.history.saveFailed || s.programme.saveFailed || s.grid.saveFailed || s.rds.saveFailed || s.rdsSources.saveFailed || s.power.saveFailed || s.nodes.saveFailed || s.inputs.saveFailed || s.preferences.saveFailed || s.stationSwitches.saveFailed || s.processor.saveFailed || s.audioListen.saveFailed || s.analyzer.alarms.saveFailed },
};

/** The level behind an alarm of the limits of a quantity (the first word of its activation condition); null for any other. */
const levelOf = (alarm: Alarm): Level | null => LEVELS.find((level) => alarm.activation_condition?.startsWith(`${level} `)) ?? null;
const sameSubject = (a: Alarm, b: Alarm) => a.code === b.code && a.source === b.source && a.instance_id === b.instance_id;

/** The digest a person confirms: the summary of an arming, its fields always in the same order. */
const digestOfSummary = (summary: ArmSummary) => `sha256:${createHash("sha256").update(JSON.stringify(summary)).digest("hex")}`;

/** Objects with their keys sorted, so that the same settings always give the same digest. */
export function digestOf(settings: Settings): string {
  const sorted = Object.keys(settings).sort().map((key) => [key, settings[key]]);
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

export class System {
  readonly bootId = randomUUID();
  readonly config: Config;
  readonly clock: Clock;
  readonly simulator: Simulator;
  /** The link to the supervisor of SYNWAVE-CONTROL; null with the simulator as backend. */
  readonly supervisor: SupervisorLink | null;
  /** Who is asked about the RF and told to mute. */
  readonly subsystem: Subsystem;
  /** The read only link to the RF analyzer; it is asked apart from the readings (server.ts). */
  readonly analyzer: AnalyzerLink;
  /** The settings saved from a client, when the server was started with them; they travel in the backups. */
  serverSettings: ServerSettings | null = null;
  /** The roles changed from a client, set by the API; they travel in the backups. */
  roles: RoleStore | null = null;
  /** What the supervisor offers after a mains cut or as the reserve; it only shows. */
  readonly continuity: ContinuityService;
  /** The recorder of what goes on the air; it has no way to the transmitter. */
  readonly recorder: Recorder;
  /** The readings kept over time. */
  readonly history: History;
  /** Labels, texts, audio source and announcements by the timetable; it has no way to the transmitter. */
  readonly programme: ProgrammeService;
  /** The single grid over the programme, the RDS and the output level; off as shipped. */
  readonly grid: GridService;
  /** The RDS data of the FM signal; it has no way to the transmitter either. */
  readonly rds: RdsService;
  /** Data from outside for the station name and the radio text. */
  readonly rdsSources: RdsSources;
  readonly power: PowerService;
  /** The pretend nodes on the bus; a test changes them. */
  readonly nodeSource = new SimulatedNodes();
  /** The nodes of the unit; enrolling one has no way to the transmitter. */
  readonly nodes: NodeRegistry;
  /** The pretend content streams and input modules; a test changes them. */
  readonly inputSource = new SimulatedInputs();
  /** Programs, streams, emergency files and input modules; it has no way to the transmitter. */
  readonly inputs: InputsService;
  /** What each user likes to see. */
  readonly preferences: PreferencesStore;
  readonly equipment: EquipmentStore;
  readonly ews: EwsService;
  /** The switches of pairing by QR and discovery, and the codes of the QR. */
  readonly pairing: Pairing;
  /** The EDI reception page of this computer. */
  readonly reception: ReceptionLinkage;
  readonly stationSwitches: StationSwitchStore;
  readonly processor: ProcessorStore;
  readonly audioListen: AudioListenStore;
  /** Handing a multiplex to the DAB chain service; off unless both its files are named. */
  /** One for each multiplex, by channel. */
  private readonly dabMultiplexes: DabMultiplex[];
  /** The order whose result has not reached the audit yet. */
  private readonly multiplexOrders = new Map<number, { request_id: string; actor: string; role: AuditEntry["role"]; since: number }>();
  generation = 0;
  settings: Settings = {};
  /** The settings of the catalog that were written, and those before the last change. */
  private written: Settings = {};
  private previous: Settings | null = null;
  transmitter: TransmitterState = "STOPPED";
  muteRequest: MuteRequest | null = null;
  private txRequest: TxRequest | null = null;
  private arming: Arming | null = null;
  /** When the count without a time reference started; null while there is one. */
  referenceLostAt: string | null = null;
  private levelCeiling: LevelCeiling | null = null;
  readonly alarms = new Map<string, Alarm>();
  readonly events: Event[] = [];
  readonly audit: AuditEntry[] = [];
  /** The number of the next event. A boot starts at 1, so that sequence 0 asks for every event of it. */
  private sequence = 1;
  private readonly transactions = new Map<string, Record_>();
  private readonly listeners = new Set<(event: Event) => void>();
  private readonly tickListeners = new Set<() => void>();
  private readonly file: JsonFile | null;
  /** The whole audit, in the database of the data folder; null without one, and `audit` is then all there is. */
  private trail: AuditTrail | null = null;
  private auditCutAt: number | null = null;
  private saving = false;
  saveFailed = false;
  noticesFailing = false;
  /** The channels that tell of alarms, when one is configured. */
  noticeHub: Notices | null = null;
  /** Since when a cause differs from its alarm, while the delay of the alarm runs. */
  private readonly changing = new Map<string, number>();
  private readonly monitors = new Map<string, LimitMonitor>();

  /** `faults`: what the pretend subsystem already has wrong at its first reading. */
  constructor(config: Config, clock: Clock = systemClock, faults: Fault[] = []) {
    this.config = config;
    this.clock = clock;
    this.simulator = new Simulator(clock, config.freshnessMs, config.samplePeriodMs, config.simulatorCarrier);
    this.supervisor = config.backend === "supervisor" ? new SupervisorLink(config.supervisorSocket, clock, config.freshnessMs) : null;
    this.subsystem = this.supervisor ?? this.simulator;
    this.analyzer = new AnalyzerLink(config.analyzer, clock, config.dataDir);
    this.simulator.carrierAllowed = () => this.muteRequest === null;
    for (const fault of faults) this.simulator.faults.add(fault);
    if (this.supervisor !== null) {
      const link = this.supervisor;
      this.simulator.overlay = (readings) => link.overlay(readings);
    }
    this.file = config.dataDir === "" ? null : new JsonFile(config.dataDir, "state.json");
    const loaded = this.load();
    const restored = this.openTrail() && loaded;
    this.programme = new ProgrammeService(clock, config.dataDir, (type, payload) => this.emit(type, "INFO", payload));
    this.grid = new GridService(clock, config.dataDir, () => this.programme.timetable.time_zone, (revision) => {
      this.emit("GRID_CHANGED", "INFO", { revision });
      this.programme.reconsider();
    });
    this.programme.setOverlay(this.grid);
    this.dabMultiplexes = config.dabChains.map((chain) => new DabMultiplex(chain, clock));
    this.rdsSources = new RdsSources(clock, config.dataDir, config.rdsSources);
    this.ews = new EwsService(clock, () => config.ews, (type, payload) => this.emit(type, "WARNING", payload));
    this.rds = new RdsService(clock, config.dataDir, () => {
      const view = this.programme.view();
      return { programme: view.programme, time_zone: view.time_zone };
    }, (when) => this.rdsSources.current(when), () => {
      const hz = Number(this.simulator.values["fm.1.frequency_hz"]);
      return {
        synced: config.clockSyncFile === "" || existsSync(config.clockSyncFile),
        frequency: Number.isFinite(hz) && hz > 0 ? Math.round(hz / 100_000) / 10 : null,
      };
    }, () => this.ews.text(), () => this.grid.rds());
    this.rdsSources.wanted = () => this.rds.settings.switches.sources;
    this.continuity = new ContinuityService(clock, {
      socket: this.supervisor === null ? "" : config.supervisorSocket, freshnessMs: config.freshnessMs,
      settings: () => config.continuity, blackbox: () => config.blackboxDir !== "", canArm: () => config.armEnabled,
      announce: (type, payload) => this.emit(type, type === "RESUME_OFFER_ENDED" || type === "STANDBY_OFFER_ENDED" || type === "PEER_ALARM_CLEARED" ? "INFO" : "WARNING", payload),
    });
    this.recorder = new Recorder(() => config.recorder);
    // What happened is marked in the recording, so that it is kept longer. Nothing waits for it.
    this.subscribe((event) => {
      const serious = event.severity === "ERROR" || event.severity === "CRITICAL";
      if (event.event_type === "FAULT_RAISED" && serious) this.recorder.note(`alarm ${String(event.payload?.code)}`);
      if (event.event_type === "EWS_STARTED") this.recorder.note("emergency warning started");
      if (event.event_type === "EWS_ENDED") this.recorder.note("emergency warning ended");
    });
    this.power = new PowerService(clock, config.dataDir, () => ({
      time_zone: this.programme.view().time_zone,
      synchronised: config.clockSyncFile === "" || existsSync(config.clockSyncFile),
      configured_db: Number(this.simulator.values["fm.1.level_db"]),
      on_air: this.rfOff() === false,
    }), (from, to, reason) => {
      const text = (level: number | null) => (level === null ? "none" : `${level} dB`);
      this.record({ actor: "power-timetable", role: "service", action: "power.level", target: "transmitter", outcome: "ACCEPTED", reason: `${text(from)} -> ${text(to)} (${reason})` });
      this.emit("POWER_LEVEL_CHANGED", "INFO", { from_db: from, to_db: to, reason });
    }, () => this.grid.power());
    this.nodes = new NodeRegistry(clock, this.nodeSource, config.freshnessMs, config.dataDir, (type, severity, payload) => this.emit(type, severity, payload));
    this.inputs = new InputsService(clock, this.inputSource, config.dataDir, (type, payload) => this.emit(type, "INFO", payload),
      () => this.programme.view().programme.audio_source ?? null, () => this.ews.audio());
    this.preferences = new PreferencesStore(config.dataDir, () => clock.wall().getTime());
    this.equipment = new EquipmentStore(config.dataDir);
    this.pairing = new Pairing(config.pairing, clock, config.dataDir);
    this.reception = new ReceptionLinkage(config.reception);
    this.stationSwitches = new StationSwitchStore(config.dataDir, () => clock.wall().getTime());
    this.processor = new ProcessorStore(config.dataDir, () => clock.wall().getTime());
    this.audioListen = new AudioListenStore(config.dataDir, () => clock.wall().getTime());
    this.history = new History(clock, config.dataDir, config.historyIntervalMs, () => Number(this.written["system.history_days"] ?? config.historyDays));
    // Up to 0.0.7 the factory value was 30 days. More than two days of files with nothing chosen is such an installation:
    // it keeps the 30, so that an upgrade removes nothing.
    if (!config.historyDaysChosen && this.written["system.history_days"] === undefined && this.history.storedDays() > 2) {
      this.useValues({ ...this.written, "system.history_days": 30 });
    }
    this.tick();
    // A reading that arrives between two ticks confirms a mute without waiting for the next one.
    if (this.supervisor !== null) {
      this.supervisor.onReading = () => {
        this.watchMute();
        this.watchAir();
      };
    }
    if (!restored || this.programme.loadFailed || this.grid.loadFailed || this.rds.loadFailed || this.rdsSources.loadFailed || this.power.loadFailed || this.nodes.loadFailed || this.inputs.loadFailed || this.preferences.loadFailed || this.equipment.loadFailed || this.stationSwitches.loadFailed || this.processor.loadFailed || this.audioListen.loadFailed || this.analyzer.alarms.loadFailed) this.raise("STATE_NOT_RESTORED");
  }

  /** false when there was a saved state and it could not be used; the file is kept aside. */
  private load(): boolean {
    if (this.file === null) return true;
    // The state as a version without a database left it, kept once before anything of it changes.
    if (!existsSync(join(this.config.dataDir, DATABASE_FILE))) keepCopy(this.file.path, `${this.file.path}.before-database`);
    try {
      const document = this.file.read();
      if (document !== null) this.apply(parseState(document));
      return true;
    } catch (error) {
      console.error("the saved state cannot be used:", (error as Error).message);
      this.file.setAside(this.clock.wall().getTime());
      return false;
    }
  }

  /** The database of the audit did not take a line, or cannot be used. */
  get auditNotSaved(): boolean {
    return this.trail?.saveFailed === true;
  }

  /** false when there was a database and it was not understood. */
  private openTrail(): boolean {
    const folder = this.config.dataDir;
    if (folder === "") return true;
    const opened: Opened = openDatabase(folder, this.clock.wall(), VERSION);
    this.trail = new AuditTrail(opened.db);
    // What the state file holds and the database does not: the first start with one, or a run of an earlier version.
    try {
      this.trail.adopt(this.audit, this.clock.wall().toISOString());
    } catch (error) {
      console.error("the audit of the state cannot be taken into the database:", (error as Error).message);
      this.trail.saveFailed = true;
    }
    this.reloadAudit();
    this.audit.splice(0, this.audit.length - this.config.auditKept);
    return !opened.damaged;
  }

  /** The newest lines of the database are the ones kept in memory and in the state file. */
  private reloadAudit(): void {
    const tail = this.trail?.tail(this.config.auditKept) ?? [];
    if (tail.length === 0) return;
    this.audit.length = 0;
    this.audit.push(...tail);
  }

  verifyAudit() {
    return this.trail?.verify() ?? verifyChain(this.audit);
  }

  /** The lines an export holds, oldest first. */
  auditForExport(): AuditEntry[] {
    return this.trail?.usable ? this.trail.tail(AUDIT_EXPORT_MAX) : this.audit;
  }

  /** How far the audit goes back and how many lines of an action it has in a span of time. */
  auditSummary(action: string, from: number, to: number): { since: string | null; count: number } {
    if (this.trail?.usable) {
      return { since: this.trail.oldestTime(), count: this.trail.count(action, new Date(from).toISOString(), new Date(to).toISOString()) };
    }
    const found = this.audit.filter((entry) => entry.action === action && Date.parse(entry.timestamp_utc) >= from && Date.parse(entry.timestamp_utc) < to);
    return { since: this.audit[0]?.timestamp_utc ?? null, count: found.length };
  }

  /** Once a day: lines older than the time they are kept go, and one more line says where the chain was cut. */
  private cutAudit(): void {
    const days = this.config.auditRetentionDays;
    const now = this.clock.mono();
    if (this.trail === null || days === 0 || (this.auditCutAt !== null && now - this.auditCutAt < DAY_MS)) return;
    this.auditCutAt = now;
    try {
      // The newest lines stay whatever the clock says.
      const cut = this.trail.cut(new Date(this.clock.wall().getTime() - days * DAY_MS).toISOString(), this.config.auditKept);
      if (cut === null) return;
      this.record({
        actor: "server", role: "none", action: "audit.cut", target: "audit", outcome: "ACCEPTED",
        reason: `${cut.lines} lines older than ${days} days, last hash ${cut.lastHash ?? "none"}`,
      });
    } catch (error) {
      console.error("the old audit cannot be removed:", (error as Error).message);
    }
  }

  /** Closes the database; only needed by whoever removes the data folder. */
  closeDatabase(): void {
    this.trail?.close();
  }

  private apply(saved: SavedState): void {
    this.generation = saved.generation;
    this.settings = { ...saved.settings };
    this.simulator.restore(this.settings);
    this.previous = saved.previous_values == null ? null : writtenSettings(saved.previous_values);
    this.useValues(writtenSettings(saved.values ?? {}) ?? {});
    this.alarms.clear();
    for (const alarm of saved.alarms) this.alarms.set(alarm.alarm_id, { ...alarm });
    this.audit.length = 0;
    this.audit.push(...saved.audit);
    this.referenceLostAt = saved.reference_lost_at ?? null;
    // Only a restart brings it back: a backup never changes the ceiling.
    this.useCeiling(saved.level_ceiling ?? null);
    // A request that was pending has to be confirmed again: its deadline is over.
    this.muteRequest = saved.mute === null ? null : { ...saved.mute, expiresAt: this.clock.mono(), afterReading: this.subsystem.mark() };
    if ([...this.alarms.values()].some((alarm) => alarm.active && alarm.severity === "CRITICAL")) this.moveTransmitter("FAULT_MUTED");
  }

  savedState(): SavedState {
    const mute = this.muteRequest;
    return {
      version: 1, generation: this.generation, settings: { ...this.settings },
      alarms: [...this.alarms.values()].map((alarm) => ({ ...alarm })), audit: [...this.audit],
      mute: mute === null ? null : { status: mute.status, requestedAt: mute.requestedAt, deadline: mute.deadline, mismatch: mute.mismatch },
      reference_lost_at: this.referenceLostAt, level_ceiling: this.levelCeiling,
      values: { ...this.written }, previous_values: this.previous === null ? null : { ...this.previous },
    };
  }

  /** Writes the state; a disk that fails never stops an order, it raises an alarm. */
  private save(): void {
    if (this.file === null || this.saving) return;
    this.saving = true;
    try {
      this.file.write(this.savedState());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the state cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    } finally {
      this.saving = false;
    }
  }

  /**
   * Takes the configuration, the alarms and the audit of a backup. Settings are changed only with the transmitter muted and
   * disarmed. No alarm that is active here is closed, and the audit of both is kept.
   */
  restoreBackup(saved: SavedState): void {
    if (this.subsystem.muteConfirmed() !== true || this.subsystem.disarmed() !== true) {
      throw new ApiError("INTERLOCK_OPEN", "A backup is restored only with the transmitter muted and disarmed.");
    }
    const limits = this.config.transactionLimits;
    const broken = limits === null || Object.keys(saved.settings).length === 0 ? [] : violations(saved.settings, limits);
    if (broken.length > 0) throw new ApiError("INCOMPATIBLE_HARDWARE", undefined, { violations: broken });
    for (const record of this.transactions.values()) {
      if (UNCOMMITTED.includes(record.txn.state)) this.move(record, "ABORTED");
    }
    for (const alarm of saved.alarms) {
      if (alarm.active && alarm.latched && !this.activeAlarms().some((item) => sameSubject(item, alarm))) this.alarms.set(alarm.alarm_id, { ...alarm });
    }
    this.mergeAudit(saved.audit);
    this.settings = { ...saved.settings };
    this.simulator.restore(this.settings);
    this.previous = { ...this.written };
    this.useValues(writtenSettings(saved.values ?? {}) ?? {});
    // A new generation, so that anything built on the old configuration is refused.
    this.generation = Math.max(this.generation, saved.generation) + 1;
    if ([...this.alarms.values()].some((alarm) => alarm.active && alarm.severity === "CRITICAL")) this.moveTransmitter("FAULT_MUTED");
    this.emit("CONFIG_RESTORED", "WARNING", { generation: this.generation });
  }

  private useValues(written: Settings): void {
    this.written = written;
    this.simulator.values = { ...factoryValues(), ...written };
  }

  /**
   * With the supervisor link the ceiling is the one the supervisor says it holds, null also when that cannot be read;
   * who set it is known only when it is the one set through this server.
   */
  levelCeilingView(): { level_dbm: number | null; set_by: string | null; set_at: string | null; simulated: true } {
    const none = { level_dbm: null, set_by: null, set_at: null };
    if (this.supervisor === null) return { ...(this.levelCeiling ?? none), simulated: true };
    const held = this.supervisor.ceiling() ?? null;
    const kept = this.levelCeiling?.level_dbm === held ? this.levelCeiling : null;
    return { ...(kept ?? { ...none, level_dbm: held }), simulated: true };
  }

  /**
   * The stored ceiling of the output level. Only with the RF off; the route asks for "level_ceiling" in both directions,
   * and raising it or setting the first one also a confirmation. It arms and starts nothing. With the
   * supervisor link it is sent to the simulated supervisor once and counts only when it takes it. Simulation: no level
   * is measured or applied.
   */
  setLevelCeiling(who: { actor: string; role: AuditEntry["role"] }, level: unknown, confirm: unknown) {
    if (typeof level !== "number" || !(level >= CEILING_MIN_DBM && level <= CEILING_MAX_DBM)) {
      throw new ApiError("INVALID_SCHEMA", `level_dbm is a number from ${CEILING_MIN_DBM} to ${CEILING_MAX_DBM}.`);
    }
    const max = this.equipment.maxLevelDbm;
    if (max !== null && level > max) {
      throw new ApiError("INVALID_STATE", "The ceiling is above what the power model allows.", { reason: "above_equipment_model", max_level_dbm: max });
    }
    const off = this.rfOff();
    if (off === null) throw new ApiError("BUSY", "Without a fresh reading it is unknown whether RF is off.");
    if (!off) throw new ApiError("INVALID_STATE", "The ceiling changes only with the RF off and disarmed.", { reason: "rf_not_off" });
    const value = Math.round(level * 10) / 10;
    const link = this.supervisor;
    let previous = this.levelCeiling?.level_dbm ?? null;
    if (link !== null) {
      const held = link.ceiling();
      if (!link.simulated() || held === undefined) {
        throw new ApiError("UNSUPPORTED_CAPABILITY", "The supervisor does not say that it keeps a simulated ceiling.");
      }
      previous = held;
    }
    const raise = previous === null || value > previous;
    if (raise && confirm !== true) throw new ApiError("INVALID_STATE", "Raising the ceiling needs a confirmation.", { reason: "confirmation_required" });
    const ceiling = { level_dbm: value, set_by: who.actor, set_at: this.clock.wall().toISOString() };
    if (link === null) this.takeCeiling(who, ceiling, previous);
    else {
      link.orderCeiling(value, raise, (answer) => {
        if (answer !== null && !("refused" in answer)) return this.takeCeiling(who, ceiling, previous);
        const status = answer === null ? "UNCONFIRMED" : "REFUSED";
        const detail = answer === null ? undefined : answer.refused;
        this.record({ actor: who.actor, role: who.role, action: "ceiling.value", target: "transmitter", outcome: status,
          reason: `${previous ?? "none"} -> ${value} dBm${detail === undefined ? "" : `: ${detail}`}` });
        this.emit(`LEVEL_CEILING_${status}`, "WARNING", { actor: who.actor, level_dbm: value, ...(detail === undefined ? {} : { detail }) });
      });
    }
    return this.levelCeilingView();
  }

  /** A ceiling is required to arm and none is in force, or none can be read. */
  ceilingMissing(): boolean {
    return this.config.requireCeiling && this.levelCeilingView().level_dbm === null;
  }

  private takeCeiling(who: { actor: string; role: AuditEntry["role"] }, ceiling: LevelCeiling, previous: number | null): void {
    this.useCeiling(ceiling);
    this.record({ actor: who.actor, role: who.role, action: "ceiling.value", target: "transmitter", outcome: "ACCEPTED",
      reason: `${previous ?? "none"} -> ${ceiling.level_dbm} dBm` });
    this.emit("LEVEL_CEILING_SET", "WARNING", { actor: who.actor, level_dbm: ceiling.level_dbm, previous_dbm: previous });
  }

  private useCeiling(ceiling: LevelCeiling | null): void {
    this.levelCeiling = ceiling;
    this.simulator.levelCeiling = ceiling?.level_dbm ?? null;
  }

  /**
   * Factory operation: fixes what the unit is for and its power model, or with null goes back to the default. Only with
   * the switch on, a reason, a confirmation and the RF off. It changes no setting, arms nothing and starts nothing.
   */
  setEquipment(who: { actor: string; role: AuditEntry["role"] }, reason: string | undefined, parameters: Record<string, unknown>) {
    if (!this.config.factoryMode) throw new ApiError("UNSUPPORTED_CAPABILITY", "The factory operations are switched off.");
    const refuse = (why: string, message: string) => new ApiError("INVALID_STATE", message, { reason: why });
    if (reason === undefined) throw refuse("reason_required", "A factory operation needs a reason.");
    if (parameters.confirm !== true) throw refuse("confirmation_required", "Fixing the equipment profile needs a confirmation.");
    const off = this.rfOff();
    if (off === null) throw new ApiError("BUSY", "Without a fresh reading it is unknown whether RF is off.");
    if (!off) throw refuse("rf_not_off", "The equipment profile changes only with the RF off and disarmed.");
    let profile: EquipmentProfile | null = null;
    if (parameters.profile !== null) {
      const parsed = parseProfile(parameters.profile);
      const level = "field" in parsed ? null : parsed.power_model.max_level_dbm;
      const field = "field" in parsed ? parsed.field
        : level !== null && !(level >= CEILING_MIN_DBM && level <= CEILING_MAX_DBM) ? "power_model.max_level_dbm" : null;
      if (field !== null) throw new ApiError("INVALID_SCHEMA", "The equipment profile is not valid.", { field });
      profile = parsed as EquipmentProfile;
    }
    const { before, after } = this.equipment.replace(parameters.base_revision, profile, who.actor, this.clock.wall());
    this.record({ actor: who.actor, role: who.role, action: "equipment.profile", target: "equipment", outcome: "ACCEPTED",
      reason: `${reason}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}` });
    this.emit("EQUIPMENT_PROFILE_SET", "WARNING", { actor: who.actor, purpose: this.equipment.purpose });
    return this.equipment.view(this.config.factoryMode);
  }

  /** Nothing is armed or activated outside what the equipment profile gives. */
  private equipmentGate(): void {
    const purpose = this.equipment.purpose;
    const channels = refusedChanges(purpose, this.simulator.values);
    if (purpose === null || channels.length > 0) {
      throw new ApiError("MODE_NOT_SUPPORTED", "The equipment profile does not include it.", { reason: "not_in_equipment_profile", settings: channels });
    }
    const max = this.equipment.maxLevelDbm;
    const ceiling = this.levelCeilingView().level_dbm;
    if (max !== null && ceiling !== null && ceiling > max) {
      throw new ApiError("INVALID_STATE", "The ceiling is above what the power model allows.", { reason: "above_equipment_model", max_level_dbm: max });
    }
  }

  /** True only when RF is confirmed off; null when it cannot be known. A pretend carrier counts as RF on. */
  rfOff(): boolean | null {
    const mute = this.subsystem.muteConfirmed();
    const disarmed = this.subsystem.disarmed();
    if (mute === null || disarmed === null) return null;
    const carrier = this.config.simulatorCarrier && this.muteRequest === null;
    return mute && disarmed && !carrier && this.transmitter !== "TX_ACTIVE";
  }

  settingsView() {
    return {
      settings_version: settingsCatalog.settings_version, generation: this.generation, rf_off: this.rfOff(),
      can_rollback: this.previous !== null, values: { ...this.simulator.values }, history_space: this.history.space(),
    };
  }

  private baseGeneration(value: unknown): void {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_generation must be a whole number.");
    }
    if (value !== this.generation) throw new ApiError("STALE_REVISION");
  }

  /**
   * Writes settings of the catalog: checked as a whole, confirmed when it is not a live change, audited setting by setting.
   * Nothing here arms or starts emission.
   */
  writeSettings(who: { actor: string; role: AuditEntry["role"] }, permissions: Permissions, base: unknown, changes: unknown, confirm: unknown) {
    this.baseGeneration(base);
    if (typeof changes !== "object" || changes === null || Array.isArray(changes) || Object.keys(changes).length === 0 ||
      Object.keys(changes).length > CHANGES_MAX) {
      throw new ApiError("INVALID_SCHEMA", `changes holds 1 to ${CHANGES_MAX} settings.`);
    }
    return this.change(who, permissions, changes as Record<string, unknown>, confirm, { ...this.written, ...changes as Settings });
  }

  /** Puts the values before the last change back, with the same checks. */
  rollbackSettings(who: { actor: string; role: AuditEntry["role"] }, permissions: Permissions, base: unknown, confirm: unknown) {
    this.baseGeneration(base);
    const previous = this.previous;
    if (previous === null) throw new ApiError("INVALID_STATE", "There is nothing to go back to.");
    const factory = factoryValues();
    // An alarm limit that was not written before has no factory value: it is taken away, which needs no value check.
    const undone = Object.fromEntries(Object.keys({ ...this.written, ...previous })
      .filter((key) => this.written[key] !== previous[key] && (previous[key] ?? factory[key]) !== undefined)
      .map((key) => [key, previous[key] ?? factory[key]]));
    return this.change(who, permissions, undone, confirm, { ...previous });
  }

  private change(who: { actor: string; role: AuditEntry["role"] }, permissions: Permissions, changes: Record<string, unknown>,
    confirm: unknown, next: Settings) {
    const errors: SettingError[] = checkChanges(changes, {
      current: this.written, roles: [who.role as never], rfOff: this.rfOff(), permissions,
    });
    // A level asked for by hand above the licensed limit is refused, not taken and then cut at the output.
    const limit = this.power.limit;
    let overLimit = false;
    for (const [key, value] of Object.entries(changes)) {
      if (limit === null || !/^fm\.[1-8]\.level_db$/.test(key) || typeof value !== "number" || !(value > limit)) continue;
      if (errors.some((error) => error.setting === key)) continue;
      errors.push({ setting: key, code: "INVALID_STATE", reason: `above the licensed limit of ${limit} dB` });
      overLimit = true;
    }
    for (const key of refusedChanges(this.equipment.purpose, changes)) {
      if (!errors.some((error) => error.setting === key)) errors.push({ setting: key, code: "MODE_NOT_SUPPORTED", reason: "not in the equipment profile" });
    }
    const days = changes["system.history_days"];
    const space = this.history.space();
    // Keeping more days than before needs room for them on the disk; keeping fewer is always possible.
    if (errors.length === 0 && typeof days === "number" && space !== null && days > space.days_max &&
      days > Number(this.simulator.values["system.history_days"])) {
      errors.push({ setting: "system.history_days", code: "INVALID_STATE", reason: `the disk has room for at most ${space.days_max} days` });
    }
    if (errors.length > 0) {
      const code = (["PERMISSION_DENIED", "INVALID_SCHEMA", "MODE_NOT_SUPPORTED", "RF_PLAN_CONFLICT", "INVALID_STATE"] as const)
        .find((item) => errors.some((error) => error.setting !== "" && error.code === item)) ?? "INVALID_SCHEMA";
      throw new ApiError(code, "The change is refused; nothing was applied.",
        { errors, ...(overLimit ? { reason: "above_licensed_limit", licensed_limit_db: limit } : {}) });
    }
    const before = this.simulator.values;
    const gaps = Object.keys(changes).filter((key) => before[key] !== changes[key] && specOf(key)?.apply !== "live")
      .map((key) => ({ setting: key, apply: specOf(key)?.apply }));
    if (gaps.length > 0 && confirm !== true) {
      throw new ApiError("INVALID_STATE", "This change needs confirm.", { reason: "confirmation_required", settings: gaps });
    }
    const after: Settings = { ...factoryValues(), ...next };
    // A key may also disappear: an alarm limit of the installation taken away by going back. It needs its permission too.
    const altered = Object.keys({ ...before, ...after }).filter((key) => before[key] !== after[key]);
    const removed = altered.filter((key) => after[key] === undefined);
    if (removed.some((key) => !permissions[specOf(key)?.permission as keyof Permissions]?.includes(who.role as never))) {
      throw new ApiError("PERMISSION_DENIED", "The change is refused; nothing was applied.");
    }
    this.previous = { ...this.written };
    this.useValues(next);
    this.generation += 1;
    for (const key of altered) {
      this.record({
        actor: who.actor, role: who.role, action: "settings.change", target: key, outcome: "ACCEPTED",
        reason: `${JSON.stringify(before[key] ?? null)} -> ${JSON.stringify(after[key] ?? null)}`,
      });
    }
    this.emit("SETTINGS_CHANGED", "INFO", { generation: this.generation, settings: altered, actor: who.actor });
    return this.settingsView();
  }

  subscribe(listener: (event: Event) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called after every reading, for the channels that publish telemetry. */
  onTick(listener: () => void): () => void {
    this.tickListeners.add(listener);
    return () => this.tickListeners.delete(listener);
  }

  emit(type: string, severity: Severity, payload?: Record<string, unknown>, correlation?: string): void {
    const event: Event = {
      event_id: randomUUID(),
      event_type: type,
      severity,
      source: SOURCE_ID,
      timestamp_utc: this.clock.wall().toISOString(),
      boot_id: this.bootId,
      config_generation: this.generation,
      sequence: this.sequence++,
    };
    if (payload !== undefined) event.payload = payload;
    if (correlation !== undefined) event.correlation_id = correlation;
    this.events.push(event);
    if (this.events.length > EVENTS_KEPT) this.events.shift();
    // Every change of alarms or configuration announces itself here.
    if (type !== "STOP_REQUESTED") this.save();
    for (const listener of this.listeners) listener(event);
  }

  /** The events after the last one a client saw; snapshot_required when the server cannot give all of them. */
  eventsAfter(bootId: string | null, sequence: number | null) {
    const missed = eventsMissed(bootId, sequence, this.bootId, this.sequence);
    const oldest = this.events[0]?.sequence ?? this.sequence;
    const complete = missed !== null && sequence !== null && sequence + 1 >= oldest;
    return { snapshot_required: !complete, events: complete ? this.events.filter((event) => event.sequence > (sequence as number)) : [] };
  }

  /**
   * Adds the lines of another trail. When there are any, the merged trail is chained again and says so, naming the newest
   * hash of the trail that was in force.
   */
  private mergeAudit(other: AuditEntry[]): void {
    if (this.trail?.usable) {
      this.trail.adopt(other, this.clock.wall().toISOString());
      this.reloadAudit();
      return;
    }
    const key = ({ prev_hash: _previous, hash: _own, ...content }: AuditEntry) => JSON.stringify(content);
    const known = new Set(this.audit.map(key));
    const added = other.filter((entry) => !known.has(key(entry)));
    if (added.length === 0) return;
    const head = this.audit.at(-1)?.hash;
    const merged = [...added, ...this.audit].sort((a, b) => a.timestamp_utc.localeCompare(b.timestamp_utc));
    this.audit.length = 0;
    for (const entry of merged.slice(-this.config.auditKept)) this.audit.push(seal(entry, this.audit.at(-1)));
    this.record({ actor: "server", role: "none", action: "audit.merge", target: "audit", outcome: "ACCEPTED",
      ...(head === undefined ? {} : { reason: `previous head ${head}` }) });
  }

  record(entry: Omit<AuditEntry, "timestamp_utc">): void {
    const sealed = seal({ timestamp_utc: this.clock.wall().toISOString(), ...entry }, this.audit.at(-1));
    this.audit.push(sealed);
    this.trail?.append(sealed);
    if (this.audit.length > this.config.auditKept) this.audit.shift();
    this.save();
  }

  multiplexView(channel: unknown = 1) {
    return this.multiplexAnswer(this.multiplexChannel(channel));
  }

  /** The multiplex an order or a question is for: 1 when none is named. */
  private multiplexChannel(channel: unknown): number {
    if (channel === undefined || channel === null) return 1;
    const number = typeof channel === "string" && /^[0-9]$/.test(channel) ? Number(channel) : channel;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > this.dabMultiplexes.length) {
      throw new ApiError("INVALID_SCHEMA", `channel is a multiplex from 1 to ${this.dabMultiplexes.length}.`, { reason: "channel_not_accepted" });
    }
    return number;
  }

  private multiplexAnswer(channel: number) {
    return { ...(this.dabMultiplexes[channel - 1] as DabMultiplex).view(), channel, sources_on: this.stationSwitches.view().sources };
  }

  /** An order of a person to change the multiplex of one DAB chain, or to take the last change back. */
  sendMultiplex(who: { actor: string; role: AuditEntry["role"] }, action: MultiplexAction, confirm: unknown, text?: unknown, network?: unknown, sources?: unknown, channel?: unknown) {
    if (this.equipment.purpose === null || this.equipment.purpose === "FM") {
      throw new ApiError("MODE_NOT_SUPPORTED", "The equipment profile has no DAB.", { reason: "not_in_equipment_profile" });
    }
    const number = this.multiplexChannel(channel);
    // An empty list only takes the chosen sources away, which is never refused.
    if (sources !== undefined && !(Array.isArray(sources) && sources.length === 0)) this.stationSwitches.need("sources");
    // The result of the order before is written first: a new order takes its place.
    this.watchMultiplex();
    const view = (this.dabMultiplexes[number - 1] as DabMultiplex).send(action, confirm, text, network, sources);
    this.multiplexOrders.set(number, { request_id: view.request_id as string, actor: who.actor, role: who.role, since: this.clock.mono() });
    this.emit("DAB_MULTIPLEX_ORDERED", "WARNING", { actor: who.actor, action, ...(number === 1 ? {} : { channel: number }) });
    return { ...view, channel: number, sources_on: this.stationSwitches.view().sources };
  }

  private watchMultiplex(): void {
    for (const [channel, order] of this.multiplexOrders) {
      const view = (this.dabMultiplexes[channel - 1] as DabMultiplex).view();
      const done = view.request_id === order.request_id && view.state !== "pending" && view.state !== "applying" ? view.state : null;
      // Twice the life of a request: a service that stopped in the middle says nothing more.
      const outcome = done ?? (this.clock.mono() - order.since > 2 * REQUEST_LIFE_MS ? "no_answer" : null);
      if (outcome === null) continue;
      this.multiplexOrders.delete(channel);
      this.record({ actor: order.actor, role: order.role, action: "multiplex.result", target: "multiplex", outcome: outcome.toUpperCase(),
        ...(done === null ? {} : { reason: [channel === 1 ? "" : `multiplex ${channel}`, view.revision === null ? "" : `sha256 ${view.revision}`, view.detail ?? ""].filter(Boolean).join(": ") }) });
      this.emit("DAB_MULTIPLEX_RESULT", outcome === "applied" ? "INFO" : "WARNING",
        { outcome, ...(view.detail === null ? {} : { detail: view.detail }), ...(channel === 1 ? {} : { channel }) });
    }
  }

  /** One reading of the subsystem, and what follows from it: alarms, expiry and the loss of the link. */
  tick(): void {
    // Before the reading, so that it shows the level in force. The first tick comes after the constructor made it.
    this.power.tick();
    this.simulator.levelCap = this.power.cap();
    this.simulator.sample();
    this.watchMultiplex();
    if (this.supervisor !== null) {
      // A mute that nothing has confirmed yet is sent again: taking the RF off twice does no harm.
      if (this.muteRequest !== null && this.muteRequest.status !== "CONFIRMED") this.supervisor.orderMute();
      void this.supervisor.poll();
    }
    if (this.simulator.health() === "UNKNOWN") this.interrupt();
    this.history.record(() => this.simulator.telemetry());
    this.watchMute();
    this.watchAir();
    this.watchReference();
    this.programme.tick();
    this.ews.tick();
    this.continuity.tick();
    this.inputs.tick();
    // Without the link nothing is heard from the nodes either.
    if (!this.simulator.faults.has("link_lost")) this.nodes.tick();
    this.watchNodeAlarms();
    this.trail?.flush();
    this.watchConditions();
    this.watchLimits();
    this.cutAudit();
    for (const record of this.transactions.values()) this.expire(record);
    for (const listener of this.tickListeners) listener();
  }

  /** Raises and closes by the causes, each after its delay; a latched alarm is only closed by clearFault(). */
  private watchConditions(): void {
    const now = this.clock.mono();
    for (const [code, condition] of Object.entries(CONDITIONS)) {
      const holds = condition.holds(this);
      if (holds === (this.activeAlarm(code) !== undefined) || (!holds && condition.latched)) {
        this.changing.delete(code);
        continue;
      }
      const since = this.changing.get(code) ?? now;
      this.changing.set(code, since);
      const delay = this.config.alarmDelays[code];
      if (now - since < ((holds ? delay?.raise_ms : delay?.clear_ms) ?? 0)) continue;
      this.changing.delete(code);
      if (holds) this.raise(code);
      else this.close(code);
    }
  }

  /** Warns of every alarm number a node sends that nothing knows. Only an answer of the node without it closes it. */
  private watchNodeAlarms(): void {
    const said = this.nodes.unknownAlarms();
    for (const alarm of this.activeAlarms()) {
      if (alarm.code !== NODE_ALARM) continue;
      const numbers = said.get(alarm.source);
      if (numbers !== undefined && !numbers.has(Number(alarm.instance_id))) this.retire(alarm);
    }
    for (const [nodeId, numbers] of said) {
      for (const number of numbers) {
        const instance = String(number);
        if (this.activeAlarms().some((alarm) => alarm.code === NODE_ALARM && alarm.source === nodeId && alarm.instance_id === instance)) continue;
        this.open({
          code: NODE_ALARM, severity: "WARNING", source: nodeId, instance_id: instance, latched: false,
          activation_condition: `node ${nodeId} sends alarm number ${number}, which is not in the catalog of the bus`,
        });
      }
    }
  }

  private activeAlarms(): Alarm[] {
    return [...this.alarms.values()].filter((alarm) => alarm.active);
  }

  private limitAlarm(metric: string, instance: string | undefined): Alarm | undefined {
    return this.activeAlarms().find((alarm) => levelOf(alarm) !== null && alarm.source === metric && alarm.instance_id === instance);
  }

  /** Watches every reading against the limits of its quantity; a latched alarm is only closed by clearFault(). */
  private watchLimits(): void {
    const now = this.clock.mono();
    for (const reading of this.simulator.telemetry()) {
      const quantity = QUANTITIES.find((item) => item.id === reading.metric_id);
      if (quantity === undefined) continue;
      const watched = withOverrides(quantity, this.simulator.values);
      const key = `${reading.metric_id}#${reading.instance ?? ""}`;
      const active = this.limitAlarm(reading.metric_id, reading.instance);
      let monitor = this.monitors.get(key);
      if (monitor === undefined) {
        monitor = new LimitMonitor(watched, active === undefined ? null : levelOf(active));
        this.monitors.set(key, monitor);
      }
      monitor.quantity = watched;
      // A reading that is old or faulty says nothing about the limits.
      const level = monitor.update(reading.quality === "VALID" ? reading.value : null, now);
      if (active !== undefined && (active.latched || levelOf(active) === level)) continue;
      if (active !== undefined) {
        this.retire(active);
        if (level === null && active.severity === "CRITICAL") this.recover();
      }
      if (level === null) continue;
      this.open({
        ...alarmOf(quantity, level), source: reading.metric_id,
        activation_condition: `${level} ${watched.limits[level]} ${quantity.unit}`,
        ...(reading.instance === undefined ? {} : { instance_id: reading.instance }),
      });
    }
  }

  /** Whether the reading behind a limit alarm still asks for it. */
  private limitHolds(alarm: Alarm): boolean {
    const level = this.monitors.get(`${alarm.source}#${alarm.instance_id ?? ""}`)?.level ?? null;
    return level !== null && levelOf(alarm) === level;
  }

  private open(subject: Omit<Alarm, "alarm_id" | "started_at" | "updated_at" | "active">): void {
    const now = this.clock.wall().toISOString();
    const alarm: Alarm = { alarm_id: randomUUID(), ...subject, started_at: now, updated_at: now, active: true };
    this.alarms.set(alarm.alarm_id, alarm);
    if (alarm.severity === "CRITICAL") {
      this.moveTransmitter("FAULT_MUTED");
      // An order that was on its way may still arrive: the mute is then tracked and sent until it is confirmed.
      const pending = this.txRequest?.status === "REQUESTED";
      this.arming = null;
      if (pending) this.endRequest("UNCONFIRMED");
      else this.subsystem.orderMute();
    }
    this.emit("FAULT_RAISED", alarm.severity, { alarm_id: alarm.alarm_id, code: alarm.code, source: alarm.source });
  }

  activeAlarm(code: string): Alarm | undefined {
    return [...this.alarms.values()].find((alarm) => alarm.code === code && alarm.active);
  }

  latchedFault(): boolean {
    return [...this.alarms.values()].some((alarm) => alarm.active && alarm.latched);
  }

  raise(code: string): void {
    const condition = CONDITIONS[code];
    if (condition === undefined || this.activeAlarm(code)) return;
    this.open({ code, severity: condition.severity, source: SOURCE_ID, latched: condition.latched, ...condition.describe?.(this) });
  }

  private close(code: string): void {
    const alarm = this.activeAlarm(code);
    if (alarm === undefined) return;
    this.retire(alarm);
    // The link with the supervisor is the one critical alarm that closes by itself; what it stopped stays stopped.
    if (code === "SUPERVISOR_HEARTBEAT_LOST") this.recover();
  }

  private retire(alarm: Alarm): void {
    alarm.active = false;
    alarm.updated_at = this.clock.wall().toISOString();
    // Closed alarms are kept as history, but not for ever.
    const closed = [...this.alarms.values()].filter((item) => !item.active);
    if (closed.length > EVENTS_KEPT) this.alarms.delete((closed[0] as Alarm).alarm_id);
    this.emit("FAULT_CLEARED", alarm.severity, { alarm_id: alarm.alarm_id, code: alarm.code, source: alarm.source });
  }

  private alarm(id: string): Alarm {
    const alarm = this.alarms.get(id);
    if (alarm === undefined) throw new ApiError("NOT_FOUND");
    return alarm;
  }

  rdsSourcesView() {
    return this.rdsSources.view(this.rds.when(this.programme.view().time_zone));
  }

  testRdsSource(source: unknown) {
    return this.rdsSources.test(source, this.rds.when(this.programme.view().time_zone));
  }

  /** Records who saw it first; the alarm stays as it is. A closed one keeps in updated_at the time it was closed. */
  acknowledge(id: string, actor: string): Alarm {
    const alarm = this.alarm(id);
    if (alarm.acknowledged_by !== undefined) return alarm;
    alarm.acknowledged_by = actor;
    if (alarm.active) alarm.updated_at = this.clock.wall().toISOString();
    this.emit("ALARM_ACKNOWLEDGED", "INFO", { alarm_id: id, actor });
    return alarm;
  }

  /** The authorised procedure for a latched alarm: only when the cause is verified gone. */
  clearFault(id: string): Alarm {
    const alarm = this.alarm(id);
    if (!alarm.active) throw new ApiError("INVALID_STATE", "The alarm is already closed.");
    if (this.simulator.health() === "UNKNOWN") throw new ApiError("BUSY", "Without fresh telemetry the cause cannot be verified.");
    const holds = levelOf(alarm) !== null ? this.limitHolds(alarm)
      : alarm.code === NODE_ALARM ? this.nodes.unknownAlarms().get(alarm.source)?.has(Number(alarm.instance_id)) === true
        : CONDITIONS[alarm.code]?.holds(this);
    if (holds !== false) throw new ApiError("INTERLOCK_OPEN", "The cause of the fault is still there.");
    this.retire(alarm);
    this.recover();
    return alarm;
  }

  /** With no critical alarm left the fault is over. It goes back to STOPPED, never towards transmission. */
  private recover(): void {
    if (this.transmitter === "FAULT_MUTED" && !this.activeAlarms().some((item) => item.severity === "CRITICAL")) {
      this.moveTransmitter("RECOVERY_REQUIRED");
      this.moveTransmitter("STOPPED");
    }
  }

  private moveTransmitter(next: TransmitterState): void {
    if (!TRANSMITTER_TRANSITIONS[this.transmitter].includes(next)) return;
    this.transmitter = next;
    this.emit(next, next === "FAULT_MUTED" ? "CRITICAL" : "INFO");
  }

  /** The first loss starts the count; a restart or a second loss does not move it. A reading that is missing is a loss. */
  private watchReference(): void {
    const source = this.simulator.referenceSource();
    const lost = source === null || source === "NONE";
    if (lost === (this.referenceLostAt !== null)) return;
    this.referenceLostAt = lost ? this.clock.wall().toISOString() : null;
    if (lost) this.emit("REFERENCE_LOST", "WARNING");
    else this.emit("REFERENCE_RECOVERED", "INFO");
  }

  /**
   * A person starts a new period without the reference, as Holdover.renew of SYNWAVE-CORE: FM only, and only the count
   * moves. It arms, starts and unmutes nothing, and closes no alarm.
   */
  renewHoldover(actor: string, confirm: unknown) {
    const refuse = (reason: string, message: string) => new ApiError("INVALID_STATE", message, { reason });
    if (confirm !== true) throw refuse("confirmation_required", "Renewing needs a confirmation.");
    if (this.simulator.referenceSource() === null) throw new ApiError("BUSY", "Without a fresh reading the reference is unknown.");
    if (this.simulator.localOnly() !== false) throw new ApiError("LOCAL_ONLY");
    this.watchReference();
    if (this.referenceLostAt === null) throw refuse("reference_present", "There is a reference: nothing is counted.");
    if (Object.entries(this.simulator.values).some(([key, value]) => /^dab\.\d+\.enabled$/.test(key) && value === true)) {
      throw refuse("dab_needs_reference", "A DAB channel is enabled: DAB waits for the reference.");
    }
    if (!this.config.timing.holdover_fm_s) throw refuse("period_not_configured", "No time without a reference is configured.");
    this.referenceLostAt = this.clock.wall().toISOString();
    this.emit("HOLDOVER_RENEWED", "WARNING", { actor });
    return this.transmitterView();
  }

  private referenceView() {
    const lostAt = this.referenceLostAt;
    const left = (period: number | undefined) =>
      (lostAt === null ? null : holdoverRemaining(Date.parse(lostAt), this.clock.wall().getTime(), period));
    return {
      source: this.simulator.referenceSource(),
      lost_at: lostAt,
      remaining_s: { fm: left(this.config.timing.holdover_fm_s), dab: left(this.config.timing.holdover_dab_s) },
    };
  }

  /** How far the time of day can be trusted. What cannot be told is UNSYNCED. */
  private timeQuality(): "SYNCED" | "HOLDOVER" | "UNSYNCED" {
    const lostAt = this.referenceLostAt;
    if (lostAt === null) {
      const source = this.simulator.referenceSource();
      return source === null || source === "NONE" ? "UNSYNCED" : "SYNCED";
    }
    const elapsed = (this.clock.wall().getTime() - Date.parse(lostAt)) / 1000;
    // A clock that reads earlier than the loss says nothing about itself.
    return elapsed >= 0 && elapsed <= this.config.timeHoldoverS ? "HOLDOVER" : "UNSYNCED";
  }

  /** The time reference and the tuning of the oscillator. Simulation. */
  clockView() {
    const found = this.simulator.ocxo();
    let exhaustion: string | null = null;
    if (found !== null && found.percent_per_day > 0) {
      const days = (100 - found.used_percent) / found.percent_per_day;
      // Further than a hundred years says nothing.
      if (days <= 36_500) exhaustion = new Date(this.clock.wall().getTime() + Math.max(0, days) * 86_400_000).toISOString().slice(0, 10);
    }
    return {
      simulated: true as const, reference: this.referenceView(), time_quality: this.timeQuality(),
      ocxo: { tune_used_percent: found?.used_percent ?? null, exhaustion_date: exhaustion },
    };
  }

  /** What is present. `arm` is towards the simulated supervisor only; no figure of a real unit is known. */
  capabilities() {
    const { config } = this;
    const services = [
      "programme", "rds", "nodes",
      ...(config.mqttUrl === "" ? [] : ["mqtt"]),
      ...(config.notices.url === "" ? [] : ["webhook"]),
      ...(config.update.upload || config.update.github ? ["updates"] : []),
      ...(config.dataDir === "" ? [] : ["backup"]),
    ];
    return {
      simulated: true, evidence: "simulator", transmit: "never", simulator_control: config.simulatorControl,
      arm: config.armEnabled, modes: ["SIMULATION"], dac_module: null, max_carriers: { fm: null, dab: null },
      pa: false, analyzer: this.analyzer.enabled, pair: false, input_modules: this.inputs.modules().modules.filter((module) => module.status === "authorized").map((module) => module.id), services,
    };
  }

  /** Why the unit is where it is, as far as the server knows. */
  private stateReason(canonical: CanonicalState): "OPERATOR" | "NO_CONFIG" | null {
    if (canonical !== "DISARMED_READY") return null;
    if (this.generation === 0) return "NO_CONFIG";
    return this.muteRequest === null ? null : "OPERATOR";
  }

  transmitterView() {
    // With the server itself stopped and healthy, the supervisor says where the unit is.
    const supervised = this.supervisor !== null && this.transmitter === "STOPPED" ? (this.supervisor.state() ?? "DISCOVERY") : null;
    const canonical = supervised ?? canonicalState(this.transmitter, this.subsystem.disarmed());
    const localOnly = this.simulator.localOnly();
    const mute = this.subsystem.muteConfirmed();
    const request = this.muteRequest;
    return {
      ...(request === null ? {} : {
        mute_request: {
          // A confirmation is not repeated once the reading that gave it is gone.
          status: request.status === "CONFIRMED" && mute !== true ? "UNCONFIRMED" as const : request.status,
          requested_at: request.requestedAt,
          deadline: request.deadline,
        },
      }),
      mute_feedback: this.subsystem.muteReadings(),
      reference: this.referenceView(),
      // A lock that cannot be read is taken as set.
      local_only: { locked: localOnly !== false, readable: localOnly !== null },
      state: this.transmitter,
      canonical_state: canonical,
      reason: this.stateReason(canonical),
      rf_condition: rfCondition(supervised === "TX_ACTIVE" ? "TX_ACTIVE" : this.transmitter, mute),
      // Nothing real is on air: a simulated emission shows in canonical_state and rf_condition.
      transmit: "inhibited",
      blockers: this.blockers(),
      ...this.airView(),
    };
  }

  /**
   * With arming switched on the supervisor says which conditions are not met. Otherwise, or without a fresh reading,
   * nothing reports them, so every one of them blocks.
   */
  private blockers(): TxCondition[] {
    const faultFree = !this.latchedFault() && (this.supervisor === null || this.supervisor.fault() === "");
    const read = this.config.armEnabled ? this.supervisor?.blockers() ?? null : null;
    if (read !== null) return faultFree ? read : [...read, "NO_LATCHED_FAULT"];
    return txBlockers({ NO_LATCHED_FAULT: { value: faultFree, ageMs: this.simulator.ageMs(), limitMs: this.config.freshnessMs } });
  }

  private airView() {
    const request = this.txRequest;
    const arming = this.arming;
    const armed = arming !== null && this.clock.mono() < arming.expiresAt && this.supervisor?.state() === "ARMED_MUTED";
    return {
      ...(request === null ? {} : {
        tx_request: {
          kind: request.kind, status: request.status, requested_at: request.requestedAt, deadline: request.deadline,
          ...(request.detail === undefined ? {} : { detail: request.detail }),
        },
      }),
      ...(armed ? {
        arm: { arm_id: arming.id, expires_at: arming.expiresWall, summary_digest: arming.digest, summary: { ...arming.summary } },
      } : {}),
    };
  }

  /** What an order towards the air needs before anything is sent. The supervisor still decides. */
  private airGate(): SupervisorLink {
    const link = this.supervisor;
    if (link === null || !this.config.armEnabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "Arming is switched off.");
    if (this.simulator.localOnly() !== false) throw new ApiError("LOCAL_ONLY");
    if (this.latchedFault() || this.transmitter !== "STOPPED") throw new ApiError("FAULT_LATCHED");
    if (link.state() === null || this.simulator.health() === "UNKNOWN") throw new ApiError("BUSY");
    if (!link.simulated()) throw new ApiError("UNSUPPORTED_CAPABILITY", "Only a simulated supervisor may be armed.");
    if (link.state() === "FAULT_LATCHED" || link.fault() !== "") throw new ApiError("FAULT_LATCHED");
    if (this.muteRequest !== null && this.muteRequest.status !== "CONFIRMED") {
      throw new ApiError("INVALID_STATE", "A mute is still pending.");
    }
    if (this.txRequest?.status === "REQUESTED") throw new ApiError("INVALID_STATE", "An order is still pending.");
    // What the supervisor reads as not met is named here; it would refuse the order for it anyway.
    const unmet = link.blockers() ?? [];
    if (unmet.includes("CLOCKS_VALID")) throw new ApiError("CLOCK_NOT_READY");
    if (unmet.includes("REFERENCE_OK")) throw new ApiError("REFERENCE_REQUIRED");
    this.equipmentGate();
    if (this.ceilingMissing()) {
      throw new ApiError("INVALID_STATE", "No ceiling of the output level is set.", { reason: "no_level_ceiling" });
    }
    return link;
  }

  private summaryOf(destination: Destination): ArmSummary {
    return {
      mode: "SIMULATION", destination, config_generation: this.generation, boot_id: this.bootId,
      warnings: [...new Set(this.activeAlarms().map((alarm) => alarm.code))].sort(), simulated: true,
    };
  }

  private newRequest(kind: TxRequest["kind"], who: Who): TxRequest {
    const now = this.clock.wall().getTime();
    const request: TxRequest = {
      kind, status: "REQUESTED", who, requestedAt: new Date(now).toISOString(),
      deadline: new Date(now + this.config.muteConfirmMs).toISOString(), expiresAt: this.clock.mono() + this.config.muteConfirmMs,
    };
    this.txRequest = request;
    this.emit(`${kind.toUpperCase()}_REQUESTED`, "INFO", { actor: who.actor });
    return request;
  }

  /** Sends one order once. An answer that comes after a mute, a stop or the deadline changes nothing. */
  private send(link: SupervisorLink, request: TxRequest, order: Parameters<SupervisorLink["orderAir"]>[0]): void {
    link.orderAir(order, (answer) => {
      if (this.txRequest !== request || request.status !== "REQUESTED") return;
      if (answer === null) this.endRequest("UNCONFIRMED");
      else if ("refused" in answer) this.endRequest("REFUSED", answer.refused);
      else {
        if (request.armed !== undefined && "armId" in answer) {
          request.armed.supervisorId = answer.armId;
          request.armed.expiresInMs = answer.expiresInMs;
        }
        request.afterReading = link.mark();
      }
    });
  }

  /** The first order: asks the simulated supervisor to arm. A reading confirms it. */
  requestArm(who: Who, parameters: Record<string, unknown>) {
    const link = this.airGate();
    const { config_generation: generation, boot_id: boot, destination } = parameters;
    if (typeof generation !== "number" || typeof boot !== "string" || !DESTINATIONS.includes(destination as Destination)) {
      throw new ApiError("INVALID_SCHEMA", "config_generation, boot_id and destination (ANTENNA or LOAD) are needed.");
    }
    if (boot !== this.bootId || generation !== this.generation) throw new ApiError("STALE_REVISION");
    if (link.state() !== "DISARMED_READY") throw new ApiError("INVALID_STATE", "The unit is not disarmed and ready.");
    // The confirmed mute is over: from here the readings may stop reading as muted.
    this.muteRequest = null;
    this.arming = null;
    const request = this.newRequest("arm", who);
    request.armed = { supervisorId: 0, expiresInMs: 0, destination: destination as Destination };
    this.send(link, request, { action: "arm" });
    return this.transmitterView();
  }

  /** The second order, the confirmation of the first: the arming and the digest of what was read. */
  requestActivate(who: Who, parameters: Record<string, unknown>) {
    const link = this.airGate();
    const { arm_id: id, summary_digest: digest } = parameters;
    if (typeof id !== "string" || typeof digest !== "string") throw new ApiError("INVALID_SCHEMA", "arm_id and summary_digest are needed.");
    const arming = this.arming;
    if (arming === null || arming.id !== id) throw new ApiError("INVALID_STATE", "There is no such arming.");
    if (this.clock.mono() >= arming.expiresAt) throw new ApiError("EXPIRED");
    if (link.state() !== "ARMED_MUTED") throw new ApiError("INVALID_STATE", "The unit is not armed.");
    if (digest !== arming.digest) throw new ApiError("STALE_REVISION", "That is not the digest of this arming.");
    if (digestOfSummary(this.summaryOf(arming.summary.destination)) !== arming.digest) {
      this.inhibit();
      throw new ApiError("STALE_REVISION", "What the summary said has changed; the unit is disarmed.");
    }
    this.arming = null;
    this.send(link, this.newRequest("activate", who), { action: "activate", arm_id: arming.supervisorId });
    return this.transmitterView();
  }

  /** Confirms the pending order by a reading, or gives it up at its deadline. */
  private watchAir(): void {
    const request = this.txRequest;
    const link = this.supervisor;
    if (link === null || request === null || request.status !== "REQUESTED") return;
    if (this.clock.mono() >= request.expiresAt) {
      this.endRequest("UNCONFIRMED");
      return;
    }
    if (request.afterReading === undefined || link.readingNumber() <= request.afterReading) return;
    const { rf_permit: permit, rf_silent: silent } = link.muteReadings();
    if (request.kind === "activate") {
      if (link.state() === "TX_ACTIVE" && permit === true && silent === false) this.endRequest("CONFIRMED");
      return;
    }
    if (link.state() !== "ARMED_MUTED" || request.armed === undefined) return;
    const summary = this.summaryOf(request.armed.destination);
    this.arming = {
      id: `a-${randomUUID().slice(0, 8)}`, supervisorId: request.armed.supervisorId,
      expiresAt: this.clock.mono() + request.armed.expiresInMs,
      expiresWall: new Date(this.clock.wall().getTime() + request.armed.expiresInMs).toISOString(),
      summary, digest: digestOfSummary(summary),
    };
    this.endRequest("CONFIRMED");
  }

  /** Records the end of an order. Without a confirmation the RF is asked off: that direction is always safe. */
  private endRequest(status: Exclude<TxStatus, "REQUESTED">, detail?: string): void {
    const request = this.txRequest;
    if (request === null) return;
    request.status = status;
    if (detail !== undefined) request.detail = detail;
    this.record({ ...request.who, action: `transmitter.${request.kind}`, target: "transmitter", outcome: status });
    this.emit(`${request.kind.toUpperCase()}_${status}`, status === "CONFIRMED" ? "INFO" : "WARNING", { actor: request.who.actor });
    if (status === "UNCONFIRMED") this.muteNow();
  }

  private interrupt(): void {
    for (const record of this.transactions.values()) {
      if (UNCOMMITTED.includes(record.txn.state)) this.move(record, "ABORTED");
    }
  }

  private move(record: Record_, state: ConfigState, error?: AbiError): void {
    if (!canMoveConfig(record.txn.state, state)) {
      throw new ApiError("INVALID_STATE", `A transaction cannot go from ${record.txn.state} to ${state}.`);
    }
    record.txn = { ...record.txn, state };
    if (error !== undefined) record.txn.error_code = error;
    this.emit("CONFIG_TRANSACTION", state === "ROLLBACK_REQUIRED" ? "ERROR" : "INFO", { txn_id: record.txn.txn_id, state }, record.txn.txn_id);
  }

  private expire(record: Record_): void {
    if (UNCOMMITTED.includes(record.txn.state) && this.clock.mono() >= record.expiresAt) this.move(record, "EXPIRED", "TXN_EXPIRED");
  }

  private transaction(id: string): Record_ {
    const record = this.transactions.get(id);
    if (record === undefined) throw new ApiError("NOT_FOUND");
    this.expire(record);
    return record;
  }

  view(id: string): Transaction & { report: { rule: string; result: RuleResult }[] } {
    const record = this.transaction(id);
    return { ...record.txn, report: record.report };
  }

  /** A repeat with the same settings returns what is on record; another content under the same identifier is refused. */
  createTransaction(txnId: string, baseGeneration: number, settings: Settings) {
    const digest = digestOf(settings);
    const known = this.transactions.get(txnId);
    if (known !== undefined) {
      if (known.txn.payload_digest !== digest) throw new ApiError("ID_CONFLICT");
      return this.view(txnId);
    }
    if (!this.config.transactionsEnabled) throw new ApiError("INVALID_STATE", "Configuration transactions are switched off.");
    if (Object.keys(settings).length > this.config.transactionMaxSettings) {
      throw new ApiError("INVALID_SCHEMA", `A transaction may carry at most ${this.config.transactionMaxSettings} settings.`);
    }
    if (Object.keys(settings).some((key) => specOf(key) !== null)) {
      throw new ApiError("INVALID_SCHEMA", "A setting of the catalog is written with /api/v1/settings.");
    }
    if (baseGeneration !== this.generation) throw new ApiError("STALE_REVISION");
    const open = [...this.transactions.values()].filter((record) => UNCOMMITTED.includes(record.txn.state)).length;
    if (open >= this.config.transactionMaxOpen) throw new ApiError("RESOURCE_EXHAUSTED", "Too many transactions are open.");
    if (this.transactions.size >= TRANSACTIONS_KEPT) throw new ApiError("RESOURCE_EXHAUSTED");
    const expiresAt = this.clock.mono() + this.config.transactionTtlMs;
    this.transactions.set(txnId, {
      txn: {
        txn_id: txnId, boot_id: this.bootId, base_generation: baseGeneration, target_generation: baseGeneration + 1, payload_digest: digest,
        state: "CREATED", deadline: new Date(this.clock.wall().getTime() + this.config.transactionTtlMs).toISOString(),
      },
      settings: { ...settings },
      expiresAt,
      report: [],
    });
    this.emit("CONFIG_TRANSACTION", "INFO", { txn_id: txnId, state: "CREATED" }, txnId);
    return this.view(txnId);
  }

  stage(id: string) {
    this.move(this.transaction(id), "STAGED");
    return this.view(id);
  }

  /** A rule that could not be evaluated does not pass: the transaction stays staged. A blocking rule rejects it. */
  validate(id: string) {
    const record = this.transaction(id);
    if (record.txn.state !== "STAGED") throw new ApiError("INVALID_STATE", "Only a staged transaction is validated.");
    const compatible = this.simulator.hardwareCompatible();
    const limits = this.config.transactionLimits;
    const broken = limits === null ? [] : violations(record.settings, limits);
    record.report = [
      { rule: "settings_shape", result: "PASS" },
      { rule: "settings_limits", result: broken.length === 0 ? "PASS" : "BLOCK" },
      { rule: "hardware_compatibility", result: compatible === null ? "NOT_EVALUATED" : compatible ? "PASS" : "BLOCK" },
    ];
    const results = record.report.map((line) => line.result);
    if (passes(results)) this.move(record, "VALIDATED");
    else if (results.includes("BLOCK")) this.move(record, "REJECTED", broken.length > 0 ? "OUT_OF_RANGE" : "HW_PROFILE_MISMATCH");
    if (!passes(results)) {
      throw new ApiError("INCOMPATIBLE_HARDWARE", undefined, {
        report: record.report, state: record.txn.state, ...(broken.length > 0 ? { violations: broken } : {}),
      });
    }
    return this.view(id);
  }

  prepare(id: string) {
    this.move(this.transaction(id), "PREPARED");
    return this.view(id);
  }

  abort(id: string) {
    this.move(this.transaction(id), "ABORTED");
    return this.view(id);
  }

  /** Commit and readback in one step: complete only when what is read back is what was asked. */
  commit(id: string) {
    const record = this.transaction(id);
    const blockers = commitBlockers(record.txn, {
      bootId: this.bootId,
      activeGeneration: this.generation,
      stagedDigest: digestOf(record.settings),
      expired: this.clock.mono() >= record.expiresAt,
      muteConfirmed: this.subsystem.muteConfirmed(),
      disarmed: this.subsystem.disarmed(),
      hardwareCompatible: this.simulator.hardwareCompatible(),
      latchedFault: this.latchedFault(),
    });
    if (blockers.length > 0) {
      const code = record.txn.state === "PREPARED" ? "INTERLOCK_OPEN" : "INVALID_STATE";
      throw new ApiError(code, "The commit is blocked.", { blockers, state: record.txn.state });
    }
    this.move(record, "COMMITTED");
    const before = { ...this.settings };
    this.simulator.apply(record.settings);
    const read = this.simulator.readback();
    if (read !== null && digestOf(read) === record.txn.payload_digest) {
      this.generation = record.txn.target_generation;
      this.settings = read;
      this.move(record, "COMPLETE");
    } else {
      this.move(record, "ROLLBACK_REQUIRED", "READBACK_MISMATCH");
      // Without the switch, or when the old settings cannot be read back either, an authorised person has to close it.
      if (!(this.config.transactionAutoRevert && this.revert(before, record.txn.txn_id))) this.raise("CONFIG_ROLLBACK_REQUIRED");
    }
    return this.view(id);
  }

  /** Puts the settings in force before the commit back and reads them back; true only when what is read is what was there. */
  private revert(before: Settings, correlation: string): boolean {
    this.simulator.restore(before);
    const read = this.simulator.readback();
    const restored = read !== null && digestOf(read) === digestOf(before);
    this.emit("CONFIG_REVERTED", restored ? "WARNING" : "ERROR", { txn_id: correlation, restored }, correlation);
    return restored;
  }

  /**
   * A request to mute. It is never refused for the state of the server, and it is only a request: it stays REQUESTED
   * until later readings confirm it (see watchMute). It also stops: any arming and any pending order are dropped.
   * A repeat while one is pending or unconfirmed, or while its alarm
   * is open, is the same request: the deadline does not move and it does not go back to REQUESTED.
   */
  inhibit() {
    this.txRequest = null;
    this.arming = null;
    this.muteNow();
    return this.transmitterView();
  }

  private muteNow(): void {
    this.emit("STOP_REQUESTED", "INFO");
    if (this.muteRequest === null || (this.muteRequest.status === "CONFIRMED" &&
      !this.activeAlarm("RF_MUTE_UNCONFIRMED") && !this.activeAlarm("RF_MUTE_FEEDBACK_MISMATCH"))) {
      const now = this.clock.wall().getTime();
      this.muteRequest = {
        status: "REQUESTED",
        requestedAt: new Date(now).toISOString(),
        deadline: new Date(now + this.config.muteConfirmMs).toISOString(),
        expiresAt: this.clock.mono() + this.config.muteConfirmMs,
        afterReading: this.subsystem.mark(),
        mismatch: false,
      };
    }
    this.subsystem.orderMute();
  }

  /**
   * CONFIRMED only when the three mute readings, fresh and taken after the request, agree; UNCONFIRMED when the deadline
   * passes or the agreement is lost. While unconfirmed, a reading that contradicts the mute marks it as a mismatch.
   */
  private watchMute(): void {
    const request = this.muteRequest;
    if (request === null) return;
    const muted = this.subsystem.muteConfirmed();
    const read = muted === true && this.subsystem.readingNumber() > request.afterReading;
    let next: MuteStatus = request.status;
    if (request.status === "REQUESTED") {
      if (this.clock.mono() >= request.expiresAt) next = "UNCONFIRMED";
      else if (read) next = "CONFIRMED";
    } else if (request.status === "UNCONFIRMED") {
      // A late confirmation is shown, but the alarm stays until an authorised person closes it.
      if (read) next = "CONFIRMED";
    } else if (muted !== true) {
      next = "UNCONFIRMED";
    }
    if (next === "UNCONFIRMED" && muted === false) request.mismatch = true;
    else if (next === "CONFIRMED") request.mismatch = false;
    if (next === request.status) return;
    request.status = next;
    if (next === "CONFIRMED") this.emit("MUTE_CONFIRMED", "INFO");
    else this.emit("MUTE_UNCONFIRMED", "ERROR");
  }

  setFault(fault: Fault, active: boolean): void {
    if (active) this.simulator.faults.add(fault);
    else this.simulator.faults.delete(fault);
    this.tick();
  }
}
