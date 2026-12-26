// =============================================================================
// SYNWAVE - src/muxControl.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The remote control of the DAB multiplexer of this computer (SYNWAVE-MUX,
// docs/RUNNING.md, `control_listen`): one command a line, one line of JSON back.
// Off as shipped. Only the loopback address, only the commands listed here, and
// only words that cannot become a second command. It is software on a computer:
// nothing is transmitted.
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";

export interface MuxControlTarget {
  /** Empty: this multiplex has no remote control. */
  address: string;
  port: number;
  tokenFile: string;
}

export interface MuxControlConfig {
  enabled: boolean;
  /** By channel; the first one is channel 1. */
  targets: MuxControlTarget[];
}

const CHANNELS = 4;
const REPLY_MAX = 256 * 1024;
const TIMEOUT_MS = 3000;
const TOKEN = /^[\x21-\x7e]{1,200}$/;
const ANNOUNCEMENTS = ["alarm", "traffic", "transport", "warning", "news", "weather", "event", "special", "programme", "sport", "finance"];

type Env = Record<string, string | undefined>;

export function muxControlConfigFrom(env: Env): MuxControlConfig {
  const raw = env.SYNWAVE_MUX_CONTROL ?? "";
  if (!["", "0", "1"].includes(raw)) throw new Error("SYNWAVE_MUX_CONTROL must be 0 or 1");
  const targets = Array.from({ length: CHANNELS }, (_item, index) => {
    const suffix = index === 0 ? "" : `_${index + 1}`;
    const name = `SYNWAVE_MUX_CONTROL_ADDRESS${suffix}`;
    const given = env[name] ?? "";
    const tokenFile = env[`SYNWAVE_MUX_CONTROL_TOKEN_FILE${suffix}`] ?? "";
    if (given === "") return { address: "", port: 0, tokenFile };
    const found = /^(127\.[0-9.]{5,11}|localhost):([0-9]{1,5})$/.exec(given);
    const port = Number(found?.[2] ?? 0);
    if (found === null || port < 1 || port > 65535) throw new Error(`${name} must be a port of this computer, such as 127.0.0.1:9400`);
    return { address: found[1] as string, port, tokenFile };
  });
  return { enabled: raw === "1", targets };
}

export interface MuxControlView {
  enabled: boolean;
  channel: number;
  /** off: switched off or no address for this multiplex. */
  link: "off" | "ok" | "unreachable" | "not_authorised";
  ensemble: { label: string; mode: number | null } | null;
  subchannels: { id: number; bitrate_kbps: number | null }[];
  services: { sid: number; label: string }[];
  reconfiguring: boolean | null;
  reconfigurations: number | null;
  multiplex_updates: number | null;
  multiplex_refused: string | null;
}

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
// eslint-disable-next-line no-control-regex
const word = (value: unknown, max = 200): string => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "");

/** Sends the lines (the token first, when there is one) and gives one answer for each. */
function talk(target: MuxControlTarget, lines: readonly string[]): Promise<Record<string, unknown>[]> {
  return new Promise((done, fail) => {
    let token = "";
    if (target.tokenFile !== "") {
      try {
        token = readFileSync(target.tokenFile, "utf8").trim();
      } catch {
        token = "";
      }
      if (!TOKEN.test(token)) return fail(new Error("not_authorised"));
    }
    const asked = token === "" ? [...lines] : [`auth ${token}`, ...lines];
    const answers: Record<string, unknown>[] = [];
    let text = "";
    let size = 0;
    const socket = connect({ host: target.address, port: target.port });
    const timer = setTimeout(() => end(new Error("unreachable")), TIMEOUT_MS);
    const end = (error?: Error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error === undefined) done(token === "" ? answers : answers.slice(1));
      else fail(error);
    };
    const next = () => socket.write(`${asked[answers.length]}\n`);
    socket.setEncoding("utf8");
    socket.on("connect", next);
    socket.on("error", () => end(new Error("unreachable")));
    socket.on("close", () => end(new Error("unreachable")));
    socket.on("data", (piece: string) => {
      size += piece.length;
      text += piece;
      if (size > REPLY_MAX) return end(new Error("unreachable"));
      for (let at = text.indexOf("\n"); at >= 0 && answers.length < asked.length; at = text.indexOf("\n")) {
        let answer: unknown;
        try {
          answer = JSON.parse(text.slice(0, at));
        } catch {
          return end(new Error("unreachable"));
        }
        text = text.slice(at + 1);
        if (!isObject(answer)) return end(new Error("unreachable"));
        if (token !== "" && answers.length === 0 && answer.ok !== true) return end(new Error("not_authorised"));
        answers.push(answer);
        if (answers.length === asked.length) return end();
        next();
      }
    });
  });
}

const refuse = (field: string, message: string) => new ApiError("INVALID_SCHEMA", message, { reason: "order_not_accepted", field });

const whole = (body: Record<string, unknown>, field: string, min: number, max: number): number => {
  const value = body[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw refuse(field, `${field}: a whole number from ${min} to ${max}.`);
  }
  return value;
};
const service = (body: Record<string, unknown>): string => {
  const value = body.sid;
  if (typeof value !== "string" || !/^[0-9A-Fa-f]{1,8}$/.test(value)) throw refuse("sid", "sid: the service identifier in hexadecimal.");
  return value;
};
/** Printable text without quotes, which the multiplexer cannot take inside its own quotes. */
const label = (body: Record<string, unknown>, field: string, max: number): string => {
  const value = body[field];
  if (typeof value !== "string" || value.length < 1 || value.length > max || /[\p{Cc}\p{Cs}"]/u.test(value)) {
    throw refuse(field, `${field}: 1 to ${max} characters without quotes.`);
  }
  return value;
};
const on = (body: Record<string, unknown>): string => {
  if (typeof body.on !== "boolean") throw refuse("on", "on: true or false.");
  return body.on ? "on" : "off";
};

/** The one line of the multiplexer an order stands for; anything else is refused. */
export function commandLine(body: Record<string, unknown>): string {
  const only = (...names: string[]) => {
    const extra = Object.keys(body).find((name) => !["order", "channel", "confirm", ...names].includes(name));
    if (extra !== undefined) throw refuse(extra.slice(0, 64), "That field is not part of this order.");
  };
  switch (body.order) {
    case "label": {
      only("sid", "label", "short_label");
      const target = body.sid === undefined ? "ensemble" : service(body);
      const short = body.short_label === undefined ? "" : ` "${label(body, "short_label", 8)}"`;
      return `label ${target} "${label(body, "label", 16)}"${short}`;
    }
    case "programme_type":
      only("sid", "code");
      return `pty ${service(body)} ${body.code === null ? "off" : whole(body, "code", 0, 31)}`;
    case "announcement": {
      only("cluster", "types", "subchannel", "on");
      const cluster = whole(body, "cluster", 1, 255);
      if (on(body) === "off") return `announce ${cluster} off`;
      const types = body.types;
      if (!Array.isArray(types) || types.length < 1 || types.length > ANNOUNCEMENTS.length || !types.every((name) => ANNOUNCEMENTS.includes(name as string))) {
        throw refuse("types", `types: one or more of ${ANNOUNCEMENTS.join(", ")}.`);
      }
      return `announce ${cluster} ${[...new Set(types as string[])].join(",")} ${whole(body, "subchannel", 0, 63)}`;
    }
    case "input":
      only("subchannel", "on");
      return `input ${whole(body, "subchannel", 0, 63)} ${on(body)}`;
    case "destination":
      only("destination", "on");
      return `destination ${whole(body, "destination", 1, 16)} ${on(body)}`;
    case "reload":
    case "reconfigure":
      only();
      return body.order;
    default:
      throw refuse("order", "order: label, programme_type, announcement, input, destination, reload or reconfigure.");
  }
}

export class MuxControl {
  /** The multiplexer takes one program at a time: the commands of one channel wait for each other. */
  private readonly queues = new Map<number, Promise<unknown>>();

  constructor(private readonly settings: () => MuxControlConfig) {}

  channels(): { channel: number; configured: boolean }[] {
    return this.settings().targets.map((target, index) => ({ channel: index + 1, configured: target.address !== "" }));
  }

  private target(channel: number): MuxControlTarget | null {
    const { enabled, targets } = this.settings();
    const target = targets[channel - 1];
    return enabled && target !== undefined && target.address !== "" ? target : null;
  }

  private queued<T>(channel: number, run: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(channel) ?? Promise.resolve()).then(run, run);
    this.queues.set(channel, turn.catch(() => undefined));
    return turn;
  }

  async view(channel: number): Promise<MuxControlView> {
    const nothing: MuxControlView = {
      enabled: this.settings().enabled, channel, link: "off", ensemble: null, subchannels: [], services: [],
      reconfiguring: null, reconfigurations: null, multiplex_updates: null, multiplex_refused: null,
    };
    const target = this.target(channel);
    if (target === null) return nothing;
    let show: Record<string, unknown>;
    let status: Record<string, unknown>;
    try {
      [show, status] = await this.queued(channel, () => talk(target, ["show", "status"])) as [Record<string, unknown>, Record<string, unknown>];
    } catch (error) {
      return { ...nothing, link: (error as Error).message === "not_authorised" ? "not_authorised" : "unreachable" };
    }
    const ensemble = isObject(show.ensemble) ? show.ensemble : null;
    const list = (value: unknown) => (Array.isArray(value) ? value.filter(isObject).slice(0, 64) : []);
    return {
      ...nothing,
      link: "ok",
      ensemble: ensemble === null ? null : { label: word(ensemble.label, 32), mode: number(ensemble.mode) },
      subchannels: list(show.subchannels).flatMap((item) => (number(item.id) === null ? [] : [{ id: item.id as number, bitrate_kbps: number(item.bitrate_kbps) }])),
      services: list(show.services).flatMap((item) => (number(item.sid) === null ? [] : [{ sid: item.sid as number, label: word(item.label, 32) }])),
      reconfiguring: typeof status.reconfiguring === "boolean" ? status.reconfiguring : null,
      reconfigurations: number(status.reconfigurations),
      multiplex_updates: number(status.multiplex_updates),
      multiplex_refused: word(status.multiplex_refused) || null,
    };
  }

  /** One confirmed order; the refusal of the multiplexer comes back with its own words. */
  async order(channel: number, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const line = commandLine(body);
    if (body.confirm !== true) {
      throw new ApiError("INVALID_STATE", "An order to the multiplexer needs a confirmation.", { reason: "confirmation_required" });
    }
    if (!this.settings().enabled) {
      throw new ApiError("INVALID_STATE", "The remote control of the multiplexer is switched off.", { reason: "feature_off", feature: "mux_control" });
    }
    const target = this.target(channel);
    if (target === null) throw new ApiError("INVALID_STATE", "That multiplex has no remote control set up.", { reason: "not_set_up" });
    let answer: Record<string, unknown>;
    try {
      [answer] = await this.queued(channel, () => talk(target, [line])) as [Record<string, unknown>];
    } catch (error) {
      const reason = (error as Error).message === "not_authorised" ? "not_authorised" : "not_answering";
      throw new ApiError("BUSY", "The multiplexer does not answer.", { reason });
    }
    if (answer.ok !== true) {
      throw new ApiError("INVALID_STATE", "The multiplexer refused the order.", { reason: "multiplexer_refused", detail: word(answer.error) });
    }
    return {
      channel,
      ...(typeof answer.updated === "boolean" ? { updated: answer.updated } : {}),
      ...(typeof answer.reconfiguring === "boolean" ? { reconfiguring: answer.reconfiguring } : {}),
    };
  }
}
