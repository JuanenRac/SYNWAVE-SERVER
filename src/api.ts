// =============================================================================
// SYNWAVE - src/api.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the API (draft, described in docs/API.md), without the HTTP
// framework: authentication, roles, commands and their idempotency.
import { DisplayTime } from "./displayTime.ts";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { Accounts } from "./accounts.ts";
import { reduceWaterfall, WATERFALL_COLS_MAX, WATERFALL_ROWS_MAX } from "./analyzer.ts";
import { exportTrail } from "./auditChain.ts";
import { BackupSchedule } from "./backupSchedule.ts";
import { quantityCatalog, settingsCatalog } from "./catalog.ts";
import { readDabChain, type DabChain } from "./dabChain.ts";
import { outputsOf } from "./outputs.ts";
import { hideChainAddresses, hideDestinations, hideSettingAddresses, seesAddresses } from "./privacy.ts";
import { API_ERRORS, ApiError, type ApiErrorCode } from "./errors.ts";
import { POINTS_MAX, rangeOf } from "./history.ts";
import { CHANNEL_IDS, type ChannelId } from "./noticeConfig.ts";
import { noticesOff } from "./notices.ts";
import { preflight } from "./preflight.ts";
import { monthlyReport } from "./report.ts";
import { PREVIEW_DAYS_MAX } from "./programme/service.ts";
import { RoleStore } from "./roles.ts";
import { ACTIONS, authorise, identify, type Action, type Identity, type Security, permissionsOf, settingsPermissionsOf } from "./security.ts";
import { checkSchema, isObject } from "./schema.ts";
import { FAULTS, type Fault, type Settings } from "./simulator.ts";
import { SETTINGS_MAX, type System } from "./system.ts";

const COMMANDS_KEPT = 10_000;
/** Never held back by the age of the command, a full server or failed authentications. */
const TAKES_RF_OFF = ["/api/v1/rf/inhibit", "/api/v1/transmitter/stop"];

export interface Request {
  method: string;
  /** Path with its query string. */
  url: string;
  authorization?: string;
  body?: unknown;
  /** Address of the caller, to hold back repeated failed authentications. */
  address: string;
}

export interface Response {
  status: number;
  body: Record<string, unknown>;
}

interface CommandResult {
  command_id: string;
  operation_id: string;
  outcome: "ACCEPTED" | "REJECTED" | "CONFLICT";
  detail?: string;
}

interface Command {
  command_id: string;
  actor: string;
  target: string;
  action: string;
  revision?: string;
  timestamp_utc: string;
  reason?: string;
  parameters?: Record<string, unknown>;
}

interface Operation {
  fingerprint: string;
  response: Response;
  keptUntil: number;
}

interface Context {
  identity: Identity;
  params: string[];
  query: URLSearchParams;
}

interface Query {
  method: "GET";
  path: string;
  /** "any": whoever is signed in, whatever the role may read. */
  permission: Action | "any";
  run: (context: Context) => unknown;
}

interface Order {
  method: "POST";
  path: string;
  permission: Action;
  action: string;
  /** A second action the same route takes, for an order and its ending. */
  also?: string;
  /** The target the command has to name. */
  target: (params: string[], parameters: Record<string, unknown>) => string | undefined;
  run: (command: Command, context: Context) => unknown;
}

/** An optional whole number of the query, from 1 to `max`; null when it is not there. */
function atMost(query: URLSearchParams, name: string, max: number): number | null {
  const raw = query.get(name);
  if (raw === null) return null;
  if (!/^[0-9]{1,6}$/.test(raw) || Number(raw) < 1 || Number(raw) > max) {
    throw new ApiError("INVALID_SCHEMA", `${name} is a whole number from 1 to ${max}.`);
  }
  return Number(raw);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function identifier(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    throw new ApiError("INVALID_SCHEMA", `${name} must be 1 to 64 letters, digits, dots, hyphens or underscores.`);
  }
  return value;
}

/** A flat object of numbers, texts and booleans. Which radio parameters exist is not defined yet. */
function settingsOf(value: unknown): Settings {
  const entries = isObject(value) ? Object.entries(value) : [];
  const valid = entries.length > 0 && entries.length <= SETTINGS_MAX && entries.every(([key, item]) =>
    /^[a-z][a-z0-9_.]{0,63}$/.test(key) && (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item)) ||
      (typeof item === "string" && item.length <= 256)));
  if (!valid) throw new ApiError("INVALID_SCHEMA", `settings must hold 1 to ${SETTINGS_MAX} numbers, texts or booleans.`);
  return Object.fromEntries(entries) as Settings;
}

const loopback = (address: string): boolean => address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");

export class Api {
  readonly system: System;
  readonly security: Security;
  /** The users with a password; the tokens of the security file work beside them. */
  readonly accounts: Accounts;
  /** The backups the server makes by itself; server.ts asks it at intervals. */
  readonly backups: BackupSchedule;
  /** The roles of each action as an administrator left them. */
  readonly roles: RoleStore;
  /** The clock the screens show; server.ts starts its time queries. */
  readonly displayTime: DisplayTime;
  private readonly operations = new Map<string, Operation>();
  private readonly byOperationId = new Map<string, Response>();
  private readonly failures = new Map<string, { count: number; since: number }>();

  constructor(system: System, security: Security) {
    this.system = system;
    this.security = security;
    this.displayTime = new DisplayTime(system.config.dataDir === "" ? null : system.config.dataDir);
    this.roles = new RoleStore(security, system.config.dataDir, () => system.config.rolesEdit);
    system.roles = this.roles;
    this.accounts = new Accounts(system.config, system.clock, security.users.map((user) => user.actor));
    this.backups = new BackupSchedule(system, this.accounts);
  }

  private heldBack(address: string): boolean {
    const entry = this.failures.get(address);
    return entry !== undefined && this.system.clock.mono() - entry.since < 60_000 && entry.count >= this.system.config.authFailuresPerMinute;
  }

  private countFailure(address: string): void {
    const now = this.system.clock.mono();
    if (this.failures.size >= 1000) {
      for (const [key, entry] of this.failures) if (now - entry.since >= 60_000) this.failures.delete(key);
    }
    const entry = this.failures.get(address);
    if (entry === undefined || now - entry.since >= 60_000) this.failures.set(address, { count: 1, since: now });
    else entry.count += 1;
  }

  /**
   * Who failed attempts are counted against. The header is believed only when switched on, from a proxy of this computer,
   * and when it holds exactly one address.
   */
  clientAddress(request: IncomingMessage): string {
    const peer = request.socket.remoteAddress ?? "";
    const given = request.headers["x-forwarded-for"];
    const local = loopback(peer);
    return this.system.config.trustProxy && local && typeof given === "string" && isIP(given) !== 0 ? given : peer;
  }

  /** The user behind a request. An address with too many failures is held back, except to ask for a mute. */
  authenticate(address: string, authorization: string | undefined, muteRequest = false, screenToo = false): Identity {
    const token = /^Bearer (\S{1,512})$/.exec(authorization ?? "")?.[1] ?? "";
    const identity = identify(this.security, authorization) ?? this.accounts.session(token) ??
      (screenToo ? this.accounts.screenSession(token) : null);
    // without PIN sign-in the screen of the equipment asks nobody who they are: its token, on this computer only, may
    // programme and configure; from anywhere else it is a token like any other
    if (identity?.panel === true && !this.system.config.panelPin) {
      delete identity.panel;
      if (loopback(address)) identity.local = true;
    }
    if (this.heldBack(address) && !(muteRequest && identity !== null)) throw new ApiError("RATE_LIMITED");
    if (identity === null) {
      if (authorization !== undefined) this.countFailure(address);
      throw new ApiError("UNAUTHENTICATED");
    }
    return identity;
  }

  /**
   * Whether a header that was accepted before still may read, for a channel that stays open. Nothing is counted against
   * the address: a channel of a closed session is not somebody guessing.
   */
  stillReads(authorization: string): boolean {
    const identity = identify(this.security, authorization) ??
      this.accounts.session(/^Bearer (\S{1,512})$/.exec(authorization)?.[1] ?? "");
    return identity !== null && this.security.permissions.read.includes(identity.role);
  }

  /** Whether the header brings the token of /metrics; wrong ones count against the address as any other. */
  metricsAllowed(address: string, authorization: string | undefined): boolean {
    return this.tokenMatches(address, authorization, this.system.config.metricsTokenSha256);
  }

  /** Whether the header brings the one token of a route of its own, given by its digest; wrong ones count. */
  tokenMatches(address: string, authorization: string | undefined, expected: string): boolean {
    const token = /^Bearer (\S{1,512})$/.exec(authorization ?? "")?.[1];
    if (this.heldBack(address)) throw new ApiError("RATE_LIMITED");
    const allowed = token !== undefined && createHash("sha256").update(token).digest("hex") === expected;
    if (!allowed && authorization !== undefined) this.countFailure(address);
    return allowed;
  }

  private envelope(data: unknown, error?: ApiError): Record<string, unknown> {
    const requestId = randomUUID();
    const body: Record<string, unknown> = {
      request_id: requestId,
      timestamp_utc: this.system.clock.wall().toISOString(),
      system_boot_id: this.system.bootId,
      config_generation: this.system.generation,
      status: error === undefined ? "ok" : "error",
    };
    if (data !== undefined) body.data = data;
    if (error !== undefined) {
      body.error = {
        code: error.code, message: error.message, retryable: API_ERRORS[error.code].retryable, correlation_id: requestId,
        ...(error.details === undefined ? {} : { details: error.details }),
      };
    }
    return body;
  }

  failure(code: ApiErrorCode): Response {
    const error = new ApiError(code);
    return { status: API_ERRORS[code].http, body: this.envelope(undefined, error) };
  }

  /** An answer with the envelope of the API, for routes served apart from this class. */
  reply(data: unknown): Response {
    return { status: 200, body: this.envelope(data) };
  }

  refusal(thrown: unknown, data?: unknown): Response {
    if (!(thrown instanceof ApiError)) console.error(thrown);
    const error = thrown instanceof ApiError ? thrown : new ApiError("INTERNAL_FAULT");
    return { status: API_ERRORS[error.code].http, body: this.envelope(data, error) };
  }

  /** What an authenticated reader gets at once, and again after losing events. */
  snapshot(): Record<string, unknown> {
    const system = this.system;
    return {
      boot_id: system.bootId,
      config_generation: system.generation,
      health: system.simulator.health(),
      transmitter: system.transmitterView(),
      alarms: [...system.alarms.values()].filter((alarm) => alarm.active),
      telemetry: system.simulator.telemetry(),
    };
  }

  private routes(): (Query | Order)[] {
    const system = this.system;
    const step = (name: "stage" | "validate" | "prepare" | "commit" | "abort"): Order => ({
      method: "POST", path: `/api/v1/config-transactions/:id/${name}`, permission: "configure", action: `config.${name}`,
      target: (params) => params[0], run: (_command, context) => system[name](context.params[0] as string),
    });
    const list: (Query | Order)[] = [
      {
        // Who the token belongs to and what that role may do, so that a client offers no more than that.
        method: "GET", path: "/api/v1/me", permission: "any",
        run: ({ identity }) => ({
          actor: identity.actor, role: identity.role,
          permissions: ACTIONS.filter((action) => permissionsOf(this.security, identity)[action].includes(identity.role)),
          // a PIN session of the screen: which has no configure, and may still write the equipment settings that need it
          ...(identity.screen === true && settingsPermissionsOf(this.security, identity).configure.includes(identity.role)
            ? { equipment_settings: true } : {}),
        }),
      },
      {
        method: "GET", path: "/api/v1/system", permission: "read",
        run: () => ({
          health: system.simulator.health(), transmitter: system.transmitterView(), config_generation: system.generation, simulated: true,
        }),
      },
      {
        method: "GET", path: "/api/v1/capabilities", permission: "read",
        run: () => system.capabilities(),
      },
      { method: "GET", path: "/api/v1/transmitter", permission: "read", run: () => system.transmitterView() },
      {
        method: "GET", path: "/api/v1/telemetry", permission: "read",
        run: () => ({ readings: system.simulator.telemetry(), ...(system.supervisor === null ? {} : { supervisor: system.supervisor.serviceView() }) }),
      },
      { method: "GET", path: "/api/v1/telemetry/fm", permission: "read", run: () => ({ channels: system.simulator.fm() }) },
      {
        method: "GET", path: "/api/v1/telemetry/dab", permission: "read",
        run: ({ identity }) => {
          const shown = seesAddresses(this.security, identity);
          const read = system.config.dabChains.flatMap((config, index) =>
            (config.file === "" ? [] : [{ channel: index + 1, chain: readDabChain(config, system.clock) }]));
          const seen = (chain: DabChain) => (shown ? chain : hideChainAddresses(chain));
          const first = read.find((item) => item.channel === 1);
          return {
            channels: shown ? system.simulator.dab() : hideDestinations(system.simulator.dab()),
            ...(first === undefined ? {} : { chain: seen(first.chain) }),
            // The list only when there is more than the multiplex a client of one already knows.
            ...(read.every((item) => item.channel === 1) ? {} : { chains: read.map((item) => ({ channel: item.channel, ...seen(item.chain) })) }),
          };
        },
      },
      { method: "GET", path: "/api/v1/outputs", permission: "read", run: () => outputsOf(system) },
      { method: "GET", path: "/api/v1/dab/multiplex", permission: "read", run: ({ query }) => system.multiplexView(query.get("channel")) },
      {
        method: "POST", path: "/api/v1/dab/multiplex", permission: "configure", action: "multiplex.apply", target: () => "multiplex",
        run: (command, { identity }) => system.sendMultiplex(identity, "apply", command.parameters?.confirm, command.parameters?.multiplex, command.parameters?.network, command.parameters?.sources, command.parameters?.channel),
      },
      {
        method: "POST", path: "/api/v1/dab/multiplex/revert", permission: "configure", action: "multiplex.revert", target: () => "multiplex",
        run: (command, { identity }) => system.sendMultiplex(identity, "revert", command.parameters?.confirm, undefined, undefined, undefined, command.parameters?.channel),
      },
      { method: "GET", path: "/api/v1/telemetry/catalog", permission: "read", run: () => ({ ...quantityCatalog }) },
      {
        method: "GET", path: "/api/v1/history", permission: "read",
        run: ({ query }) => {
          const metric = query.get("metric_id") ?? "";
          const instance = query.get("instance");
          const limit = query.get("limit") ?? "1000";
          if (!/^[a-z][a-z0-9_.]{0,63}$/.test(metric) || (instance !== null && !/^[a-z0-9_]{1,32}$/.test(instance))) {
            throw new ApiError("INVALID_SCHEMA", "metric_id is needed, with instance when there are several.");
          }
          if (!/^[0-9]{1,4}$/.test(limit) || Number(limit) < 1 || Number(limit) > POINTS_MAX) {
            throw new ApiError("INVALID_SCHEMA", `limit is a whole number from 1 to ${POINTS_MAX}.`);
          }
          const range = rangeOf(query.get("from"), query.get("to"), system.clock.wall().getTime());
          return system.history.series(metric, instance, range, Number(limit));
        },
      },
      {
        method: "GET", path: "/api/v1/history/export", permission: "read",
        run: ({ query }) => system.history.csv(query.get("metric_id"), rangeOf(query.get("from"), query.get("to"), system.clock.wall().getTime())),
      },
      {
        method: "GET", path: "/api/v1/analyzer", permission: "read",
        run: () => ({ ...system.analyzer.view("summary"), mask: system.analyzer.maskView() }),
      },
      ...(["spectrum", "fm", "dab"] as const).map((part): Query => ({
        method: "GET", path: `/api/v1/analyzer/${part}`, permission: "read", run: () => system.analyzer.view(part),
      })),
      {
        method: "GET", path: "/api/v1/analyzer/waterfall", permission: "read",
        run: ({ query }) => {
          const rows = atMost(query, "rows", WATERFALL_ROWS_MAX);
          const cols = atMost(query, "cols", WATERFALL_COLS_MAX);
          const view = system.analyzer.view("waterfall");
          return view.reading === null ? view : { ...view, reading: reduceWaterfall(view.reading, rows, cols) };
        },
      },
      {
        method: "GET", path: "/api/v1/settings", permission: "read",
        run: ({ identity }) => {
          const view = system.settingsView();
          return seesAddresses(this.security, identity) ? view : { ...view, values: hideSettingAddresses(view.values) };
        },
      },
      { method: "GET", path: "/api/v1/settings/catalog", permission: "read", run: () => ({ ...settingsCatalog }) },
      {
        // Each setting is then checked against its own permission.
        method: "POST", path: "/api/v1/settings", permission: "programme", action: "settings.write", target: () => "settings",
        run: (command, { identity }) => system.writeSettings(identity, settingsPermissionsOf(this.security, identity), command.parameters?.base_generation,
          command.parameters?.changes, command.parameters?.confirm),
      },
      {
        method: "POST", path: "/api/v1/settings/rollback", permission: "programme", action: "settings.rollback", target: () => "settings",
        run: (command, { identity }) => system.rollbackSettings(identity, settingsPermissionsOf(this.security, identity), command.parameters?.base_generation,
          command.parameters?.confirm),
      },
      { method: "GET", path: "/api/v1/equipment", permission: "read", run: () => system.equipment.view(system.config.factoryMode) },
      {
        // An operation of the factory: only a token of the security file, never an account an administrator can make.
        method: "POST", path: "/api/v1/equipment", permission: "factory", action: "equipment.set", target: () => "equipment",
        run: (command, { identity }) => {
          if (!this.security.users.some((user) => user.actor === identity.actor && user.role === identity.role)) {
            throw new ApiError("PERMISSION_DENIED");
          }
          return system.setEquipment(identity, command.reason, command.parameters ?? {});
        },
      },
      { method: "GET", path: "/api/v1/transmitter/level-ceiling", permission: "read", run: () => system.levelCeilingView() },
      {
        method: "POST", path: "/api/v1/transmitter/level-ceiling", permission: "level_ceiling", action: "ceiling.set", target: () => "transmitter",
        run: (command, { identity }) => system.setLevelCeiling(identity, command.parameters?.level_dbm, command.parameters?.confirm),
      },
      { method: "GET", path: "/api/v1/preflight", permission: "read", run: () => preflight(system, this.backups) },
      { method: "GET", path: "/api/v1/reports/monthly", permission: "read", run: ({ query }) => monthlyReport(system, query.get("month")) },
      { method: "GET", path: "/api/v1/preferences", permission: "read", run: ({ identity }) => system.preferences.view(identity.actor) },
      {
        // Only ever those of whoever signs the command.
        method: "POST", path: "/api/v1/preferences", permission: "read", action: "preferences.write", target: () => "preferences",
        run: (command) => system.preferences.write(command.actor, command.parameters?.changes),
      },
      { method: "GET", path: "/api/v1/alarms", permission: "read", run: () => ({ alarms: [...system.alarms.values()] }) },
      {
        method: "GET", path: "/api/v1/events", permission: "read",
        run: ({ query }) => {
          // Plain ASCII decimal digits only (1 to 15, so always a safe integer): no sign, space, hex, exponent or other script.
          const raw = query.get("sequence") ?? "";
          return system.eventsAfter(query.get("boot_id"), /^[0-9]{1,15}$/.test(raw) ? Number(raw) : null);
        },
      },
      {
        method: "GET", path: "/api/v1/configs", permission: "read",
        run: ({ identity }) => ({ generation: system.generation, settings: seesAddresses(this.security, identity) ? system.settings : hideSettingAddresses(system.settings) }),
      },
      { method: "GET", path: "/api/v1/config-transactions/:id", permission: "read", run: ({ params }) => system.view(params[0] as string) },
      {
        method: "GET", path: "/api/v1/operations/:id", permission: "read",
        run: ({ params }) => {
          const response = this.byOperationId.get(params[0] as string);
          if (response === undefined) throw new ApiError("NOT_FOUND");
          return { http_status: response.status, response: response.body };
        },
      },
      { method: "GET", path: "/api/v1/programme", permission: "read", run: () => system.programme.view() },
      { method: "GET", path: "/api/v1/programme/timetable", permission: "read", run: () => system.programme.stored() },
      {
        method: "GET", path: "/api/v1/programme/preview", permission: "read",
        run: ({ query }) => {
          const days = query.get("days") ?? "7";
          if (!/^[0-9]{1,2}$/.test(days) || Number(days) < 1 || Number(days) > PREVIEW_DAYS_MAX) {
            throw new ApiError("INVALID_SCHEMA", `days must be a whole number from 1 to ${PREVIEW_DAYS_MAX}.`);
          }
          const from = query.get("from");
          if (from !== null && !/^20\d\d-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/.test(from)) {
            throw new ApiError("INVALID_SCHEMA", "from must be a UTC time such as 2030-01-31T08:00:00Z.");
          }
          const start = from === null ? system.clock.wall().getTime() : Date.parse(from);
          if (!Number.isFinite(start)) throw new ApiError("INVALID_SCHEMA", "from is not a real time.");
          return system.programme.preview(start, Number(days));
        },
      },
      {
        method: "POST", path: "/api/v1/programme/timetable", permission: "configure", action: "programme.timetable",
        target: () => "programme",
        run: (command) => system.programme.replace(command.parameters?.base_revision, command.parameters?.timetable),
      },
      {
        method: "POST", path: "/api/v1/programme/override", permission: "programme", action: "programme.override",
        target: () => "programme",
        run: (command) => system.programme.force(command.actor, command.parameters?.changes, command.parameters?.minutes),
      },
      {
        method: "POST", path: "/api/v1/programme/release", permission: "programme", action: "programme.release",
        target: () => "programme", run: () => system.programme.release(),
      },
      { method: "GET", path: "/api/v1/rds", permission: "read", run: () => system.rds.view() },
      {
        method: "POST", path: "/api/v1/rds/settings", permission: "configure", action: "rds.settings",
        target: () => "rds",
        run: (command) => system.rds.replace(command.parameters?.base_revision, command.parameters?.settings),
      },
      {
        method: "POST", path: "/api/v1/rds/traffic", permission: "programme", action: "rds.traffic",
        target: () => "rds",
        run: (command) => system.rds.announce(command.actor, command.parameters?.on, command.parameters?.minutes, command.parameters?.station),
      },
      { method: "GET", path: "/api/v1/ews", permission: "read", run: () => system.ews.view(system.rds.settings.enabled) },
      {
        method: "POST", path: "/api/v1/ews", permission: "programme", action: "ews.start", also: "ews.stop", target: () => "ews",
        run: (command) => {
          system.ews.order(command.actor, command.action === "ews.start", command.parameters?.confirm);
          return system.ews.view(system.rds.settings.enabled);
        },
      },
      { method: "GET", path: "/api/v1/programs", permission: "read", run: () => system.inputs.view() },
      { method: "GET", path: "/api/v1/programs/:id", permission: "read", run: ({ params }) => system.inputs.program(params[0] as string) },
      {
        method: "POST", path: "/api/v1/programs", permission: "configure", action: "programs.replace",
        target: () => "programs",
        run: (command) => system.inputs.setPrograms(command.parameters?.base_revision, command.parameters?.programs),
      },
      {
        method: "POST", path: "/api/v1/programs/:id/source", permission: "programme", action: "programs.source",
        target: (params) => params[0], run: (command, context) => system.inputs.select(context.params[0] as string, command.parameters?.source),
      },
      {
        method: "GET", path: "/api/v1/programs/:id/emergency-file", permission: "read",
        run: ({ params }) => system.inputs.emergencyFile(params[0] as string),
      },
      {
        method: "POST", path: "/api/v1/programs/:id/emergency-file", permission: "programme", action: "programs.emergency",
        target: (params) => params[0],
        run: (command, context) => system.inputs.setEmergencyFile(context.params[0] as string, command.parameters?.file),
      },
      { method: "GET", path: "/api/v1/streams", permission: "read", run: () => system.inputs.streams() },
      {
        method: "POST", path: "/api/v1/streams", permission: "configure", action: "streams.replace",
        target: () => "streams",
        run: (command) => system.inputs.setStreams(command.parameters?.base_revision, command.parameters?.streams),
      },
      { method: "GET", path: "/api/v1/input-modules", permission: "read", run: () => system.inputs.modules() },
      {
        method: "POST", path: "/api/v1/input-modules/:id/authorize", permission: "administer", action: "modules.authorize",
        target: (params) => params[0],
        run: (command, context) => system.inputs.authorize(context.params[0] as string, command.parameters?.fingerprint),
      },
      {
        method: "POST", path: "/api/v1/input-modules/:id/revoke", permission: "administer", action: "modules.revoke",
        target: (params) => params[0], run: (_command, context) => system.inputs.revoke(context.params[0] as string),
      },
      { method: "GET", path: "/api/v1/audit/events", permission: "audit", run: () => ({ entries: system.audit }) },
      { method: "GET", path: "/api/v1/audit/verify", permission: "audit", run: () => system.verifyAudit() },
      {
        method: "GET", path: "/api/v1/audit/export", permission: "audit",
        run: ({ identity }) => {
          // Noted first, so that the file says who took it.
          this.audit(identity, "audit.export", "audit", "ACCEPTED");
          return exportTrail(system.auditForExport(), system.config.auditSigningKey);
        },
      },
      {
        method: "POST", path: "/api/v1/config-transactions", permission: "configure", action: "config.create",
        target: () => "config",
        run: (command) => {
          const parameters = command.parameters ?? {};
          const base = parameters.base_generation;
          if (typeof base !== "number" || !Number.isInteger(base) || base < 0) {
            throw new ApiError("INVALID_SCHEMA", "base_generation must be a whole number.");
          }
          return system.createTransaction(identifier(parameters.txn_id, "txn_id"), base, settingsOf(parameters.settings));
        },
      },
      step("stage"), step("validate"), step("prepare"), step("commit"), step("abort"),
      {
        method: "POST", path: "/api/v1/alarms/:id/acknowledge", permission: "acknowledge", action: "alarm.acknowledge",
        target: (params) => params[0], run: (command, context) => system.acknowledge(context.params[0] as string, command.actor),
      },
      {
        method: "POST", path: "/api/v1/maintenance/clear-fault", permission: "clear_fault", action: "fault.clear",
        target: (_params, parameters) => (typeof parameters.alarm_id === "string" ? parameters.alarm_id : undefined),
        run: (command) => system.clearFault(command.target),
      },
      { method: "GET", path: "/api/v1/clock", permission: "read", run: () => system.clockView() },
      { method: "GET", path: "/api/v1/time", permission: "read", run: () => this.displayTime.view() },
      { method: "GET", path: "/api/v1/time/zones", permission: "read", run: () => this.displayTime.zones() },
      {
        method: "POST", path: "/api/v1/time", permission: "programme", action: "time.write",
        target: () => "time", run: (command) => this.displayTime.change(command.parameters),
      },
      {
        // The command is the order of a person: nothing else in the server sends it.
        method: "POST", path: "/api/v1/clock/holdover/renew", permission: "arm", action: "holdover.renew",
        target: () => "clock", run: (command) => system.renewHoldover(command.actor, command.parameters?.confirm),
      },
      {
        method: "GET", path: "/api/v1/notifications", permission: "read",
        run: () => system.noticeHub?.view() ?? noticesOff(system.config.notices),
      },
      {
        method: "POST", path: "/api/v1/notifications/test", permission: "administer", action: "notifications.test",
        target: (_params, parameters) => (typeof parameters.channel === "string" ? parameters.channel : undefined),
        run: (command) => {
          const channel = command.target as ChannelId;
          if (!CHANNEL_IDS.includes(channel)) throw new ApiError("INVALID_SCHEMA", `channel must be one of ${CHANNEL_IDS.join(", ")}.`);
          if (!system.noticeHub?.test(channel)) throw new ApiError("INVALID_STATE", "That channel is off.");
          return { channel, queued: true };
        },
      },
      {
        method: "POST", path: "/api/v1/rf/inhibit", permission: "inhibit", action: "rf.inhibit",
        target: () => "rf", run: () => system.inhibit(),
      },
      {
        method: "POST", path: "/api/v1/transmitter/arm-request", permission: "arm", action: "transmitter.arm",
        target: () => "transmitter", run: (command, { identity }) => system.requestArm(identity, command.parameters ?? {}),
      },
      {
        method: "POST", path: "/api/v1/transmitter/activate-request", permission: "transmit", action: "transmitter.activate",
        target: () => "transmitter", run: (command, { identity }) => system.requestActivate(identity, command.parameters ?? {}),
      },
      {
        method: "POST", path: "/api/v1/transmitter/stop", permission: "inhibit", action: "transmitter.stop",
        target: () => "transmitter", run: () => system.inhibit(),
      },
    ];
    if (system.config.simulatorControl) {
      list.push({
        method: "POST", path: "/api/v1/sim/faults", permission: "simulate", action: "sim.fault", target: () => "simulator",
        run: (command) => {
          const { fault, active } = command.parameters ?? {};
          if (!FAULTS.includes(fault as Fault) || typeof active !== "boolean") throw new ApiError("INVALID_SCHEMA", "Unknown fault.");
          system.setFault(fault as Fault, active);
          return { faults: [...system.simulator.faults] };
        },
      });
    }
    return list;
  }

  /** The routes of /api/v1 as they are answered now, with `{id}` for a parameter; tests/openapi.test.ts compares them with the contract. */
  routeTable(): { method: "GET" | "POST"; path: string; permission: Action | "any"; action?: string }[] {
    return this.routes().map((route) => ({
      method: route.method,
      path: route.path.replaceAll(":id", "{id}"),
      permission: route.permission,
      ...("action" in route ? { action: route.action } : {}),
    }));
  }

  private match(method: string, path: string): { route: Query | Order; params: string[] } | null {
    const parts = path.split("/");
    for (const route of this.routes()) {
      const pattern = route.path.split("/");
      if (route.method !== method || pattern.length !== parts.length) continue;
      if (!pattern.every((piece, index) => piece === parts[index] || (piece === ":id" && parts[index] !== ""))) continue;
      return { route, params: parts.filter((_part, index) => pattern[index] === ":id") };
    }
    return null;
  }

  private command(route: Order, context: Context, body: unknown): Response {
    const { identity, params } = context;
    const errors = checkSchema(body, "command");
    if (errors.length > 0) return this.refusal(new ApiError("INVALID_SCHEMA", undefined, { errors }));
    const command = body as Command;
    identifier(command.command_id, "command_id");
    if (command.actor !== identity.actor) throw new ApiError("PERMISSION_DENIED", "The actor is not the authenticated user.");
    if ((command.action !== route.action && command.action !== route.also) || command.target !== route.target(params, command.parameters ?? {})) {
      throw new ApiError("INVALID_SCHEMA", "The action or the target does not match the route.");
    }
    const { timestamp_utc: timestamp, command_id: commandId, ...content } = command;
    const fingerprint = createHash("sha256").update(canonical(content)).digest("hex");
    const known = this.operations.get(commandId);
    if (known !== undefined) {
      // A repeat gets the known result and nothing happens again.
      if (known.fingerprint === fingerprint) return known.response;
      const conflict: CommandResult = { command_id: commandId, operation_id: randomUUID(), outcome: "CONFLICT" };
      return this.refusal(new ApiError("ID_CONFLICT"), { command: conflict });
    }
    const now = this.system.clock.mono();
    const maxAge = this.system.config.commandMaxAgeMs;
    // Muting and stopping take the RF off.
    const mute = TAKES_RF_OFF.includes(route.path);
    for (const [key, operation] of this.operations) {
      if (operation.keptUntil > now) break;
      this.operations.delete(key);
      this.byOperationId.delete(((operation.response.body.data as { command: CommandResult }).command).operation_id);
    }
    const result: CommandResult = { command_id: commandId, operation_id: randomUUID(), outcome: "ACCEPTED" };
    let response: Response;
    try {
      // A request to mute is never held back by its age or by the server being full.
      if (!mute && Math.abs(this.system.clock.wall().getTime() - Date.parse(timestamp)) > maxAge) throw new ApiError("STALE_COMMAND");
      if (!mute && this.operations.size >= COMMANDS_KEPT) throw new ApiError("RESOURCE_EXHAUSTED");
      const resource = structuredClone(route.run(command, context));
      const status = route.action === "config.create" ? 201 : mute || route.action.startsWith("transmitter.") ? 202 : 200;
      response = { status, body: this.envelope({ command: result, resource }) };
    } catch (thrown) {
      const code = thrown instanceof ApiError ? thrown.code : "INTERNAL_FAULT";
      result.outcome = API_ERRORS[code].http === 409 ? "CONFLICT" : "REJECTED";
      result.detail = code;
      response = this.refusal(thrown, { command: result });
    }
    if (this.operations.size < COMMANDS_KEPT) {
      // Kept longer than a command stays acceptable, so an expired entry cannot be replayed.
      this.operations.set(commandId, { fingerprint, response, keptUntil: now + 2 * maxAge });
      this.byOperationId.set(result.operation_id, response);
    }
    this.audit(identity, command.action === route.also ? route.also : route.action, command.target, result.detail ?? result.outcome, command.reason);
    return response;
  }

  private audit(identity: Identity, action: string, target: string, outcome: string, reason?: string): void {
    // the audit tells apart what was ordered from the screen of the equipment
    const said = identity.screen === true || identity.local === true ? (reason === undefined ? "screen" : `screen: ${reason}`) : reason;
    this.system.record({ actor: identity.actor, role: identity.role, action, target, outcome, ...(said === undefined ? {} : { reason: said }) });
  }

  handle(request: Request): Response {
    try {
      // A path such as "//[" is read as a host that cannot be: it names nothing, and is not a fault of the server.
      const url = URL.parse(request.url, "http://localhost");
      const found = url === null ? null : this.match(request.method, url.pathname);
      const identity = this.authenticate(request.address, request.authorization, found !== null && found !== undefined && TAKES_RF_OFF.includes(found.route.path), true);
      if (url === null || found === null) throw new ApiError("NOT_FOUND");
      const { route, params } = found;
      try {
        if (route.permission !== "any") authorise(this.security, identity, route.permission);
      } catch (denied) {
        if (route.method === "POST") this.audit(identity, route.action, url.pathname, "PERMISSION_DENIED");
        throw denied;
      }
      const context: Context = { identity, params, query: url.searchParams };
      // an order is a person at the screen; reading is not, the screen reads by itself
      if (identity.screen === true && route.method === "POST") {
        this.accounts.touch(/^Bearer (\S{1,512})$/.exec(request.authorization ?? "")?.[1] ?? "");
      }
      if (route.method === "POST") return this.command(route, context, request.body);
      return { status: 200, body: this.envelope(route.run(context)) };
    } catch (thrown) {
      return this.refusal(thrown);
    }
  }
}
