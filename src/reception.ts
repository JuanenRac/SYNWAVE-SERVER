// =============================================================================
// SYNWAVE - src/reception.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link to the EDI reception page of SYNWAVE-TOOLS (python -m
// synwave_tools.reception --web) on this computer: what it receives and its
// switches (service multicast, announcement, labels, form, each service). Off
// until an address is named. Data streams only: it says nothing about radio.
import { readFileSync } from "node:fs";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";

export interface ReceptionConfig {
  /** Empty: off. Plain HTTP on this computer only. */
  url: string;
  /** The password of the page; empty when it asks for none. */
  password: string;
  timeoutMs: number;
}

const ANSWER_MAX = 1024 * 1024;
const SERVICES_MAX = 128;
const ISSUES_MAX = 100;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export const SWITCHES = ["multicast", "announce", "read_labels", "format", "send"] as const;

type Env = Record<string, string | undefined>;
type Document = Record<string, unknown>;
export type ReceptionLink = "off" | "ok" | "unreachable" | "refused" | "invalid";

export function receptionConfigFrom(env: Env): ReceptionConfig {
  const url = env.SYNWAVE_RECEPTION_URL ?? "";
  const config = { url: "", password: "", timeoutMs: 3000 };
  if (url === "") return config;
  let found: URL;
  try {
    found = new URL(url);
  } catch {
    throw new Error("SYNWAVE_RECEPTION_URL must be an address");
  }
  if (found.protocol !== "http:" || !LOOPBACK.has(found.hostname) || found.username !== "" || found.password !== "") {
    throw new Error("SYNWAVE_RECEPTION_URL must be plain HTTP on this computer");
  }
  config.url = url.replace(/\/+$/, "");
  const file = env.SYNWAVE_RECEPTION_PASSWORD_FILE ?? "";
  if (file !== "") {
    try {
      config.password = readFileSync(file, "utf8").trim();
    } catch {
      throw new Error("SYNWAVE_RECEPTION_PASSWORD_FILE cannot be read");
    }
  }
  return config;
}

const text = (value: unknown, max = 256): string | null =>
  // eslint-disable-next-line no-control-regex
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null;
const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const items = (value: unknown, max: number): Document[] => (Array.isArray(value) ? value.slice(0, max).filter(isObject) : []);

/** What the page says, cut to the fields known here. Labels come from the stream: a client shows them as text only. */
export function receptionReading(state: Document, control: boolean) {
  const switches = isObject(state.switches) ? state.switches : {};
  const ensemble = isObject(state.ensemble) ? state.ensemble : {};
  return {
    status: ["waiting", "receiving", "silent"].includes(state.status as string) ? (state.status as string) : null,
    input: text(state.input, 16),
    seconds_since_frame: number(state.seconds_since_frame),
    frames: number(state.frames),
    send_errors: number(state.send_errors),
    control,
    ensemble: { eid: number(ensemble.eid), label: text(ensemble.label, 64) },
    switches: {
      multicast: switches.multicast === true, announce: switches.announce === true, read_labels: switches.read_labels === true,
      format: switches.format === "pcm" ? "pcm" : "coded",
    },
    services: items(state.services, SERVICES_MAX).map((item) => ({
      sid: text(item.sid, 16) ?? "", label: text(item.label, 64), codec: text(item.codec, 16), bitrate_kbps: number(item.bitrate_kbps),
      selected: item.selected === true, sending: item.sending === true, address: text(item.address, 64), packets: number(item.packets),
      text: text(item.text), problem: text(item.problem, 64),
    })),
    issues: items(state.issues, ISSUES_MAX).map((item) => ({
      severity: text(item.severity, 16), code: text(item.code, 64), message: text(item.message), count: number(item.count),
    })),
  };
}

export type ReceptionReading = ReturnType<typeof receptionReading>;

export class ReceptionLinkage {
  private readonly config: ReceptionConfig;

  constructor(config: ReceptionConfig) {
    this.config = config;
  }

  get enabled(): boolean {
    return this.config.url !== "";
  }

  private async ask(path: string, body?: unknown): Promise<{ status: number; document: unknown }> {
    const headers: Record<string, string> = {
      ...(this.config.password === "" ? {} : { authorization: `Basic ${Buffer.from(`synwave:${this.config.password}`).toString("base64")}` }),
      ...(body === undefined ? {} : { "content-type": "application/json", "x-synwave": "1" }),
    };
    const answer = await fetch(this.config.url + path, {
      method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(this.config.timeoutMs), headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of answer.body ?? []) {
      size += chunk.length;
      if (size > ANSWER_MAX) return { status: answer.status, document: null };
      chunks.push(chunk);
    }
    let document: unknown = null;
    if (answer.status === 200) {
      try {
        document = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        document = null;
      }
    }
    return { status: answer.status, document };
  }

  async view(): Promise<{ enabled: boolean; link: ReceptionLink; reading: ReceptionReading | null }> {
    if (!this.enabled) return { enabled: false, link: "off", reading: null };
    try {
      const [state, config] = [await this.ask("/state.json"), await this.ask("/config.json")];
      if (state.status === 401 || state.status === 403) return { enabled: true, link: "refused", reading: null };
      if (!isObject(state.document) || !isObject(config.document)) return { enabled: true, link: "invalid", reading: null };
      return { enabled: true, link: "ok", reading: receptionReading(state.document, config.document.control === true) };
    } catch {
      return { enabled: true, link: "unreachable", reading: null };
    }
  }

  /** One switch of the page; it gives back what the page says afterwards. */
  async switch(sent: unknown) {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No reception is configured.", { reason: "no_reception" });
    if (!isObject(sent) || Object.keys(sent).some((key) => !["name", "value", "sid"].includes(key)) ||
        !(SWITCHES as readonly unknown[]).includes(sent.name)) {
      throw new ApiError("INVALID_SCHEMA", `name is one of ${SWITCHES.join(", ")}; value; sid with send.`);
    }
    const good = sent.name === "format" ? sent.value === "coded" || sent.value === "pcm" : typeof sent.value === "boolean";
    const sid = sent.name === "send" ? typeof sent.sid === "string" && /^[0-9A-Fa-f]{1,8}$/.test(sent.sid) : sent.sid === undefined;
    if (!good || !sid) throw new ApiError("INVALID_SCHEMA", "The value or the service of this switch is not right.");
    let status: number;
    try {
      ({ status } = await this.ask("/switch", sent));
    } catch {
      throw new ApiError("BUSY", "The reception is not answering.", { reason: "reception_unreachable" });
    }
    if (status === 403) throw new ApiError("INVALID_STATE", "The reception page was started without control.", { reason: "reception_read_only" });
    if (status === 400) throw new ApiError("INVALID_SCHEMA", "The reception did not take the change.", { reason: "switch_not_accepted" });
    if (status !== 200) throw new ApiError("BUSY", "The reception did not take the change.", { reason: "reception_refused" });
    return this.view();
  }
}
