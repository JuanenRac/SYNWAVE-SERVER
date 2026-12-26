// =============================================================================
// SYNWAVE - src/hmi/service.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// This computer's end of the USB link with the screen. It owns no port: bytes in, frames out. Everything it does goes
// through the API of the server on this computer, so that users, roles, confirmations, audit and switches are those of
// any other client. The token of the bridge is what the screen holds over the network: what the screen asks without a
// person signed in goes with it (and the server decides what it may), and it is never sent to the screen. A request of
// a paired phone goes with the session of its person and never with this token.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isObject } from "../schema.ts";
import type { BridgeConfig } from "./config.ts";
import { encodeFrame, FrameReader, pieces, PROTOCOL_VERSION, TYPE, type Frame } from "./frame.ts";
import { ProcessorLink } from "./processorLink.ts";
import { CHUNK, Phones, type Answer, type Request } from "./phone.ts";
import { answerData, configPayload, LISTS, muteRequestOf, pageFromServer, reportFromServer, settingsCrc, UNKNOWN_STATE, type StateReport } from "./views.ts";

export const HEARTBEAT_MS = 1000;
export const LINK_LOST_MS = 3000;
const PAGE_WAIT_MS = 1500;
const COMMANDS_KEPT = 64;
const SETTINGS_TRIES = 5;
const REQUEST_BODY_MAX = 256 * 1024;
const RESPONSE_MAX = 1024 * 1024;
const REQUESTS_AT_ONCE = 4;
/** Live data that the screen does not take in time is left out, whole messages at a time. */
const LIVE_BACKLOG_MAX = 64 * 1024;
/** Refused sign-ins a minute before the bridge stops passing them on: the server counts them against this computer. */
const REFUSALS_A_MINUTE = 4;
const RF_OFF = ["/api/v1/rf/inhibit", "/api/v1/transmitter/stop"];

export interface Options {
  config: BridgeConfig;
  now?: () => number;
  log?: (line: string) => void;
}

export class LinkService {
  private readonly config: BridgeConfig;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly reader = new FrameReader();
  private control: Buffer[] = [];
  private bulk: Buffer[] = [];
  private bulkBytes = 0;
  private sequence = 0;
  /** Changes with every greeting of the screen: what was asked before it is not answered after it. */
  private session = 0;
  private heard = false;
  private lastHeardMs = 0;
  private report: StateReport = UNKNOWN_STATE;
  private reportAtMs = 0;
  private refreshedAtMs = -Infinity;
  private refreshing: Promise<void> | null = null;
  private stateKey = "";
  private stateAtMs = -Infinity;
  private pingAtMs = -Infinity;
  private muteRequested = false;
  private muteWatch = 0;
  private wanted = "";
  private listBody: string | null = null;
  private listKind = "";
  private listAtMs = 0;
  private pending: { kind: string; offset: number; limit: number; atMs: number } | null = null;
  private readonly results = new Map<number, string>();
  private settingsAtMs = -Infinity;
  private settingsTries = 0;
  private applied = false;
  private refused = false;
  private leds = "";
  private readonly requests = new Map<number, Request>();
  private readonly seen = new Set<number>();
  private running = 0;
  private refusals: number[] = [];
  private readonly subscriptions = new Map<string, () => void>();
  private readonly phones: Phones;

  constructor(options: Options) {
    this.config = options.config;
    this.now = options.now ?? (() => Math.floor(performance.now()));
    this.log = options.log ?? (() => {});
    this.phones = new Phones({
      config: this.config.phone,
      now: this.now,
      log: this.log,
      send: (connection, bytes) => this.toPhone(connection, bytes),
      state: (payload) => this.send(TYPE.PHONE_STATE, 0, payload),
      request: (request) => this.forPhone(request),
    });
  }

  // ---- paired phones -----------------------------------------------------------------------------------------------

  private toPhone(connection: number, bytes: Buffer | null): void {
    if (bytes === null) return this.send(TYPE.PHONE_CLOSE, connection, "{}", true);
    for (let at = 0; at < bytes.length; at += CHUNK) {
      this.send(TYPE.PHONE_DATA, connection, JSON.stringify({ d: bytes.subarray(at, at + CHUNK).toString("base64") }), true);
    }
  }

  private async forPhone(request: Request): Promise<Answer> {
    const url = this.apiUrl(request.path);
    if (url === null) return { error: "path_not_allowed" };
    return this.forward({ ...request, path: url });
  }

  // ---- the port ----------------------------------------------------------------------------------------------------

  /** Starts again after the port was opened. */
  reset(): void {
    this.forget();
    this.reader.reset();
    this.heard = false;
    this.lastHeardMs = this.now();
    this.control = [];
    this.stateAtMs = -Infinity;
    this.pingAtMs = -Infinity;
  }

  close(): void {
    this.forget();
  }

  linked(): boolean {
    return this.heard && this.now() - this.lastHeardMs <= LINK_LOST_MS;
  }

  /** Something arrived since the port was opened. */
  everHeard(): boolean {
    return this.heard;
  }

  /** Nothing was received for 3 s: the port should be opened again. */
  silent(): boolean {
    return this.now() - this.lastHeardMs > LINK_LOST_MS;
  }

  settingsApplied(): boolean {
    return this.applied;
  }

  /** The next frame to write: the state, heartbeats and results go before bulk data. */
  take(): Buffer | null {
    const first = this.control.shift();
    if (first !== undefined) return first;
    const next = this.bulk.shift();
    if (next === undefined) return null;
    this.bulkBytes -= next.length;
    return next;
  }

  private send(type: number, commandId: number, payload: string, bulk = false): void {
    const bytes = encodeFrame({ version: PROTOCOL_VERSION, type, sequence: this.sequence, commandId, payload });
    this.sequence = (this.sequence + 1) & 0xffff;
    if (bytes === null) return;
    if (bulk) {
      this.bulk.push(bytes);
      this.bulkBytes += bytes.length;
    } else this.control.push(bytes);
  }

  private forget(): void {
    this.session++;
    this.results.clear();
    this.requests.clear();
    this.seen.clear();
    this.running = 0;
    this.muteRequested = false;
    this.muteWatch = 0;
    this.pending = null;
    this.wanted = "";
    this.bulk = [];
    this.bulkBytes = 0;
    this.processorLink?.forget();
    this.applied = false;
    this.refused = false;
    this.settingsTries = 0;
    this.leds = "";
    this.phones.forget();
    this.unsubscribe();
  }

  private unsubscribe(): void {
    for (const stop of this.subscriptions.values()) stop();
    this.subscriptions.clear();
  }

  receive(bytes: Uint8Array): void {
    for (const frame of this.reader.feed(bytes)) {
      this.heard = true;
      this.lastHeardMs = this.now();
      this.handle(frame);
    }
  }

  private handle(frame: Frame): void {
    // with another protocol version only the greeting, the heartbeat and the mute work
    const kept: number[] = [TYPE.HELLO, TYPE.PING, TYPE.COMMAND];
    if (frame.version !== PROTOCOL_VERSION && !kept.includes(frame.type)) return;
    let document: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(frame.payload || "{}") as unknown;
      if (isObject(parsed)) document = parsed;
    } catch {
      // an unreadable payload is an empty one: each message says what it lacks
    }
    switch (frame.type) {
      case TYPE.HELLO:
        this.forget();
        this.send(TYPE.HELLO_ACK, 0, JSON.stringify({ protocol: PROTOCOL_VERSION, ...(this.config.api ? { api: 1, ...(this.config.apiToken ? { token: 1 } : {}) } : {}), ...(this.config.live ? { live: 1 } : {}), ...(this.config.phone.enabled ? { phone: 1 } : {}) }));
        this.sendState();
        this.sendSettings();
        break;
      case TYPE.PING:
        this.send(TYPE.PONG, 0, "");
        break;
      case TYPE.VIEW:
        this.want(typeof document.view === "string" && Object.hasOwn(LISTS, document.view) ? document.view : "");
        break;
      case TYPE.PAGE_REQ: {
        const { list, offset, limit } = document;
        const whole = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1e6;
        if (typeof list !== "string" || !Object.hasOwn(LISTS, list) || !whole(offset) || !whole(limit) || limit === 0) break;
        this.pending = { kind: list, offset, limit, atMs: this.now() };
        this.want(list);
        this.answerPage();
        break;
      }
      case TYPE.COMMAND:
        this.command(frame, document);
        break;
      case TYPE.CONFIG:
        if (this.config.panel !== null && typeof document.applied === "boolean") {
          this.applied = document.applied && document.crc === settingsCrc(this.config.panel);
          this.refused = !document.applied;
          this.log(this.applied ? "the screen applied its settings" : "the screen did not apply its settings");
        }
        break;
      case TYPE.LED_STATE: {
        const shown = document.driver === true ? `${String(document.color).slice(0, 8)} brightness ${Number(document.brightness)}` : "no LED driver";
        if (shown !== this.leds) {
          this.leds = shown;
          this.log(`front LEDs: ${shown}`);
        }
        break;
      }
      case TYPE.API_REQUEST:
        if (this.config.api) this.apiRequest(frame.commandId, document);
        else this.apiError(frame.commandId, "off");
        break;
      case TYPE.PROC_VIEW:
        this.processor().view(document);
        break;
      case TYPE.PROC_ORDER:
        void this.processor().order(frame.commandId, document);
        break;
      case TYPE.SUBSCRIBE:
        this.subscribe(frame.commandId, document);
        break;
      case TYPE.PHONE_ASK:
        this.phones.ask(document);
        break;
      case TYPE.PHONE_OPEN:
        this.phones.open(frame.commandId);
        break;
      case TYPE.PHONE_DATA:
        if (typeof document.d === "string") this.phones.data(frame.commandId, Buffer.from(document.d, "base64"));
        break;
      case TYPE.PHONE_CLOSE:
        this.phones.close(frame.commandId);
        break;
      default:
        break;
    }
  }

  // ---- what goes out by itself -------------------------------------------------------------------------------------

  private processorLink: ProcessorLink | null = null;

  /** The audio processor over the cable (processorLink.ts). */
  private processor(): ProcessorLink {
    this.processorLink ??= new ProcessorLink({
      server: this.config.server,
      token: () => this.token(),
      now: () => this.now(),
      // the meters give way to the state and the heartbeat; an old frame is not worth queueing
      send: (kind, id, payload) => {
        if (kind === "result") this.send(TYPE.PROC_RESULT, id, payload);
        else if (this.bulk.length === 0) this.send(TYPE.PROC, 0, payload, true);
      },
    });
    return this.processorLink;
  }

  /** Call often. */
  tick(): void {
    const now = this.now();
    if (now - this.refreshedAtMs >= this.config.pollMs) void this.refresh();
    if (!this.heard) return;
    this.processorLink?.tick();
    this.phones.tick();
    this.answerPage();
    if (this.key() !== this.stateKey || now - this.stateAtMs >= HEARTBEAT_MS) this.sendState();
    if (now - this.pingAtMs >= HEARTBEAT_MS) {
      this.pingAtMs = now;
      this.send(TYPE.PING, 0, "");
    }
    // not answered yet: the bridge may have started again while the screen kept its session
    if (!this.applied && !this.refused && this.settingsTries < SETTINGS_TRIES && now - this.settingsAtMs >= HEARTBEAT_MS) this.sendSettings();
  }

  private current(): StateReport & { mute_requested: boolean } {
    const age = this.report.age_ms + Math.max(0, this.now() - this.reportAtMs);
    if (!["TX_ACTIVE", "ARMED_MUTED", "UNKNOWN"].includes(this.report.state)) this.muteRequested = false; // out of service
    return { ...this.report, age_ms: Math.min(age, 0xffffffff), mute_requested: this.muteRequested };
  }

  private key(): string {
    const { age_ms: _age, ...rest } = this.current();
    return JSON.stringify(rest);
  }

  private sendState(): void {
    this.stateKey = this.key();
    this.stateAtMs = this.now();
    this.send(TYPE.STATE, 0, JSON.stringify(this.current()));
  }

  private sendSettings(): void {
    if (this.config.panel === null) return;
    this.settingsAtMs = this.now();
    this.settingsTries++;
    this.send(TYPE.CONFIG, 0, configPayload(this.config.panel));
  }

  private token(): string {
    try {
      const token = readFileSync(this.config.tokenFile, "utf8").trim();
      return /^\S{1,512}$/.test(token) ? token : "";
    } catch {
      return "";
    }
  }

  private async get(path: string, token: string): Promise<string | null> {
    try {
      const response = await fetch(this.config.server + path, {
        headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(2000),
      });
      const body = await response.text();
      return response.status === 200 ? body : null;
    } catch {
      return null;
    }
  }

  /** Reads the server. A slow answer never delays a heartbeat or a mute. */
  refresh(): Promise<void> {
    this.refreshing ??= this.read().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async read(): Promise<void> {
    const asked = this.now();
    this.refreshedAtMs = asked;
    const token = this.token();
    let report = UNKNOWN_STATE;
    let system: string | null = null;
    if (token !== "") {
      const [first, telemetry, alarms, panel] = await Promise.all(["/api/v1/system", "/api/v1/telemetry", "/api/v1/alarms", "/api/auth/panel"].map((path) => this.get(path, token)));
      system = first ?? null;
      report = reportFromServer(system, telemetry ?? null, alarms ?? null);
      const commissioned = answerData(panel ?? null)?.commissioned;
      if (typeof commissioned === "boolean") report = { ...report, commissioned };
    }
    this.report = report;
    this.reportAtMs = asked; // the age counts from before the question
    this.followMute(muteRequestOf(system));
    const kind = this.wanted;
    if (kind !== "" && token !== "") {
      const at = this.now();
      const body = await this.get(LISTS[kind]!.path, token);
      if (kind === this.wanted) {
        this.listBody = body;
        this.listKind = kind;
        this.listAtMs = at;
      }
    }
  }

  private want(kind: string): void {
    if (kind === "") this.pending = null;
    if (kind === this.wanted) return;
    this.wanted = kind;
    this.listBody = null;
    // a list the screen has just asked for is not left waiting for the next reading
    if (kind !== "") void this.refresh().then(() => this.refresh());
  }

  private answerPage(): void {
    const pending = this.pending;
    if (pending === null) return;
    const fresh = this.listKind === pending.kind && this.now() - this.listAtMs <= 2 * this.config.pollMs + 1000;
    const page = fresh ? pageFromServer(pending.kind, this.listBody, pending.offset, pending.limit) : null;
    if (page === null && this.now() - pending.atMs < PAGE_WAIT_MS) return;
    this.pending = null;
    this.send(TYPE.PAGE, 0, page ?? JSON.stringify({ list: pending.kind, error: "unavailable" }));
  }

  // ---- the mute ----------------------------------------------------------------------------------------------------

  private result(id: number, status: string, reason: string): void {
    const payload = JSON.stringify({ status, reason });
    this.results.set(id, payload);
    if (this.results.size > COMMANDS_KEPT) this.results.delete(this.results.keys().next().value as number);
    this.send(TYPE.COMMAND_RESULT, id, payload);
  }

  private command(frame: Frame, document: Record<string, unknown>): void {
    const id = frame.commandId;
    if (id === 0) return this.send(TYPE.COMMAND_RESULT, 0, JSON.stringify({ status: "rejected", reason: "a command needs an identifier" }));
    const known = this.results.get(id);
    if (known !== undefined) {
      if (known !== "") this.send(TYPE.COMMAND_RESULT, id, known); // a repeat gets the same result and nothing happens again
      return;
    }
    if (document.action !== "mute") {
      return this.result(id, "rejected", frame.version === PROTOCOL_VERSION ? "action not available" : "different protocol version: only mute");
    }
    if (!this.config.mute) return this.result(id, "failed", "mute from the screen is switched off: use the physical button");
    this.results.set(id, "");
    void this.mute(id);
  }

  private async mute(id: number): Promise<void> {
    const session = this.session;
    const token = this.token();
    const failed = (reason: string) => {
      if (session === this.session) this.result(id, "failed", `${reason}: use the physical button`);
    };
    if (token === "") return failed("the bridge has no token");
    const actor = answerData(await this.get("/api/v1/me", token))?.actor;
    if (typeof actor !== "string") return failed("server not reachable or token refused");
    let answer: Response;
    let text: string;
    try {
      answer = await fetch(`${this.config.server}/api/v1/rf/inhibit`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ command_id: randomUUID(), actor, target: "rf", action: "rf.inhibit", timestamp_utc: new Date().toISOString(), reason: "mute button of the screen" }),
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      text = await answer.text();
    } catch (error) {
      // sent and not answered in time: it may or may not have muted, so neither is claimed
      if ((error as Error).name === "TimeoutError") return;
      return failed("server not reachable");
    }
    if (session !== this.session) return;
    if (answer.status >= 200 && answer.status < 300) {
      this.muteRequested = true;
      this.muteWatch = id;
      this.result(id, "accepted", "");
      this.log("mute asked for from the screen");
      void this.refresh();
    } else {
      let code = String(answer.status);
      try {
        code = String((JSON.parse(text) as { error?: { code?: unknown } }).error?.code ?? code);
      } catch {
        // the number of the answer is enough
      }
      this.result(id, "rejected", code.slice(0, 64));
    }
  }

  /** The server says whether the mute was confirmed by a reading. */
  private followMute(status: string): void {
    if (this.muteWatch === 0 || (status !== "CONFIRMED" && status !== "UNCONFIRMED")) return;
    const id = this.muteWatch;
    this.muteWatch = 0;
    if (status === "CONFIRMED") this.result(id, "completed", "");
    else this.result(id, "failed", "mute not confirmed: use the physical button");
  }

  // ---- requests of the screen to the API ---------------------------------------------------------------------------

  private apiError(id: number, error: string): void {
    this.send(TYPE.API_RESPONSE, id, JSON.stringify({ status: 0, error }));
  }

  private apiRequest(id: number, document: Record<string, unknown>): void {
    if (id === 0) return this.apiError(0, "bad_request");
    let request = this.requests.get(id);
    if (request === undefined) {
      if (this.seen.has(id)) return; // never sent twice
      const { method, path, authorization = "" } = document;
      if ((method !== "GET" && method !== "POST") || typeof path !== "string" || typeof authorization !== "string") return this.apiError(id, "bad_request");
      if (authorization !== "" && !/^Bearer \S{1,512}$/.test(authorization)) return this.apiError(id, "bad_request");
      const url = this.apiUrl(path);
      if (url === null) return this.apiError(id, "path_not_allowed");
      if (this.requests.size + this.running >= REQUESTS_AT_ONCE) return this.apiError(id, "busy");
      request = { method, path: url, authorization, body: "" };
      this.requests.set(id, request);
    }
    if (typeof document.body === "string") request.body += document.body;
    if (Buffer.byteLength(request.body) > REQUEST_BODY_MAX) {
      this.requests.delete(id);
      this.seen.add(id);
      return this.apiError(id, "too_large");
    }
    if (document.more === true) return;
    this.requests.delete(id);
    this.seen.add(id);
    void this.pass(id, request);
  }

  /** The path of a request of the screen or of a phone: under /api/, never a stream; null otherwise. */
  private apiUrl(path: string): string | null {
    const url = URL.parse(path, this.config.server);
    if (url === null || url.origin !== this.config.server || !url.pathname.startsWith("/api/") || /\/stream(\/|$)/i.test(url.pathname)) return null;
    return url.pathname + url.search;
  }

  /** One request to the server of this computer, with the token of the person who makes it and no other. */
  private async forward(request: Request): Promise<Answer> {
    const now = this.now();
    this.refusals = this.refusals.filter((at) => now - at < 60_000);
    const rfOff = RF_OFF.includes(request.path.split("?")[0]!);
    if (this.refusals.length >= REFUSALS_A_MINUTE && !rfOff) return { error: "held_back" };
    const headers: Record<string, string> = {};
    if (request.authorization !== "") headers.authorization = request.authorization;
    if (request.method === "POST") headers["content-type"] = "application/json";
    try {
      const answer = await fetch(this.config.server + request.path, {
        method: request.method, headers, redirect: "error", signal: AbortSignal.timeout(10_000),
        ...(request.method === "POST" ? { body: request.body } : {}),
      });
      const type = answer.headers.get("content-type") ?? "";
      const body = Buffer.from(await answer.arrayBuffer());
      // wrong tokens, passwords and PINs
      if (answer.status === 401 || answer.status === 429) this.refusals.push(this.now());
      if (!/^(application\/json|text\/)/.test(type)) return { error: "not_text" };
      if (body.length > RESPONSE_MAX) return { error: "too_large" };
      return { status: answer.status, body: body.toString("utf8") };
    } catch {
      // an order that got no answer may or may not have been done: the state is read
      return { error: "server_unreachable" };
    }
  }

  private async pass(id: number, request: Request): Promise<void> {
    const session = this.session;
    this.running++;
    // the screen over the cable holds no token: without a person signed in it asks with that of the bridge
    const answer = await this.forward(request.authorization === "" ? { ...request, authorization: this.ownAuthorization() } : request);
    if (session !== this.session) return;
    this.running--;
    if ("error" in answer) return this.apiError(id, answer.error);
    const parts = pieces(answer.body);
    parts.forEach((part, index) =>
      this.send(TYPE.API_RESPONSE, id, JSON.stringify({ status: answer.status, part: index, more: index + 1 < parts.length, body: part }), true));
  }

  /** The token of the bridge for a request of the screen; empty when that is switched off or there is none. */
  private ownAuthorization(): string {
    const token = this.config.apiToken ? this.token() : "";
    return token === "" ? "" : `Bearer ${token}`;
  }

  // ---- live data ---------------------------------------------------------------------------------------------------

  private live(id: number, text: string): void {
    if (this.bulkBytes > LIVE_BACKLOG_MAX) return;
    const parts = pieces(text);
    parts.forEach((part, index) => this.send(TYPE.LIVE, id, JSON.stringify({ part: index, more: index + 1 < parts.length, data: part }), true));
  }

  private ended(id: number, reason: string): void {
    this.send(TYPE.LIVE, id, JSON.stringify({ ended: reason }), true);
  }

  /** The server checks the token itself (that of a person, else that of the bridge) and ends the channel with the session. */
  private subscribe(id: number, document: Record<string, unknown>): void {
    const { topic, authorization, rate } = document;
    if (topic === "none") return this.unsubscribe();
    if (!this.config.live) return this.ended(id, "off");
    const given = authorization === undefined || authorization === "" ? this.ownAuthorization() : authorization;
    const token = typeof given === "string" ? /^Bearer (\S{1,512})$/.exec(given)?.[1] : undefined;
    if ((topic !== "events" && topic !== "levels") || id === 0 || token === undefined) return this.ended(id, "bad_request");
    this.subscriptions.get(topic)?.();
    let open = true;
    const over = (reason: string) => {
      if (!open) return;
      open = false;
      this.subscriptions.delete(topic);
      this.ended(id, reason);
    };
    if (topic === "events") {
      const socket = new WebSocket(`${this.config.server.replace("http:", "ws:")}/ws`);
      socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token }));
      socket.onmessage = (event) => {
        if (open) this.live(id, String(event.data));
      };
      socket.onclose = (event) => over(event.reason || "closed");
      socket.onerror = () => over("server_unreachable");
      this.subscriptions.set(topic, () => {
        open = false;
        socket.close();
      });
      return;
    }
    const stop = new AbortController();
    this.subscriptions.set(topic, () => {
      open = false;
      stop.abort();
    });
    const hertz = Number.isInteger(rate) && (rate as number) >= 1 && (rate as number) <= 10 ? (rate as number) : 5;
    void (async () => {
      try {
        const answer = await fetch(`${this.config.server}/api/levels/stream?rate=${hertz}`, {
          headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: stop.signal,
        });
        if (answer.status !== 200 || answer.body === null) {
          await answer.body?.cancel();
          return over(`refused_${answer.status}`);
        }
        let text = "";
        const decoder = new TextDecoder();
        for await (const chunk of answer.body) {
          text += decoder.decode(chunk as Uint8Array, { stream: true });
          for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
            const block = text.slice(0, end);
            text = text.slice(end + 2);
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (open && data !== undefined && block.includes("event: levels")) this.live(id, data);
          }
        }
        over("closed");
      } catch {
        over("server_unreachable");
      }
    })();
  }
}
